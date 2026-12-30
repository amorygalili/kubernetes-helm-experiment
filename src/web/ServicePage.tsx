import { Alert, Box, Button, InputAdornment, MenuItem, Paper, Stack, Switch, Tab, Tabs, TextField, Typography } from '@mui/material';
import { useState } from 'react';
import { post } from './api.ts';
import type { Field, ReleaseView } from './api.ts';
import type { Ctx } from './App.tsx';
import { FileBrowser } from './FileBrowser.tsx';
import { AddSetting, FieldRow, humanize, Row, TextInput } from './fields.tsx';
import type { FieldActions } from './fields.tsx';
import { SearchIcon } from './theme.tsx';

const COMMON = [/^replica(s|Count)$/i, /^image\.(repository|tag)$/i, /^image$/i, /^(service\.)?port$/i, /^ingress\.(enabled|host|hostname|hosts)$/i, /^env$/i, /^(extraEnv|extraEnvVars|environment)$/i, /^persistence\.(enabled|size)$/i, /^resources\.(requests|limits)\.(cpu|memory)$/i];

const leaves = (fields: Field[]): Field[] => fields.flatMap((f) => (f.children?.length ? leaves(f.children) : [f]));

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return <Paper component="section" sx={{ p: { xs: 2, sm: 3 } }}>{title && <Typography variant="h2" sx={{ mb: 1 }}>{title}</Typography>}{children}</Paper>;
}

export function ServicePage({ view, ...ctx }: Ctx & { view: ReleaseView }) {
  const { env, act, go, confirm } = ctx;
  const { release: r, fields } = view;
  const [tab, setTab] = useState<'settings' | 'files'>('settings');
  const [jump, setJump] = useState<{ file: string; line: number }>();
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<'auto' | number>('auto');
  const [fetching, setFetching] = useState(false);

  const send = (body: object) => act(() => post('value', { id: r.id, env, target, ...body }));
  const actions: FieldActions = {
    set: (path, value) => send({ path, value }),
    remove: (path) => send({ path, remove: true }),
    reset: (path) => send({ path, reset: true }),
    sourceName: (i) => (i < 0 ? 'chart default' : r.layers[i]?.label ?? ''),
    open: (at) => { setJump(at); setTab('files'); window.scrollTo(0, 0); },
    sharedWith: (i) => r.layers[i]?.sharedWith ?? [],
  };
  const all = leaves(fields);
  const common = all.filter((f) => COMMON.some((re) => re.test(f.path.join('.'))));
  const hits = query ? all.filter((f) => `${f.path.join('.')} ${humanize(f.key)} ${f.description ?? ''}`.toLowerCase().includes(query.toLowerCase())) : [];
  const editable = r.layers.filter((l) => l.editable);
  const chosen = target === 'auto' ? undefined : r.layers[target];
  const meta = (key: string, value: unknown) => act(() => post('meta', { id: r.id, env, key, value }));

  const removeService = async () => {
    const yes = await confirm({ title: `Remove ${r.name}?`, text: `Its entry will be deleted from ${r.file}. You can still discard this before saving.`, action: 'Remove' });
    if (yes && await act(() => post('release/remove', { id: r.id, env }), `${r.name} removed from the draft.`)) go({ at: 'home' });
  };

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h1">{r.name}</Typography>
        <Typography color="textSecondary">{r.chartKind === 'local' ? `Local chart ${r.chartPath ?? r.chart}` : `Chart ${r.chart}`}, listed in {r.file}</Typography>
      </Box>
      {r.notes.map((n) => <Alert severity="info" key={n}>{n}</Alert>)}
      <Tabs value={tab} onChange={(_e, t) => { setJump(undefined); setTab(t); }} sx={{ borderBottom: 1, borderColor: 'divider' }}>
        <Tab value="settings" label="Settings" /><Tab value="files" label="Files" />
      </Tabs>

      {tab === 'files' && <FileBrowser {...ctx} files={view.files} initial={jump ?? { file: r.file }} />}

      {tab === 'settings' && <Stack spacing={3} sx={{ maxWidth: 900 }}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
          <TextField type="search" placeholder="Search settings" value={query} onChange={(e) => setQuery(e.target.value)}
            slotProps={{ htmlInput: { 'aria-label': 'Search settings' }, input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }} />
          {editable.length > 1 && (
            <TextField select label="Save edits in" value={target} onChange={(e) => setTarget(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}>
              <MenuItem value="auto">Wherever each setting is now</MenuItem>
              {editable.map((l) => <MenuItem key={l.id} value={l.id}>{l.label}</MenuItem>)}
            </TextField>
          )}
        </Stack>
        {chosen && chosen.sharedWith.length > 0 && <Alert severity="warning">{chosen.label} is also used by {chosen.sharedWith.join(', ')}. Edits there affect {chosen.sharedWith.length > 1 ? 'all of them' : 'both'}.</Alert>}

        {query ? (
          <Section>{hits.map((f) => <FieldRow key={f.path.join('.')} field={f} full {...actions} />)}{!hits.length && <Typography color="textSecondary">No setting matches “{query}”.</Typography>}</Section>
        ) : <>
          {common.length > 0 && <Section title="Common settings">{common.map((f) => <FieldRow key={f.path.join('.')} field={f} full {...actions} />)}</Section>}

          <Section title="About this service">
            <Row id="ns" label="Namespace" help="The area of the cluster it lives in. Changing it installs a second copy and leaves the old one behind.">
              <TextInput id="ns" value={r.namespace} disabled={r.namespace.includes('{{')} commit={(v) => meta('namespace', v)} />
            </Row>
            {r.chartKind === 'remote' && <Row id="ver" label="Chart version" help="Version of the packaged setup, not of the app itself.">
              <TextInput id="ver" value={r.version ?? ''} disabled={r.version?.includes('{{')} placeholder="latest" commit={(v) => meta('version', v)} />
            </Row>}
            <Row id="inst" label="Installed" help={`When switched off, the next deployment uninstalls it from the cluster.${r.condition ? ` It also depends on "${r.condition}".` : ''}`}>
              {typeof r.installed === 'boolean' ? <Switch id="inst" checked={r.installed} onChange={(e) => meta('installed', e.target.checked)} /> : <code>{r.installed}</code>}
            </Row>
          </Section>

          <Section title="All settings">
            {!view.hasDefaults && r.chartKind === 'remote' && (
              <Alert severity="info" sx={{ mb: 1 }} action={<Button color="inherit" size="small" loading={fetching} onClick={async () => { setFetching(true); await act(() => post('chart-defaults', { id: r.id, env })); setFetching(false); }}>Load every setting from the chart</Button>}>
                Only settings already changed for this service are listed.
              </Alert>
            )}
            {fields.map((f) => <FieldRow key={f.key} field={f} {...actions} />)}
            <AddSetting path={[]} set={actions.set} />
          </Section>

          <Section title="Remove from the project">
            <Typography sx={{ mb: 2 }}>This deletes the entry from {r.file} and keeps its values files. It does not uninstall a service that is already running. To do that, switch off “Installed” and deploy first.</Typography>
            <Button color="error" variant="outlined" onClick={removeService}>Remove {r.name}</Button>
          </Section>
        </>}
      </Stack>}
    </Stack>
  );
}
