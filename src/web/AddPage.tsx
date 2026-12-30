import { Alert, Autocomplete, Box, Button, Card, CardActionArea, CardContent, FormControlLabel, IconButton, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { post } from './api.ts';
import type { Ctx } from './App.tsx';
import { AddIcon, DeleteIcon, mono } from './theme.tsx';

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
  const put = (k: string, value: string) => setForm((f) => ({ ...f, [k]: value }));
  const bind = (k: string) => ({ value: v(k), onChange: (e: { target: { value: string } }) => put(k, e.target.value) });
  const text = (k: string, label: string, helperText?: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => {
    const { required, autoFocus, type, ...html } = props;
    return <TextField label={label} helperText={helperText} required={required} autoFocus={autoFocus} type={type} slotProps={{ htmlInput: { spellCheck: false, ...html } }} {...bind(k)} />;
  };
  const suggest = (k: string, label: string, options: string[], helperText?: string, required?: boolean) => (
    <Autocomplete freeSolo options={options} inputValue={v(k)} onInputChange={(_e, value) => put(k, value)} renderInput={(p) => <TextField {...p} label={label} helperText={helperText} required={required} />} />
  );
  const pick = (k: string, label: string, options: [string, string][], helperText?: string) => (
    <TextField select label={label} helperText={helperText} {...bind(k)}>{options.map(([value, shown]) => <MenuItem key={value} value={value}>{shown}</MenuItem>)}</TextField>
  );
  const same = (list: string[]) => list.map((x): [string, string] => [x, x]);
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
    return (
      <Stack spacing={3} sx={{ maxWidth: 1000 }}>
        <Typography variant="h1">What do you want to add?</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 2 }}>
          {CHOICES.filter(([k]) => k !== 'chart' || project.charts.length).map(([k, title, help]) => (
            <Card key={k} variant="outlined">
              <CardActionArea sx={{ height: '100%' }} onClick={() => { setKind(k); setForm({}); setPairs([]); }}>
                <CardContent sx={{ height: '100%' }}><Typography sx={{ fontWeight: 600 }}>{title}</Typography><Typography variant="body2" color="textSecondary">{help}</Typography></CardContent>
              </CardActionArea>
            </Card>
          ))}
        </Box>
      </Stack>
    );
  }

  const place = <>
    {usable.length > 1 && pick('helmfile', 'Helmfile', same(usable.map((h) => h.path)), 'Which list the service is added to')}
    {suggest('namespace', 'Namespace', namespaces, 'The area of the cluster it lives in')}
  </>;
  const pairEditor = (title: string, help: string, big?: boolean) => (
    <Box role="group" aria-label={title}>
      <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
      <Typography variant="body2" color="textSecondary">{help}</Typography>
      {pairs.map((p, i) => {
        const edit = (change: Partial<Pair>) => setPairs(pairs.map((x, j) => (j === i ? { ...x, ...change } : x)));
        return (
          <Stack direction="row" spacing={1} key={i} sx={{ mt: 1.5 }}>
            <TextField label="Name" value={p.name} onChange={(e) => edit({ name: e.target.value })} />
            <TextField label="Value" multiline={big} value={p.value} onChange={(e) => edit({ value: e.target.value })} />
            <IconButton aria-label={`Remove entry ${i + 1}`} onClick={() => setPairs(pairs.filter((_, j) => j !== i))}><DeleteIcon fontSize="small" /></IconButton>
          </Stack>
        );
      })}
      <Button size="small" startIcon={<AddIcon />} sx={{ mt: 1 }} onClick={() => setPairs([...pairs, { name: '', value: '' }])}>Add entry</Button>
    </Box>
  );
  const nameHelp = 'Lowercase letters, numbers and dashes';
  const chartPicker = pick('chartPath', 'Chart', same(project.charts.map((c) => c.path)));
  return (
    <Stack component="form" spacing={2.5} sx={{ maxWidth: 560 }} onSubmit={submit}>
      <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setKind(undefined)}>Choose something else</Button>
      <Typography variant="h1">{CHOICES.find((c) => c[0] === kind)![1]}</Typography>
      {kind !== 'custom' && text('name', 'Name', nameHelp, { required: true, autoFocus: true })}

      {kind === 'image' && <>
        {text('image', 'Container image', 'Include the version, for example ghcr.io/acme/web:1.4.0', { required: true })}
        {text('port', 'Port', 'The port the app listens on', { type: 'number', min: 1, max: 65535, required: true })}
        {text('replicas', 'Number of copies', undefined, { type: 'number', min: 0, required: true })}
        {text('host', 'Web address (optional)', 'Fill in to make it reachable from outside, for example shop.example.com')}
        {pairEditor('Environment variables', 'Do not put passwords here. They would be readable in the files.')}
        <FormControlLabel control={<Switch checked={!!form.storage} onChange={(e) => put('storage', e.target.checked ? '1' : '')} />} label="Keep files between restarts" />
        {form.storage && <>{text('size', 'Storage size')}{text('storagePath', 'Folder to keep', 'Path inside the container')}</>}
      </>}
      {kind === 'chart' && chartPicker}
      {kind === 'remote' && <>
        {pick('repo', 'Repository', [...same(project.repositories.map((r) => r.name)), ['+new', 'Add a repository…']])}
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
      {kind === 'PersistentVolumeClaim' && <>
        {text('size', 'Size', 'For example 5Gi', { required: true })}
        {pick('accessMode', 'Who can use it', [['ReadWriteOnce', 'One machine at a time'], ['ReadWriteMany', 'Several machines at once (needs supporting storage)'], ['ReadOnlyMany', 'Several machines, reading only']])}
      </>}
      {kind === 'Ingress' && <>
        {text('host', 'Web address', 'For example shop.example.com', { required: true })}
        {suggest('service', 'Send traffic to service', [...new Set(project.releases.map((r) => r.name))], undefined, true)}
        {text('port', 'Service port', undefined, { type: 'number', required: true })}
        {text('tls', 'HTTPS certificate secret (optional)')}
      </>}
      {kind === 'Service' && <>
        {text('selector', 'App name', 'Matches apps labelled app.kubernetes.io/name', { required: true })}
        {text('port', 'Port', undefined, { type: 'number', required: true })}
        {text('targetPort', 'Port on the app', undefined, { type: 'number', required: true })}
      </>}
      {kind === 'custom' && <TextField label="Kubernetes YAML" multiline minRows={14} required slotProps={{ htmlInput: { spellCheck: false, style: { fontFamily: mono, fontSize: '.87rem' } } }} {...bind('yaml')} />}

      {isService ? place : <>
        {pick('where', 'Where should it live?', [...(project.charts.length ? [['chart', 'With an existing local chart'] as [string, string]] : []), ['new', 'On its own, as a new entry in the helmfile']])}
        {v('where') === 'chart'
          ? <>{chartPicker}{project.releases.filter((r) => r.chartPath === v('chartPath')).length > 1 && <Alert severity="warning">Several services use this chart, and each would try to create this resource. Add it on its own instead.</Alert>}</>
          : <>{text('bundle', 'Entry name', nameHelp, { required: true })}{place}</>}
      </>}
      <Button type="submit" variant="contained" sx={{ alignSelf: 'flex-start' }}>Add to draft</Button>
    </Stack>
  );
}
