import { useState } from 'react';
import { post } from './api.ts';
import type { Field, ReleaseView } from './api.ts';
import type { Ctx } from './App.tsx';
import { AddSetting, FieldRow, humanize, TextInput } from './fields.tsx';
import type { FieldActions } from './fields.tsx';

const COMMON = [/^replica(s|Count)$/i, /^image\.(repository|tag)$/i, /^image$/i, /^(service\.)?port$/i, /^ingress\.(enabled|host|hostname|hosts)$/i, /^env$/i, /^(extraEnv|extraEnvVars|environment)$/i, /^persistence\.(enabled|size)$/i, /^resources\.(requests|limits)\.(cpu|memory)$/i];

const leaves = (fields: Field[]): Field[] => fields.flatMap((f) => (f.children?.length ? leaves(f.children) : [f]));

export function ServicePage({ view, env, act, go }: Ctx & { view: ReleaseView }) {
  const { release: r, fields } = view;
  const [tab, setTab] = useState<'settings' | 'files'>('settings');
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<'auto' | number>('auto');
  const [fetching, setFetching] = useState(false);

  const send = (body: object) => act(() => post('value', { id: r.id, env, target, ...body }));
  const actions: FieldActions = {
    set: (path, value) => send({ path, value }),
    remove: (path) => send({ path, remove: true }),
    reset: (path) => send({ path, reset: true }),
    sourceName: (i) => (i < 0 ? 'chart default' : r.layers[i]?.label ?? ''),
    sharedWith: (i) => r.layers[i]?.sharedWith ?? [],
  };
  const all = leaves(fields);
  const common = all.filter((f) => COMMON.some((re) => re.test(f.path.join('.'))));
  const hits = query ? all.filter((f) => `${f.path.join('.')} ${humanize(f.key)} ${f.description ?? ''}`.toLowerCase().includes(query.toLowerCase())) : [];
  const editable = r.layers.filter((l) => l.editable);
  const chosen = target === 'auto' ? undefined : r.layers[target];
  const meta = (key: string, value: unknown) => act(() => post('meta', { id: r.id, env, key, value }));

  return (
    <>
      <div className="title">
        <h1>{r.name}</h1>
        <p className="muted">{r.chartKind === 'local' ? `Local chart ${r.chartPath ?? r.chart}` : `Chart ${r.chart}`}, listed in {r.file}</p>
      </div>
      {r.notes.map((n) => <p className="warn" key={n}>{n}</p>)}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'settings'} onClick={() => setTab('settings')}>Settings</button>
        <button role="tab" aria-selected={tab === 'files'} onClick={() => setTab('files')}>Files</button>
      </div>

      {tab === 'files' && <>
        <p>These files make up the service. Editing them directly gives full control, including templates.</p>
        <ul className="files">{view.files.map((f) => <li key={f}><button className="link" onClick={() => go({ at: 'file', path: f })}>{f}</button></li>)}</ul>
      </>}

      {tab === 'settings' && <>
        <div className="tools">
          <input type="search" placeholder="Search settings" aria-label="Search settings" value={query} onChange={(e) => setQuery(e.target.value)} />
          {editable.length > 1 && (
            <label>Save edits in
              <select value={target} onChange={(e) => setTarget(e.target.value === 'auto' ? 'auto' : Number(e.target.value))}>
                <option value="auto">wherever each setting is now</option>
                {editable.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
              </select>
            </label>
          )}
        </div>
        {chosen && chosen.sharedWith.length > 0 && <p className="warn">{chosen.label} is also used by {chosen.sharedWith.join(', ')}. Edits there affect {chosen.sharedWith.length > 1 ? 'all of them' : 'both'}.</p>}

        {query ? (
          <section className="fields">{hits.map((f) => <FieldRow key={f.path.join('.')} field={f} full {...actions} />)}{!hits.length && <p className="muted">No setting matches “{query}”.</p>}</section>
        ) : <>
          {common.length > 0 && <section className="fields"><h2>Common settings</h2>{common.map((f) => <FieldRow key={f.path.join('.')} field={f} full {...actions} />)}</section>}

          <section className="fields">
            <h2>About this service</h2>
            <div className="field">
              <div className="label"><label htmlFor="ns">Namespace</label><p>The area of the cluster it lives in. Changing it installs a second copy and leaves the old one behind.</p></div>
              <div className="control"><TextInput id="ns" value={r.namespace} disabled={r.namespace.includes('{{')} commit={(v) => meta('namespace', v)} /></div>
            </div>
            {r.chartKind === 'remote' && <div className="field">
              <div className="label"><label htmlFor="ver">Chart version</label><p>Version of the packaged setup, not of the app itself.</p></div>
              <div className="control"><TextInput id="ver" value={r.version ?? ''} disabled={r.version?.includes('{{')} placeholder="latest" commit={(v) => meta('version', v)} /></div>
            </div>}
            <div className="field">
              <div className="label"><label htmlFor="inst">Installed</label><p>When switched off, the next deployment uninstalls it from the cluster.{r.condition && ` It also depends on "${r.condition}".`}</p></div>
              <div className="control">{typeof r.installed === 'boolean'
                ? <input id="inst" type="checkbox" className="switch" checked={r.installed} onChange={(e) => meta('installed', e.target.checked)} />
                : <code>{r.installed}</code>}</div>
            </div>
          </section>

          <section className="fields">
            <h2>All settings</h2>
            {!view.hasDefaults && r.chartKind === 'remote' && (
              <p>Only settings already changed for this service are listed. <button disabled={fetching} onClick={async () => { setFetching(true); await act(() => post('chart-defaults', { id: r.id, env })); setFetching(false); }}>{fetching ? 'Downloading…' : 'Load every setting from the chart'}</button></p>
            )}
            {fields.map((f) => <FieldRow key={f.key} field={f} {...actions} />)}
            <AddSetting path={[]} set={actions.set} />
          </section>

          <section className="fields danger">
            <h2>Remove from the project</h2>
            <p>This deletes the entry from {r.file} and keeps its values files. It does not uninstall a service that is already running. To do that, switch off “Installed” and deploy first.</p>
            <button onClick={async () => { if (confirm(`Remove ${r.name} from ${r.file}?`) && await act(() => post('release/remove', { id: r.id, env }), `${r.name} removed from the draft.`)) go({ at: 'home' }); }}>Remove {r.name}</button>
          </section>
        </>}
      </>}
    </>
  );
}
