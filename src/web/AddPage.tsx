import { useState } from 'react';
import { post } from './api.ts';
import type { Ctx } from './App.tsx';

type Pair = { name: string; value: string };
const CHOICES = [
  ['image', 'An app from a container image', 'You have an image such as ghcr.io/acme/web:1.4.0 and want it running.'],
  ['chart', 'Another copy of a local chart', 'Reuse a chart that is already in this project.'],
  ['remote', 'A ready-made chart', 'Install something published in a Helm repository, such as a database.'],
  ['ConfigMap', 'Configuration (ConfigMap)', 'Plain settings or small files other services can read.'],
  ['CronJob', 'Scheduled task (CronJob)', 'Run a command at set times.'],
  ['PersistentVolumeClaim', 'Storage (PersistentVolumeClaim)', 'Disk space that survives restarts.'],
  ['Ingress', 'Web address (Ingress)', 'Send traffic for a host name to a service.'],
  ['Service', 'Internal address (Service)', 'Give a set of running apps a stable name inside the cluster.'],
  ['custom', 'Any other resource', 'Paste Kubernetes YAML that you already have.'],
] as const;

export function AddPage({ project, act, go }: Ctx) {
  const [kind, setKind] = useState<(typeof CHOICES)[number][0]>();
  const [form, setForm] = useState<Record<string, string>>({});
  const [pairs, setPairs] = useState<Pair[]>([]);
  const isService = kind === 'image' || kind === 'chart' || kind === 'remote';
  const usable = project.helmfiles.filter((h) => !h.problem);
  const defaults: Record<string, string> = {
    helmfile: (usable.find((h) => h.releases) ?? usable[0])?.path ?? '', chartPath: project.charts[0]?.path ?? '', port: kind === 'Ingress' || kind === 'Service' ? '80' : '8080', targetPort: '8080', replicas: '1',
    where: project.charts.length ? 'chart' : 'new', repo: project.repositories[0]?.name ?? '+new', accessMode: 'ReadWriteOnce', size: '1Gi', schedule: '0 3 * * *', storagePath: '/data',
  };
  const v = (k: string) => form[k] ?? defaults[k] ?? '';
  const bind = (k: string) => ({ value: v(k), onChange: (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value }) });
  const text = (k: string, label: string, help?: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="ask">{label}{help && <small>{help}</small>}<input spellCheck={false} {...bind(k)} {...props} /></label>
  );
  const namespaces = [...new Set(project.releases.map((r) => r.namespace).filter((n) => n && !n.includes('{{')))];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = v('name').trim();
    let ok: boolean;
    if (isService) {
      ok = await act(() => post('service', {
        type: kind, helmfile: v('helmfile'), name, namespace: v('namespace'), image: v('image'), port: Number(v('port')), replicas: Number(v('replicas')), host: v('host'), env: pairs,
        ...(form.storage ? { storage: { size: v('size'), path: v('storagePath') } } : {}), chartPath: v('chartPath'), version: v('version'),
        ...(v('repo') === '+new' ? { chart: v('chart'), repoName: v('repoName'), repoUrl: v('repoUrl') } : { chart: `${v('repo')}/${v('chart')}` }),
      }), `${name} added to your draft.`);
    } else {
      const target = v('where') === 'chart' ? { chartPath: v('chartPath') } : { helmfile: v('helmfile'), name: v('bundle').trim(), namespace: v('namespace') };
      ok = await act(() => post('resource', { ...form, kind, name, target, data: pairs, image: v('image'), schedule: v('schedule'), size: v('size'), accessMode: v('accessMode'), port: Number(v('port')), targetPort: Number(v('targetPort')) }), 'Added to your draft.');
    }
    if (ok) go({ at: 'changes' });
  };

  if (!kind) {
    return <><h1>What do you want to add?</h1><div className="choices">{CHOICES.filter(([k]) => k !== 'chart' || project.charts.length).map(([k, title, help]) => <button key={k} onClick={() => { setKind(k); setForm({}); setPairs([]); }}><b>{title}</b><span>{help}</span></button>)}</div></>;
  }

  const place = <>
    {usable.length > 1 && <label className="ask">Helmfile<small>Which list the service is added to</small><select {...bind('helmfile')}>{usable.map((h) => <option key={h.path}>{h.path}</option>)}</select></label>}
    {text('namespace', 'Namespace', 'The area of the cluster it lives in', { list: 'namespaces' })}
    <datalist id="namespaces">{namespaces.map((n) => <option key={n} value={n} />)}</datalist>
  </>;
  const pairEditor = (title: string, help: string, big?: boolean) => (
    <fieldset><legend>{title}</legend><small>{help}</small>
      {pairs.map((p, i) => <div className="row" key={i}>
        <input aria-label="Name" placeholder="Name" value={p.name} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
        {big ? <textarea aria-label="Value" rows={2} placeholder="Value" value={p.value} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />
          : <input aria-label="Value" placeholder="Value" value={p.value} onChange={(e) => setPairs(pairs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />}
        <button type="button" className="quiet" onClick={() => setPairs(pairs.filter((_, j) => j !== i))}>Remove</button>
      </div>)}
      <button type="button" onClick={() => setPairs([...pairs, { name: '', value: '' }])}>Add entry</button>
    </fieldset>
  );
  const nameHelp = 'Lowercase letters, numbers and dashes';
  return (
    <form className="wizard" onSubmit={submit}>
      <button type="button" className="link" onClick={() => setKind(undefined)}>Choose something else</button>
      <h1>{CHOICES.find((c) => c[0] === kind)![1]}</h1>
      {kind !== 'custom' && text('name', 'Name', nameHelp, { required: true, autoFocus: true })}

      {kind === 'image' && <>
        {text('image', 'Container image', 'Include the version, for example ghcr.io/acme/web:1.4.0', { required: true })}
        {text('port', 'Port', 'The port the app listens on', { type: 'number', min: 1, max: 65535, required: true })}
        {text('replicas', 'Number of copies', undefined, { type: 'number', min: 0, required: true })}
        {text('host', 'Web address (optional)', 'Fill in to make it reachable from outside, for example shop.example.com')}
        {pairEditor('Environment variables', 'Do not put passwords here. They would be readable in the files.')}
        <label className="check"><input type="checkbox" className="switch" checked={!!form.storage} onChange={(e) => setForm({ ...form, storage: e.target.checked ? '1' : '' })} /> Keep files between restarts</label>
        {form.storage && <>{text('size', 'Storage size')}{text('storagePath', 'Folder to keep', 'Path inside the container')}</>}
      </>}
      {kind === 'chart' && <label className="ask">Chart<select {...bind('chartPath')}>{project.charts.map((c) => <option key={c.path}>{c.path}</option>)}</select></label>}
      {kind === 'remote' && <>
        <label className="ask">Repository<select {...bind('repo')}>{project.repositories.map((r) => <option key={r.name}>{r.name}</option>)}<option value="+new">Add a repository…</option></select></label>
        {v('repo') === '+new' && <>{text('repoName', 'Repository name', nameHelp, { required: true })}{text('repoUrl', 'Repository address', 'Starts with https:// or oci://', { required: true })}</>}
        {text('chart', 'Chart name', 'As shown in the repository, for example postgresql', { required: true })}
        {text('version', 'Chart version', 'Pinning a version avoids surprise upgrades', { required: true })}
      </>}
      {kind === 'ConfigMap' && pairEditor('Entries', 'Names can be file names such as app.conf. Do not put passwords here.', true)}
      {kind === 'CronJob' && <>
        {text('image', 'Container image', undefined, { required: true })}
        {text('schedule', 'Schedule', 'Minute, hour, day, month, weekday. "0 3 * * *" is every day at 03:00', { required: true })}
        {text('command', 'Command (optional)', 'Leave empty to use the image\'s own command')}
      </>}
      {kind === 'PersistentVolumeClaim' && <>{text('size', 'Size', 'For example 5Gi', { required: true })}
        <label className="ask">Who can use it<select {...bind('accessMode')}><option value="ReadWriteOnce">One machine at a time</option><option value="ReadWriteMany">Several machines at once (needs supporting storage)</option><option value="ReadOnlyMany">Several machines, reading only</option></select></label></>}
      {kind === 'Ingress' && <>{text('host', 'Web address', 'For example shop.example.com', { required: true })}{text('service', 'Send traffic to service', undefined, { required: true, list: 'services' })}<datalist id="services">{project.releases.map((r) => <option key={r.id} value={r.name} />)}</datalist>{text('port', 'Service port', undefined, { type: 'number', required: true })}{text('tls', 'HTTPS certificate secret (optional)')}</>}
      {kind === 'Service' && <>{text('selector', 'App name', 'Matches apps labelled app.kubernetes.io/name', { required: true })}{text('port', 'Port', undefined, { type: 'number', required: true })}{text('targetPort', 'Port on the app', undefined, { type: 'number', required: true })}</>}
      {kind === 'custom' && <label className="ask">Kubernetes YAML<textarea rows={14} required spellCheck={false} {...bind('yaml')} /></label>}

      {isService ? place : <>
        <label className="ask">Where should it live?<select {...bind('where')}>{project.charts.length > 0 && <option value="chart">With an existing local chart</option>}<option value="new">On its own, as a new entry in the helmfile</option></select></label>
        {v('where') === 'chart'
          ? <><label className="ask">Chart<select {...bind('chartPath')}>{project.charts.map((c) => <option key={c.path}>{c.path}</option>)}</select></label>
            {project.releases.filter((r) => r.chartPath === v('chartPath')).length > 1 && <p className="warn">Several services use this chart, and each would try to create this resource. Add it on its own instead.</p>}</>
          : <>{text('bundle', 'Entry name', nameHelp, { required: true })}{place}</>}
      </>}
      <button className="primary">Add to draft</button>
    </form>
  );
}
