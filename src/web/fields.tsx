import { useEffect, useId, useState } from 'react';
import type { Field } from './api.ts';

type Path = (string | number)[];
export interface FieldActions {
  set: (path: Path, value: unknown) => Promise<boolean>;
  remove: (path: Path) => Promise<boolean>;
  reset: (path: Path) => Promise<boolean>;
  sourceName: (layer: number) => string;
  sharedWith: (layer: number) => string[];
}

const WORDS: Record<string, string> = {
  replicaCount: 'Number of copies', replicas: 'Number of copies', env: 'Environment variables', cpu: 'CPU', tls: 'HTTPS (TLS)', url: 'URL', ingress: 'Web access (ingress)',
  tag: 'Version (tag)', repository: 'Image location', limits: 'Maximum allowed', requests: 'Reserved', resources: 'CPU and memory', persistence: 'Storage',
  nodeSelector: 'Node selector', livenessProbe: 'Health check (restart if failing)', readinessProbe: 'Health check (ready for traffic)',
};
export function humanize(key: string): string {
  if (Object.hasOwn(WORDS, key)) return WORDS[key];
  const s = key.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1).replace(/ [A-Z](?=[a-z])/g, (m) => m.toLowerCase());
}

/** Text box that commits on Enter or when leaving it, and goes back to the real value if refused. */
export function TextInput({ value, commit, number, ...rest }: { value: string; commit: (v: string) => Promise<boolean>; number?: boolean } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = async () => { if (text !== value && !(await commit(text))) setText(value); };
  if (value.includes('\n')) {
    return <textarea id={rest.id} aria-label={rest['aria-label']} disabled={rest.disabled} rows={Math.min(14, value.split('\n').length + 1)} value={text} onChange={(e) => setText(e.target.value)} onBlur={done} />;
  }
  return (
    <input {...rest} type="text" inputMode={number ? 'decimal' : undefined} spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} onBlur={done}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setText(value); }} />
  );
}

function Scalar({ id, label, value, options, disabled, commit }: { id?: string; label?: string; value: any; options?: any[]; disabled?: boolean; commit: (v: unknown) => Promise<boolean> }) {
  if (typeof value === 'boolean') return <input id={id} aria-label={label} type="checkbox" className="switch" disabled={disabled} checked={value} onChange={(e) => commit(e.target.checked)} />;
  if (options) {
    return <select id={id} aria-label={label} disabled={disabled} value={JSON.stringify(value)} onChange={(e) => commit(JSON.parse(e.target.value))}>
      {!options.includes(value) && <option value={JSON.stringify(value)}>{String(value ?? 'not set')}</option>}
      {options.map((o) => <option key={JSON.stringify(o)} value={JSON.stringify(o)}>{String(o)}</option>)}
    </select>;
  }
  const number = typeof value === 'number';
  const parse = (t: string) => {
    // Unset or numeric settings accept plain numbers; anything else stays text.
    if ((number || value === null) && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(t) && String(Number(t)) === t) return Number(t);
    if (value === null && (t === 'true' || t === 'false')) return t === 'true';
    return t;
  };
  return <TextInput id={id} aria-label={label} number={number} disabled={disabled} placeholder={value === null ? 'not set' : 'empty'} value={value === null ? '' : String(value)} commit={(t) => commit(parse(t))} />;
}

export function FieldRow({ field: f, full, ...a }: { field: Field; full?: boolean } & FieldActions) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const name = full && f.path.length > 1 ? f.path.map((p) => humanize(String(p))).join(' › ') : humanize(f.key);
  if (f.kind === 'group') {
    return (
      <details className="group" open={open} onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
        <summary><b>{name}</b>{f.description && <span className="muted"> {f.description}</span>}</summary>
        {open && <div>
          {f.children!.map((c) => <FieldRow key={c.key} field={c} {...a} />)}
          {!f.locked && <AddSetting path={f.path} set={a.set} />}
        </div>}
      </details>
    );
  }
  const shared = a.sharedWith(f.source);
  return (
    <div className="field">
      <div className="label">
        <label htmlFor={id}>{name}</label>
        {f.description && <p>{f.description}</p>}
      </div>
      <div className="control">
        {f.kind === 'list'
          ? <ListEditor field={f} {...a} />
          : <Scalar id={id} value={f.value} options={f.options} disabled={!!f.locked} commit={(v) => a.set(f.path, v)} />}
        <p className="origin">
          {f.locked ?? (f.source < 0 ? 'Chart default' : <>Set in {a.sourceName(f.source)}{shared.length > 0 && <>, <b>shared with {shared.join(', ')}</b></>}</>)}
          {f.source >= 0 && !f.locked && <> <button className="link" onClick={() => a.reset(f.path)}>Undo override</button>{f.defaultValue !== undefined && f.kind === 'scalar' && ` (default: ${f.defaultValue === '' ? 'empty' : f.defaultValue})`}</>}
        </p>
      </div>
    </div>
  );
}

const blank = (v: any): any => (Array.isArray(v) ? [] : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).map((k) => [k, blank(v[k])])) : typeof v === 'boolean' ? false : '');

function ListEditor({ field: f, set, remove }: { field: Field } & FieldActions) {
  const items: any[] = f.value;
  const [draft, setDraft] = useState<any>();
  const shape = items.length ? blank(items.at(-1)) : /env/i.test(f.key) ? { name: '', value: '' } : '';
  const flat = shape && typeof shape === 'object' && !Array.isArray(shape);
  return (
    <div className="list">
      {items.map((item, i) => (
        <div className="row" key={i}>
          <Nested value={item} path={[...f.path, i]} set={set} disabled={!!f.locked} label={`${humanize(f.key)} ${i + 1}`} />
          {!f.locked && <button className="quiet" aria-label={`Remove entry ${i + 1}`} onClick={() => remove([...f.path, i])}>Remove</button>}
        </div>
      ))}
      {!items.length && draft === undefined && <span className="muted">Nothing here yet</span>}
      {!f.locked && (draft === undefined
        ? <button onClick={() => setDraft(structuredClone(shape))}>Add entry</button>
        : (
          <form className="row" onSubmit={async (e) => { e.preventDefault(); if (await set([...f.path, items.length], draft)) setDraft(undefined); }}>
            {flat
              ? <div className="nested">{Object.keys(draft).map((k, i) => typeof draft[k] === 'object'
                ? <p key={k} className="muted">{humanize(k)}: fill in after adding</p>
                : <label key={k}>{humanize(k)}<input autoFocus={i === 0} value={String(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} /></label>)}</div>
              : <input autoFocus required aria-label="New entry" value={String(draft)} onChange={(e) => setDraft(e.target.value)} />}
            <button className="primary">Add</button>
            <button type="button" className="quiet" onClick={() => setDraft(undefined)}>Cancel</button>
          </form>
        ))}
    </div>
  );
}

function Nested({ value, path, set, disabled, label }: { value: any; path: Path; set: FieldActions['set']; disabled: boolean; label: string }) {
  if (value && typeof value === 'object') {
    const keys = Array.isArray(value) ? value.map((_, i) => i) : Object.keys(value);
    if (!keys.length) return <span className="muted">empty</span>;
    return <div className="nested">{keys.map((k) => {
      const child = (value as any)[k];
      const title = typeof k === 'number' ? `Entry ${k + 1}` : humanize(k);
      const inner = <Nested value={child} path={[...path, k]} set={set} disabled={disabled} label={`${label} ${title}`} />;
      return child && typeof child === 'object' ? <div key={k} className="sub"><span>{title}</span>{inner}</div> : <label key={k}>{title}{inner}</label>;
    })}</div>;
  }
  return <Scalar label={label} value={value} disabled={disabled} commit={(v) => set(path, v)} />;
}

/** Add a setting by name, for charts whose options we cannot list. */
export function AddSetting({ path, set }: { path: Path; set: FieldActions['set'] }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [type, setType] = useState('text');
  if (!open) return <button className="quiet add-setting" onClick={() => setOpen(true)}>Add a setting{path.length ? ` to ${humanize(String(path.at(-1)))}` : ''}</button>;
  const typed = () => (type === 'number' ? Number(value) : type === 'yes/no' ? value === 'true' : type === 'list' ? value.split('\n').filter(Boolean) : value);
  return (
    <form className="inline" onSubmit={async (e) => { e.preventDefault(); if (await set([...path, name], typed())) { setOpen(false); setName(''); setValue(''); } }}>
      <label>Name<input autoFocus required value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} /></label>
      <label>Type<select value={type} onChange={(e) => { setType(e.target.value); setValue(e.target.value === 'yes/no' ? 'true' : ''); }}>{['text', 'number', 'yes/no', 'list'].map((t) => <option key={t}>{t}</option>)}</select></label>
      <label>Value{type === 'yes/no'
        ? <select value={value} onChange={(e) => setValue(e.target.value)}><option value="true">yes</option><option value="false">no</option></select>
        : type === 'list' ? <textarea rows={3} placeholder="One per line" value={value} onChange={(e) => setValue(e.target.value)} />
          : <input type={type === 'number' ? 'number' : 'text'} step="any" required={type === 'number'} value={value} onChange={(e) => setValue(e.target.value)} />}</label>
      <button className="primary">Add</button>
      <button type="button" className="quiet" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}
