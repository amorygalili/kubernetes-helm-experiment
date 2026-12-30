import { yaml } from '@codemirror/lang-yaml';
import CodeMirror from '@uiw/react-codemirror';
import { useEffect, useState } from 'react';
import { get, post } from './api.ts';
import type { Ctx } from './App.tsx';

const dark = matchMedia('(prefers-color-scheme: dark)').matches;

export function FileEditor({ path, act }: Ctx & { path: string }) {
  const [saved, setSaved] = useState<string>();
  const [text, setText] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => { get<{ text: string }>('file', { path }).then((f) => { setSaved(f.text); setText(f.text); }, (e) => setMessage(e.message)); }, [path]);
  const keep = () => act(async () => {
    const { warning } = await post('file', { path, text });
    setSaved(text);
    setMessage(warning ?? '');
  }, 'Added to your draft.');
  return (
    <>
      <h1>{path}</h1>
      {message && <p className="warn">{message}</p>}
      {saved !== undefined && <>
        <CodeMirror value={text} onChange={setText} extensions={[yaml()]} theme={dark ? 'dark' : 'light'} minHeight="300px" maxHeight="70vh" />
        <div className="tools"><button className="primary" disabled={text === saved} onClick={keep}>Keep changes in draft</button>{text !== saved && <button className="quiet" onClick={() => setText(saved)}>Revert</button>}</div>
      </>}
    </>
  );
}
