import { useEffect, useState } from 'react';
import { get, post } from './api.ts';
import type { ChangeView, CheckResult } from './api.ts';
import type { Ctx } from './App.tsx';

export function ChangesPage({ act, env, project, revision, buffers, go }: Ctx & { revision: number }) {
  const [changes, setChanges] = useState<ChangeView[]>();
  const [results, setResults] = useState<CheckResult[]>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { get<ChangeView[]>('changes').then(setChanges, () => {}); setResults(undefined); }, [revision, env]);

  const check = async () => {
    setBusy(true);
    try { setResults(await post<CheckResult[]>('check', { env })); } catch (e: any) { setResults([{ name: 'Check', ok: false, detail: e.message }]); }
    setBusy(false);
  };
  if (!changes) return null;
  return (
    <>
      <h1>Review changes</h1>
      <p className="lead">{changes.length ? 'Look over what will change, then save. Saving updates the files on this computer. Commit and deploy them the way your team normally does.' : 'There is nothing to save. You can still check that the project is valid.'}</p>
      {Object.keys(buffers).map((f) => <p className="warn" key={f}>Your edits to {f} are not in the draft yet, so they will not be saved. <button className="link" onClick={() => go({ at: 'file', path: f })}>Open the file</button></p>)}
      <div className="tools">
        {changes.length > 0 && <button className="primary" onClick={() => act(() => post('save'), 'Saved.')}>Save {changes.length} file{changes.length > 1 ? 's' : ''}</button>}
        <button onClick={check} disabled={busy}>{busy ? 'Checking…' : `Check for mistakes in “${env}”`}</button>
        {changes.length > 0 && <button className="quiet" onClick={() => confirm('Discard every unsaved change?') && act(() => post('discard'), 'Changes discarded.')}>Discard all</button>}
      </div>
      {!project.tools.helm && <p className="muted">Helm is not installed on this computer, so checking only covers files and links between them.</p>}
      {results && <ul className="results">{results.map((r, i) => <li key={i} className={r.ok ? 'ok' : 'fail'}><b>{r.ok ? 'OK' : 'Problem'}: {r.name}</b><pre>{r.detail}</pre></li>)}</ul>}
      {changes.map((c) => (
        <details key={c.path} className="diff" open={!c.isNew}>
          <summary><b>{c.path}</b>{c.isNew && <small> new file</small>} <button className="link" onClick={() => act(() => post('discard', { path: c.path }))}>Discard</button></summary>
          <pre>{c.patch.split('\n').slice(4).filter((l) => !l.startsWith('\\')).map((l, i) => <span key={i} className={l[0] === '+' ? 'plus' : l[0] === '-' ? 'minus' : l.startsWith('@@') ? 'hunk' : ''}>{l.startsWith('@@') ? '⋯' : l || ' '}</span>)}</pre>
        </details>
      ))}
    </>
  );
}
