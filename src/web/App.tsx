import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post } from './api.ts';
import type { ProjectView, ReleaseView } from './api.ts';
import { AddPage } from './AddPage.tsx';
import { ChangesPage } from './ChangesPage.tsx';
import { FileEditor } from './FileEditor.tsx';
import type { Buffers } from './FileEditor.tsx';
import { ServicePage } from './ServicePage.tsx';

export type Page = { at: 'home' } | { at: 'service'; id: string } | { at: 'add' } | { at: 'changes' } | { at: 'file'; path: string };
export interface Ctx {
  env: string;
  project: ProjectView;
  go: (p: Page) => void;
  /** Run an edit, refresh everything, and report problems. Resolves to false on failure. */
  act: (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;
  buffers: Buffers;
  setBuffer: (path: string, value: Buffers[string] | undefined) => void;
}

export function App() {
  const [env, setEnv] = useState('default');
  const [project, setProject] = useState<ProjectView>();
  const [service, setService] = useState<ReleaseView>();
  const [page, setPage] = useState<Page>({ at: 'home' });
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>();
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const latest = useRef(0);
  const [buffers, setBuffers] = useState<Buffers>({});
  const setBuffer: Ctx['setBuffer'] = (path, value) => setBuffers(({ [path]: _old, ...rest }) => (value ? { ...rest, [path]: value } : rest));

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    const [p, s] = await Promise.all([
      get<ProjectView>('project', { env }),
      page.at === 'service' ? get<ReleaseView>('release', { id: page.id, env }).catch(() => undefined) : undefined,
    ]);
    if (turn !== latest.current) return; // a newer refresh is on its way
    setProject(p);
    setService(s);
    setRevision((r) => r + 1);
  }, [env, page]);

  useEffect(() => { refresh().catch((e) => setNotice({ text: e.message, bad: true })); }, [refresh]);
  useEffect(() => {
    if (!notice || notice.bad) return;
    const t = setTimeout(() => setNotice(undefined), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  const act: Ctx['act'] = async (fn, done) => {
    try {
      await fn();
      await refresh();
      setNotice(done ? { text: done, bad: false } : undefined);
      return true;
    } catch (e: any) {
      setNotice({ text: e.message, bad: true });
      await refresh().catch(() => {});
      return false;
    }
  };
  const go = (p: Page) => { setNotice(undefined); setPage(p); };

  if (!project) return <p className="loading">{notice?.text ?? 'Reading the project…'}</p>;
  const ctx: Ctx = { env, project, go, act, buffers, setBuffer };
  const shown = project.releases.filter((r) => `${r.name} ${r.namespace}`.toLowerCase().includes(query.toLowerCase()));
  const groups = [...new Set(shown.map((r) => r.namespace))].sort();

  return (
    <div className="app">
      <header className="top">
        <button className="brand" onClick={() => go({ at: 'home' })}>{project.root}</button>
        <label className="env">Environment
          <select value={env} onChange={(e) => setEnv(e.target.value)}>{project.environments.map((e) => <option key={e}>{e}</option>)}</select>
        </label>
        <button className={project.changes ? 'primary' : ''} onClick={() => go({ at: 'changes' })}>
          {project.changes ? `Review ${project.changes} changed file${project.changes > 1 ? 's' : ''}` : 'No unsaved changes'}
        </button>
      </header>
      <nav className="side" aria-label="Services">
        <button className="add" onClick={() => go({ at: 'add' })}>Add something new</button>
        <input type="search" placeholder="Find a service" aria-label="Find a service" value={query} onChange={(e) => setQuery(e.target.value)} />
        {groups.map((g) => (
          <section key={g}>
            <h2>{g || 'No namespace'}</h2>
            {shown.filter((r) => r.namespace === g).map((r) => (
              <button key={r.id} className="item" aria-current={page.at === 'service' && page.id === r.id ? 'page' : undefined} onClick={() => go({ at: 'service', id: r.id })}>
                <span>{r.name}</span>{r.installed === false && <small>off</small>}
              </button>
            ))}
          </section>
        ))}
        {!shown.length && <p className="muted">{project.releases.length ? 'Nothing matches.' : 'No services yet.'}</p>}
      </nav>
      <main>
        {page.at === 'home' && <Home {...ctx} />}
        {page.at === 'add' && <AddPage {...ctx} />}
        {page.at === 'changes' && <ChangesPage {...ctx} revision={revision} />}
        {page.at === 'file' && <FileEditor key={page.path} {...ctx} path={page.path} />}
        {page.at === 'service' && (service?.release.id === page.id
          ? <ServicePage key={page.id + env} {...ctx} view={service} />
          : project.releases.some((r) => r.id === page.id) ? <p className="muted">Loading…</p> : <p>This service is not part of the “{env}” environment. Pick another one from the list.</p>)}
      </main>
      {notice && <div className={notice.bad ? 'notice bad' : 'notice'} role={notice.bad ? 'alert' : 'status'}><span>{notice.text}</span><button onClick={() => setNotice(undefined)} aria-label="Dismiss">×</button></div>}
    </div>
  );
}

function Home({ project, env, go }: Ctx) {
  return (
    <>
      <h1>{project.releases.length} service{project.releases.length === 1 ? '' : 's'} in “{env}”</h1>
      <p className="lead">Pick a service to change its settings. Your edits are kept as a draft until you review and save them, and saving only updates files. Nothing is deployed from here.</p>
      {project.problems.length > 0 && (
        <section className="warn"><h2>Needs attention</h2><ul>{project.problems.map((p) => <li key={p}>{p}</li>)}</ul></section>
      )}
      <h2>Project files</h2>
      <ul className="files">
        {project.helmfiles.map((h) => <li key={h.path}><button className="link" onClick={() => go({ at: 'file', path: h.path })}>{h.path}</button> <span className="muted">{h.releases} service{h.releases === 1 ? '' : 's'}</span></li>)}
      </ul>
      {project.charts.length > 0 && <>
        <h2>Local charts</h2>
        <ul className="files">{project.charts.map((c) => <li key={c.path}><button className="link" onClick={() => go({ at: 'file', path: `${c.path}/values.yaml` })}>{c.path}</button> <span className="muted">{c.description}</span></li>)}</ul>
      </>}
    </>
  );
}
