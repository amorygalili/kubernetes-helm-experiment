import { yaml } from '@codemirror/lang-yaml';
import CodeMirror from '@uiw/react-codemirror';
import { useEffect, useState } from 'react';
import { get, post } from './api.ts';
import type { Ctx } from './App.tsx';

const dark = matchMedia('(prefers-color-scheme: dark)').matches;

/** Text typed but not yet kept in the draft. `base` is the version it was typed over. */
export type Buffers = Record<string, { base: string; text: string }>;

export function FileEditor({ path, act, buffers, setBuffer, embedded }: Ctx & { path: string; embedded?: boolean }) {
  const [saved, setSaved] = useState<string>();
  const [message, setMessage] = useState('');
  const buffer = buffers[path];
  const text = buffer?.text ?? saved ?? '';
  const dirty = buffer !== undefined;
  const stale = dirty && saved !== undefined && buffer.base !== saved;

  useEffect(() => {
    let current = true;
    get<{ text: string }>('file', { path }).then((f) => current && setSaved(f.text), (e) => current && setMessage(e.message));
    return () => { current = false; };
  }, [path]);

  const change = (next: string) => setBuffer(path, next === saved ? undefined : { base: buffer?.base ?? saved!, text: next });
  const keep = () => act(async () => {
    const { warning } = await post('file', { path, text });
    setSaved(text);
    setBuffer(path, undefined);
    setMessage(warning ?? '');
  }, 'Added to your draft.');

  return (
    <div className="editor" onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (dirty && !stale) keep(); } }}>
      {embedded ? <h2>{path}</h2> : <h1>{path}</h1>}
      {message && <p className="warn">{message}</p>}
      {stale && <p className="warn">This file was changed elsewhere, for example in the Settings form, after you started typing. Keeping your text will replace that change. Revert shows the latest version.</p>}
      {saved !== undefined && <>
        <CodeMirror value={text} onChange={change} extensions={[yaml()]} theme={dark ? 'dark' : 'light'} minHeight="300px" maxHeight="65vh" />
        <div className="tools">
          <button className="primary" disabled={!dirty} onClick={keep}>Keep changes in draft</button>
          {dirty && <button className="quiet" onClick={() => setBuffer(path, undefined)}>Revert</button>}
        </div>
      </>}
    </div>
  );
}
