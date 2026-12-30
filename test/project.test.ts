import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HelmProject } from '../src/core/project.ts';
import type { Field } from '../src/core/project.ts';
import { addResource, addService } from '../src/core/scaffold.ts';
import { availableTools, check } from '../src/core/tools.ts';
import { Workspace } from '../src/core/workspace.ts';

function shop(extra: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync('examples/shop', dir, { recursive: true });
  for (const [f, t] of Object.entries(extra)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  const ws = new Workspace(dir);
  return { dir, ws, hp: new HelmProject(ws, path.join(dir, 'helmfile.yaml.gotmpl')) };
}
const at = (fields: Field[], ...p: string[]): Field => p.reduce<any>((f, k) => (Array.isArray(f) ? f : f.children).find((x: Field) => x.key === k), fields);
const rel = (hp: HelmProject, name: string, env = 'default') => hp.load(env).releases.find((r) => r.name === name)!;

test('reads releases, environments and layered settings', () => {
  const { hp } = shop();
  const p = hp.load('production');
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.environments, ['default', 'production']);
  const f = hp.fields(rel(hp, 'web', 'production'));
  assert.equal(at(f, 'replicaCount').value, 3);
  assert.equal(at(f, 'replicaCount').defaultValue, 1);
  assert.equal(at(f, 'replicaCount').description, 'How many copies of the website run at once');
  assert.match(at(f, 'ingress', 'host').locked!, /template/);
  assert.equal(at(f, 'image', 'pullPolicy').source, -1);
  // Line numbers point at the key, in whichever file wins.
  assert.deepEqual(at(f, 'replicaCount').at, { file: 'values/web/production.yaml', line: 1 });
  assert.deepEqual(at(f, 'image', 'tag').at, { file: 'values/web/common.yaml', line: 4 });
  assert.deepEqual(at(f, 'env').at, { file: 'values/web/common.yaml', line: 6 });
  assert.deepEqual(at(f, 'ingress', 'host').at, { file: 'helmfile.yaml.gotmpl', line: 26 });
  assert.deepEqual(at(f, 'image', 'pullPolicy').at, { file: 'charts/web/values.yaml', line: 9 });
  assert.deepEqual(rel(hp, 'web').layers[0].sharedWith, ['web-canary']);
});

test('environment conditions decide which services are listed', () => {
  const { hp, ws } = shop();
  assert.deepEqual(hp.load('default').releases.map((r) => r.name), ['web', 'status-page']);
  assert.equal(hp.load('production').releases.length, 3);
  assert.throws(() => addService(hp, { type: 'image', helmfile: 'helmfile.yaml.gotmpl', name: 'web-canary', namespace: '', image: 'a:1' }), /already/);
  ws.write('helmfile.yaml.gotmpl', ws.read('helmfile.yaml.gotmpl')!.replace('if eq .Environment.Name "production"', 'if .Values.canary'));
  assert.match(rel(hp, 'web-canary').notes[0], /if .Values.canary/);
});

test('edits go to the layer that wins', () => {
  const { hp, ws } = shop();
  const id = rel(hp, 'web').id;
  assert.equal(hp.setValue(id, 'production', ['replicaCount'], 5, 'auto'), 'values/web/production.yaml');
  assert.equal(hp.setValue(id, 'production', ['image', 'tag'], '1.28', 'auto'), 'values/web/common.yaml');
  assert.throws(() => hp.setValue(id, 'production', ['replicaCount'], 5, 0), /would win/);
  assert.throws(() => hp.setValue(id, 'production', ['ingress', 'host'], 'x', 'auto'), /template/);
  assert.match(ws.read('values/web/common.yaml')!, /tag: "1.28"   # bump with care/);
  hp.resetValue(id, 'production', ['resources', 'limits', 'memory']);
  assert.equal(ws.read('values/web/production.yaml'), 'replicaCount: 5\n');
});

test('changing one entry of an inherited list copies the list', () => {
  const { hp, ws } = shop();
  const r = rel(hp, 'web');
  hp.setValue(r.id, 'default', ['env', 0, 'value'], 'debug', 1);
  assert.match(ws.read('values/web/default.yaml')!, /LOG_LEVEL\n    value: debug\n  - name: FEATURE_REVIEWS\n    value: "true"/);
  hp.setValue(r.id, 'default', ['env', 1], null, 'auto', true);
  assert.equal(at(hp.fields(rel(hp, 'web')), 'env').value.length, 1);
});

test('adds services and resources that helm accepts', async () => {
  const { hp, ws } = shop();
  const helmfile = 'helmfile.yaml.gotmpl';
  addService(hp, { type: 'image', helmfile, name: 'api', namespace: 'shop', image: 'ghcr.io/acme/api:2.0', port: 3000, host: 'api.example.com', env: [{ name: 'A', value: 'yes' }], storage: { size: '2Gi', path: '/data' } });
  addService(hp, { type: 'image', helmfile, name: 'worker', namespace: '', image: 'localhost:5000/worker:1' });
  addService(hp, { type: 'chart', helmfile, name: 'web2', namespace: 'shop', chartPath: 'charts/web' });
  const target = { helmfile, name: 'extras', namespace: 'shop' };
  addResource(hp, { target, kind: 'ConfigMap', name: 'cfg', data: [{ name: 'a.txt', value: 'x {{ y }}\nz' }] });
  const inChart = { chartPath: 'charts/extras' };
  addResource(hp, { target: inChart, kind: 'CronJob', name: 'nightly', image: 'busybox:1', schedule: '0 3 * * *', command: 'echo hi' });
  addResource(hp, { target: inChart, kind: 'PersistentVolumeClaim', name: 'disk', size: '1Gi', accessMode: '' });
  addResource(hp, { target: inChart, kind: 'Ingress', name: 'site', host: 'a.example.com', service: 'web', port: 80, tls: '' });
  addResource(hp, { target: inChart, kind: 'Service', name: 'alias', selector: 'api', port: 80, targetPort: 3000 });
  addResource(hp, { target: inChart, kind: 'custom', yaml: 'apiVersion: v1\nkind: ServiceAccount\nmetadata:\n  name: bot\n' });
  assert.throws(() => addResource(hp, { target: inChart, kind: 'custom', yaml: 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\n' }), /Secrets/);
  assert.throws(() => addService(hp, { type: 'image', helmfile, name: 'api', namespace: '', image: 'a:1' }), /already/);

  // New services must exist in every environment, not only inside the production conditional.
  for (const env of ['default', 'production']) assert.deepEqual(hp.load(env).problems, []);
  const text = ws.read(helmfile)!;
  assert.match(text, /name: api\n    namespace: shop\n    chart: .\/charts\/simple-app\n    values:\n      - .\/values\/api.yaml\n/);
  assert.ok(text.indexOf('{{- end }}') < text.indexOf('name: api'));
  if ((await availableTools()).helm) {
    // One at a time: parallel runs collide in helm's shared download cache.
    for (const env of ['default', 'production']) {
      const results = await check(hp, env);
      assert.ok(results.length);
      for (const r of results) assert.ok(r.ok, `${r.name}: ${r.detail}`);
    }
  }
});

test('a service without a values file gets one on first edit', () => {
  const { hp, ws } = shop({ 'helmfile.yaml.gotmpl': 'releases:\n  - name: web\n    chart: ./charts/web\n' });
  hp.setValue(rel(hp, 'web').id, 'default', ['replicaCount'], 4, 'auto');
  assert.equal(ws.read('values/web.yaml'), 'replicaCount: 4\n');
  assert.match(ws.read('helmfile.yaml.gotmpl')!, /values:\n      - .*values\/web.yaml/);
});

test('nested helmfiles, bases, inherited templates and missing files', () => {
  const { hp } = shop({
    'helmfile.yaml.gotmpl': 'bases: [envs.yaml]\nhelmfiles:\n  - path: apps/*.yaml\n',
    'envs.yaml': 'environments:\n  staging: {}\n',
    'apps/a.yaml': 'templates:\n  base: &b\n    namespace: shared\n    chart: ../charts/web\n    values:\n      - "{{`{{ .Release.Name }}`}}.yaml"\nreleases:\n  - name: one\n    inherit: [{ template: base }]\n  - name: two\n    <<: *b\n',
    'apps/one.yaml.txt': '',
  });
  const p = hp.load('staging');
  assert.deepEqual(p.environments, ['default', 'staging']);
  assert.deepEqual(p.releases.map((r) => [r.name, r.namespace, r.chartPath]), [['one', 'shared', 'charts/web'], ['two', 'shared', 'charts/web']]);
  assert.equal(p.releases[0].layers[0].file, 'apps/one.yaml');
  assert.equal(p.problems.length, 2);
});

test('stays inside the project and protects against lost updates', () => {
  const { hp, ws, dir } = shop({ 'crlf.yaml': 'a: 1\r\nb: 2\r\n' });
  assert.throws(() => ws.read('../../etc/passwd'), /outside/);
  assert.throws(() => ws.write('.git/config', ''), /Git/);
  ws.write('crlf.yaml', 'a: 1\nb: 3\n');
  ws.save();
  assert.equal(fs.readFileSync(path.join(dir, 'crlf.yaml'), 'utf8'), 'a: 1\r\nb: 3\r\n');
  hp.setValue(rel(hp, 'web').id, 'default', ['replicaCount'], 9, 'auto');
  fs.writeFileSync(path.join(dir, 'values/web/default.yaml'), 'replicaCount: 2\n');
  assert.throws(() => ws.save(), /changed on disk/);
});

test('secret files are never readable', () => {
  const { hp } = shop({ 'helmfile.yaml.gotmpl': 'releases:\n  - name: web\n    chart: ./charts/web\n    secrets: [secrets.yaml]\n', 'secrets.yaml': 'x: 1\n' });
  assert.ok(hp.secretFiles().has('secrets.yaml'));
  assert.equal(rel(hp, 'web').layers[0].editable, false);
});
