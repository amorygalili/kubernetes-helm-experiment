/** Adding things: new services from a container image, from a chart, and individual Kubernetes resources. */
import path from 'node:path';
import { DNS, NAME_RULE } from './project.ts';
import type { HelmProject } from './project.ts';
import { docValues, EditError, parse, renderBlock } from './yamlEdit.ts';

const posix = path.posix;
const MARK = 'helmfile-studio/simple-app';

export interface EnvVar { name: string; value: string }
export type NewService =
  | { type: 'image'; helmfile: string; name: string; namespace: string; image: string; port?: number; replicas?: number; host?: string; env?: EnvVar[]; storage?: { size: string; path: string } }
  | { type: 'chart'; helmfile: string; name: string; namespace: string; chartPath: string }
  | { type: 'remote'; helmfile: string; name: string; namespace: string; chart: string; version: string; repoName?: string; repoUrl?: string };

export function addService(hp: HelmProject, s: NewService) {
  if (!DNS.test(s.name ?? '')) throw new EditError(NAME_RULE);
  let chart: string;
  let version: string | undefined;
  let values: any = {};

  if (s.type === 'image') {
    values = imageValues(s);
    chart = hp.refFrom(s.helmfile, simpleAppChart(hp, s.helmfile));
  } else if (s.type === 'chart') {
    if (!hp.load('default').charts.some((c) => c.path === s.chartPath)) throw new EditError('Choose one of the project\'s charts.');
    chart = hp.refFrom(s.helmfile, s.chartPath);
  } else {
    version = s.version?.trim() || undefined;
    if (s.repoUrl) {
      hp.addRepository(s.helmfile, s.repoName ?? '', s.repoUrl);
      chart = `${s.repoName}/${s.chart}`;
    } else chart = s.chart;
    if (!/^(oci:\/\/)?[\w.-]+(\/[\w.-]+)+$/.test(chart)) throw new EditError('The chart should look like "repository/chart".');
  }
  const file = hp.freePath(posix.join(hp.valuesDir(s.helmfile), `${s.name}.yaml`));
  const body = Object.keys(values).length ? renderBlock(values) : '{}';
  hp.ws.write(file, `# Settings for ${s.name}\n${body}\n`);
  hp.addRelease(s.helmfile, {
    name: s.name, ...(s.namespace ? { namespace: s.namespace } : {}), chart, ...(version ? { version } : {}), values: [hp.refFrom(s.helmfile, file)],
  });
}

function imageValues(s: Extract<NewService, { type: 'image' }>) {
  const m = /^([a-z0-9][\w.\-/:]*?)(?::([\w][\w.-]{0,127}))?(?:@(sha256:[a-f0-9]{64}))?$/i.exec(s.image?.trim() ?? '');
  if (!m) throw new EditError('That does not look like a container image. Example: ghcr.io/acme/web:1.4.0');
  if (!m[2] && !m[3]) throw new EditError('Add a version to the image, for example ":1.4.0", so every deployment runs the same thing.');
  const port = Number(s.port ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new EditError('The port must be between 1 and 65535.');
  if (s.host && !/^[a-z0-9*]([-a-z0-9.]*[a-z0-9])?$/.test(s.host)) throw new EditError('The web address should be just the host name, like shop.example.com');
  const env = (s.env ?? []).filter((e) => e.name);
  for (const e of env) if (!/^[A-Za-z_][\w.-]*$/.test(e.name)) throw new EditError(`"${e.name}" is not a valid environment variable name.`);
  if (s.storage) {
    if (!/^\d+(Mi|Gi|Ti)$/.test(s.storage.size)) throw new EditError('Storage size should look like 5Gi.');
    if (!s.storage.path.startsWith('/')) throw new EditError('The storage folder should start with "/".');
  }
  return {
    image: { repository: m[1], tag: m[2] ?? '', ...(m[3] ? { digest: m[3] } : {}) },
    replicaCount: Number(s.replicas ?? 1),
    service: { port },
    ...(s.host ? { ingress: { enabled: true, host: s.host } } : {}),
    ...(env.length ? { env: env.map((e) => ({ name: e.name, value: String(e.value) })) } : {}),
    ...(s.storage ? { persistence: { enabled: true, size: s.storage.size, mountPath: s.storage.path } } : {}),
  };
}

/** One generic chart is shared by every service created from an image. */
function simpleAppChart(hp: HelmProject, helmfile: string): string {
  const existing = hp.load('default').charts.find((c) => docValues(parse(hp.ws.read(`${c.path}/Chart.yaml`) ?? ''))[0]?.annotations?.['helmfile-studio/template'] === MARK);
  if (existing) return existing.path;
  const dir = posix.join(hp.chartsDir(helmfile), 'simple-app');
  if (hp.ws.exists(dir)) throw new EditError(`${dir} already exists but was not created by this tool. Rename it first.`);
  for (const [name, text] of Object.entries(SIMPLE_APP)) hp.ws.write(`${dir}/${name}`, text);
  return dir;
}

// ------------------------------------------------------------ single resources

export type NewResource = {
  /** An existing local chart, or a new service that will hold the resource. */
  target: { chartPath: string } | { helmfile: string; name: string; namespace: string };
} & (
  | { kind: 'ConfigMap'; name: string; data: EnvVar[] }
  | { kind: 'CronJob'; name: string; image: string; schedule: string; command: string }
  | { kind: 'PersistentVolumeClaim'; name: string; size: string; accessMode: string }
  | { kind: 'Ingress'; name: string; host: string; service: string; port: number; tls: string }
  | { kind: 'Service'; name: string; selector: string; port: number; targetPort: number }
  | { kind: 'custom'; yaml: string }
);

export function resourceManifests(r: NewResource): any[] {
  if (r.kind === 'custom') {
    const p = parse(r.yaml ?? '');
    if (p.problem) throw new EditError(p.problem);
    if (r.yaml.includes('{{')) throw new EditError('Paste plain Kubernetes YAML here, without {{ templates }}.');
    const docs = docValues(p).filter(Boolean);
    if (!docs.length) throw new EditError('Paste the YAML of at least one resource.');
    for (const d of docs) {
      if (!d.apiVersion || !d.kind || !d.metadata?.name) throw new EditError('Every resource needs "apiVersion", "kind" and "metadata.name".');
      if (d.kind === 'Secret') throw new EditError('Secrets would be stored here as readable text. Use your team\'s secrets tool instead.');
    }
    return docs;
  }
  if (!DNS.test(r.name ?? '')) throw new EditError(NAME_RULE);
  const metadata = { name: r.name };
  const port = (n: any) => {
    if (!Number.isInteger(Number(n)) || n < 1 || n > 65535) throw new EditError('Ports must be between 1 and 65535.');
    return Number(n);
  };
  const need = (v: string, what: string) => {
    if (!v?.trim()) throw new EditError(`${what} is required.`);
    return v.trim();
  };
  switch (r.kind) {
    case 'ConfigMap': {
      const data = Object.fromEntries((r.data ?? []).filter((d) => d.name).map((d) => [d.name, String(d.value)]));
      for (const k of Object.keys(data)) if (!/^[-._a-zA-Z0-9]+$/.test(k)) throw new EditError(`"${k}" is not a valid key.`);
      return [{ apiVersion: 'v1', kind: 'ConfigMap', metadata, data }];
    }
    case 'CronJob': {
      if (!/^(@(hourly|daily|weekly|monthly|yearly)|(\S+\s+){4}\S+)$/.test(r.schedule?.trim() ?? '')) throw new EditError('The schedule needs five parts, like "0 3 * * *", or a word like @daily.');
      return [{
        apiVersion: 'batch/v1', kind: 'CronJob', metadata,
        spec: {
          schedule: r.schedule.trim(), concurrencyPolicy: 'Forbid',
          jobTemplate: { spec: { template: { spec: {
            restartPolicy: 'OnFailure',
            containers: [{ name: r.name, image: need(r.image, 'The image'), ...(r.command?.trim() ? { command: ['/bin/sh', '-c', r.command.trim()] } : {}) }],
          } } } },
        },
      }];
    }
    case 'PersistentVolumeClaim':
      if (!/^\d+(Mi|Gi|Ti)$/.test(r.size ?? '')) throw new EditError('Storage size should look like 5Gi.');
      return [{ apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata, spec: { accessModes: [r.accessMode || 'ReadWriteOnce'], resources: { requests: { storage: r.size } } } }];
    case 'Ingress':
      return [{
        apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata,
        spec: {
          ...(r.tls ? { tls: [{ hosts: [r.host], secretName: r.tls }] } : {}),
          rules: [{ host: need(r.host, 'The web address'), http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: need(r.service, 'The service'), port: { number: port(r.port) } } } }] } }],
        },
      }];
    case 'Service':
      return [{ apiVersion: 'v1', kind: 'Service', metadata, spec: { selector: { 'app.kubernetes.io/name': need(r.selector, 'The app name') }, ports: [{ port: port(r.port), targetPort: port(r.targetPort) }] } }];
    default:
      throw new EditError('Unknown resource type.');
  }
}

export function addResource(hp: HelmProject, r: NewResource): string[] {
  const manifests = resourceManifests(r);
  let dir: string;
  if ('chartPath' in r.target) {
    dir = r.target.chartPath;
    if (!hp.load('default').charts.some((c) => c.path === dir)) throw new EditError('Choose one of the project\'s charts.');
  } else {
    const { helmfile, name, namespace } = r.target;
    if (!DNS.test(name ?? '')) throw new EditError(NAME_RULE);
    dir = hp.freePath(posix.join(hp.chartsDir(helmfile), name));
    hp.ws.write(`${dir}/Chart.yaml`, renderBlock({ apiVersion: 'v2', name, description: `Kubernetes resources for ${name}`, type: 'application', version: '0.1.0' }) + '\n');
    hp.addRelease(helmfile, { name, ...(namespace ? { namespace } : {}), chart: hp.refFrom(helmfile, dir) });
  }
  return manifests.map((m) => {
    if (!/^[\w.-]+$/.test(`${m.kind}${m.metadata.name}`)) throw new EditError('Resource names can only use letters, numbers, dots and dashes.');
    const file = hp.freePath(`${dir}/templates/${String(m.kind).toLowerCase()}-${m.metadata.name}.yaml`);
    // Files in templates/ are run through Go templating, so literal braces must be escaped.
    hp.ws.write(file, renderBlock(m).replaceAll('{{', '{{ `{{` }}') + '\n');
    return file;
  });
}

const SIMPLE_APP: Record<string, string> = {
  'Chart.yaml': `apiVersion: v2
name: simple-app
description: Runs one container image, with optional web address and storage
type: application
version: 0.1.0
annotations:
  helmfile-studio/template: ${MARK}
`,
  'values.yaml': `image:
  # Where the container image is stored, without the version
  repository: ""
  # Version of the image to run
  tag: ""
  # Exact image digest (sha256:...). Takes priority over the tag
  digest: ""
  # When to download the image again
  pullPolicy: IfNotPresent

# Names of existing secrets used to download private images
imagePullSecrets: []

# How many copies run at the same time
replicaCount: 1

# Command to run instead of the image's own
command: []

# Environment variables. Do not put passwords here
env: []

# Names of existing Kubernetes secrets whose entries become environment variables
envFromSecrets: []

service:
  # Port the application listens on
  port: 8080

ingress:
  # Make this service reachable from outside the cluster
  enabled: false
  # Which ingress controller to use. Empty means the cluster's default
  className: ""
  # Web address, for example shop.example.com
  host: ""
  # Name of the secret holding the HTTPS certificate. Empty means no HTTPS
  tlsSecret: ""
  # Extra settings for the ingress controller
  annotations: {}

health:
  # Web path that answers when the app is healthy, for example /healthz. Empty means no check
  path: ""

persistence:
  # Keep files between restarts
  enabled: false
  # How much space to reserve
  size: 1Gi
  # Folder inside the container to keep
  mountPath: /data
  # Kind of storage. Empty means the cluster's default
  storageClass: ""

resources:
  # What the app is guaranteed
  requests:
    # Processor share. 1000m is one full core
    cpu: 50m
    memory: 128Mi
  # The most the app may use
  limits:
    memory: 512Mi
`,
  'values.schema.json': JSON.stringify({
    $schema: 'http://json-schema.org/draft-07/schema#', type: 'object',
    properties: {
      image: { type: 'object', required: ['repository'], properties: { repository: { type: 'string', minLength: 1 }, tag: { type: 'string' }, pullPolicy: { enum: ['IfNotPresent', 'Always', 'Never'] } } },
      replicaCount: { type: 'integer', minimum: 0 },
      service: { type: 'object', properties: { port: { type: 'integer', minimum: 1, maximum: 65535 } } },
      env: { type: 'array', items: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 1 } } } },
    },
  }, null, 2) + '\n',
  'templates/deployment.yaml': `apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}
  labels:
    app.kubernetes.io/name: {{ .Release.Name }}
    app.kubernetes.io/managed-by: {{ .Release.Service }}
spec:
  replicas: {{ .Values.replicaCount }}
  {{- if .Values.persistence.enabled }}
  strategy:
    type: Recreate
  {{- end }}
  selector:
    matchLabels:
      app.kubernetes.io/name: {{ .Release.Name }}
  template:
    metadata:
      labels:
        app.kubernetes.io/name: {{ .Release.Name }}
    spec:
      {{- with .Values.imagePullSecrets }}
      imagePullSecrets:
        {{- range . }}
        - name: {{ . | quote }}
        {{- end }}
      {{- end }}
      containers:
        - name: app
          image: "{{ .Values.image.repository }}{{ with .Values.image.tag }}:{{ . }}{{ end }}{{ with .Values.image.digest }}@{{ . }}{{ end }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}
          {{- with .Values.command }}
          command:
            {{- toYaml . | nindent 12 }}
          {{- end }}
          ports:
            - name: http
              containerPort: {{ .Values.service.port }}
          {{- with .Values.env }}
          env:
            {{- range . }}
            - name: {{ .name | quote }}
              {{- if .valueFrom }}
              valueFrom:
                {{- toYaml .valueFrom | nindent 16 }}
              {{- else }}
              value: {{ .value | toString | quote }}
              {{- end }}
            {{- end }}
          {{- end }}
          {{- with .Values.envFromSecrets }}
          envFrom:
            {{- range . }}
            - secretRef:
                name: {{ . | quote }}
            {{- end }}
          {{- end }}
          {{- if .Values.health.path }}
          readinessProbe:
            httpGet:
              path: {{ .Values.health.path | quote }}
              port: http
          {{- end }}
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
          {{- if .Values.persistence.enabled }}
          volumeMounts:
            - name: data
              mountPath: {{ .Values.persistence.mountPath | quote }}
          {{- end }}
      {{- if .Values.persistence.enabled }}
      volumes:
        - name: data
          persistentVolumeClaim:
            claimName: {{ .Release.Name }}
      {{- end }}
`,
  'templates/service.yaml': `apiVersion: v1
kind: Service
metadata:
  name: {{ .Release.Name }}
  labels:
    app.kubernetes.io/name: {{ .Release.Name }}
spec:
  selector:
    app.kubernetes.io/name: {{ .Release.Name }}
  ports:
    - name: http
      port: {{ .Values.service.port }}
      targetPort: http
`,
  'templates/ingress.yaml': `{{- if .Values.ingress.enabled }}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ .Release.Name }}
  labels:
    app.kubernetes.io/name: {{ .Release.Name }}
  {{- with .Values.ingress.annotations }}
  annotations:
    {{- toYaml . | nindent 4 }}
  {{- end }}
spec:
  {{- with .Values.ingress.className }}
  ingressClassName: {{ . }}
  {{- end }}
  {{- with .Values.ingress.tlsSecret }}
  tls:
    - hosts:
        - {{ $.Values.ingress.host | quote }}
      secretName: {{ . }}
  {{- end }}
  rules:
    - host: {{ required "ingress.host is needed when ingress is enabled" .Values.ingress.host | quote }}
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: {{ .Release.Name }}
                port:
                  name: http
{{- end }}
`,
  'templates/pvc.yaml': `{{- if .Values.persistence.enabled }}
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: {{ .Release.Name }}
  labels:
    app.kubernetes.io/name: {{ .Release.Name }}
  annotations:
    # Keep the data if the service is uninstalled
    helm.sh/resource-policy: keep
spec:
  accessModes:
    - ReadWriteOnce
  {{- with .Values.persistence.storageClass }}
  storageClassName: {{ . }}
  {{- end }}
  resources:
    requests:
      storage: {{ .Values.persistence.size }}
{{- end }}
`,
};
