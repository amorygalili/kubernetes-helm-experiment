import { Accordion, AccordionDetails, AccordionSummary, Box, Button, IconButton, Link, MenuItem, Stack, Switch, TextField, Typography } from '@mui/material';
import type { TextFieldProps } from '@mui/material';
import { useEffect, useId, useState } from 'react';
import type { Field } from './api.ts';
import { AddIcon, DeleteIcon, ExpandIcon } from './theme.tsx';

type Path = (string | number)[];
export interface FieldActions {
  set: (path: Path, value: unknown) => Promise<boolean>;
  remove: (path: Path) => Promise<boolean>;
  reset: (path: Path) => Promise<boolean>;
  sourceName: (layer: number) => string;
  open: (at: { file: string; line: number }) => void;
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

/** Label and help on the left, control on the right. */
export function Row({ id, label, help, children }: { id: string; label: string; help?: string; children: React.ReactNode }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 2fr) minmax(0, 3fr)' }, columnGap: 4, rowGap: 0.5, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
      <Box>
        <Typography component="label" htmlFor={id} sx={{ fontWeight: 500 }}>{label}</Typography>
        {help && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{help}</Typography>}
      </Box>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </Box>
  );
}

/** Text box that commits on Enter or when leaving it, and goes back to the real value if refused. */
export function TextInput({ value, commit, number, ariaLabel, ...rest }: { value: string; commit: (v: string) => Promise<boolean>; number?: boolean; ariaLabel?: string } & Pick<TextFieldProps, 'id' | 'label' | 'disabled' | 'placeholder'>) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const done = async () => { if (text !== value && !(await commit(text))) setText(value); };
  const multiline = value.includes('\n');
  return (
    <TextField {...rest} multiline={multiline} maxRows={14} value={text} onChange={(e) => setText(e.target.value)} onBlur={done}
      onKeyDown={(e) => { if (e.key === 'Enter' && !multiline) (e.target as HTMLElement).blur(); if (e.key === 'Escape') setText(value); }}
      slotProps={{ htmlInput: { spellCheck: false, inputMode: number ? 'decimal' : undefined, 'aria-label': ariaLabel } }} />
  );
}

/** `label` shows a floating label; `name` is only read by screen readers. */
function Scalar({ id, label, name, value, options, disabled, commit }: { id?: string; label?: string; name: string; value: any; options?: any[]; disabled?: boolean; commit: (v: unknown) => Promise<boolean> }) {
  if (typeof value === 'boolean') return <Switch id={id} disabled={disabled} checked={value} onChange={(e) => commit(e.target.checked)} slotProps={{ input: { 'aria-label': name } }} />;
  if (options) {
    const all = options.includes(value) ? options : [value, ...options];
    return (
      <TextField select id={id} label={label} disabled={disabled} value={JSON.stringify(value)} onChange={(e) => commit(JSON.parse(e.target.value))} slotProps={{ select: { SelectDisplayProps: { 'aria-label': name } } }}>
        {all.map((o) => <MenuItem key={JSON.stringify(o)} value={JSON.stringify(o)}>{String(o ?? 'not set')}</MenuItem>)}
      </TextField>
    );
  }
  const number = typeof value === 'number';
  const parse = (t: string) => {
    // Unset or numeric settings accept plain numbers; anything else stays text.
    if ((number || value === null) && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(t) && String(Number(t)) === t) return Number(t);
    if (value === null && (t === 'true' || t === 'false')) return t === 'true';
    return t;
  };
  return <TextInput id={id} label={label} ariaLabel={name} number={number} disabled={disabled} placeholder={value === null ? 'not set' : 'empty'} value={value === null ? '' : String(value)} commit={(t) => commit(parse(t))} />;
}

export function FieldRow({ field: f, full, ...a }: { field: Field; full?: boolean } & FieldActions) {
  const id = useId();
  const name = full && f.path.length > 1 ? f.path.map((p) => humanize(String(p))).join(' › ') : humanize(f.key);
  if (f.kind === 'group') {
    return (
      <Accordion slotProps={{ transition: { unmountOnExit: true } }}>
        <AccordionSummary expandIcon={<ExpandIcon />}>
          <Box><Typography sx={{ fontWeight: 600 }}>{name}</Typography>{f.description && <Typography variant="body2" color="textSecondary">{f.description}</Typography>}</Box>
        </AccordionSummary>
        <AccordionDetails>
          {f.children!.map((c) => <FieldRow key={c.key} field={c} {...a} />)}
          {!f.locked && <AddSetting path={f.path} set={a.set} />}
        </AccordionDetails>
      </Accordion>
    );
  }
  const shared = a.sharedWith(f.source);
  const place = (text: string) => (f.at
    ? <Link component="button" type="button" variant="body2" title={`Open ${f.at.file} at line ${f.at.line}`} sx={{ verticalAlign: 'baseline', textAlign: 'left' }} onClick={() => a.open(f.at!)}>{text}</Link>
    : text);
  return (
    <Row id={id} label={name} help={f.description}>
      {f.kind === 'list'
        ? <ListEditor field={f} {...a} />
        : <Scalar id={id} name={name} value={f.value} options={f.options} disabled={!!f.locked} commit={(v) => a.set(f.path, v)} />}
      <Typography variant="body2" color="textSecondary" component="div" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
        {f.locked ? <>{f.locked} {f.at && place('Show in file')}</> : (f.source < 0 ? place('Chart default') : <>Set in {place(a.sourceName(f.source))}{shared.length > 0 && <>, <b>shared with {shared.join(', ')}</b></>}</>)}
        {f.source >= 0 && !f.locked && <> <Link component="button" type="button" variant="body2" sx={{ verticalAlign: 'baseline' }} onClick={() => a.reset(f.path)}>Undo override</Link>{f.defaultValue !== undefined && f.kind === 'scalar' && ` (default: ${f.defaultValue === '' ? 'empty' : f.defaultValue})`}</>}
      </Typography>
    </Row>
  );
}

const blank = (v: any): any => (Array.isArray(v) ? [] : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).map((k) => [k, blank(v[k])])) : typeof v === 'boolean' ? false : '');
const columns = { flex: 1, minWidth: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 1 };

function ListEditor({ field: f, set, remove }: { field: Field } & FieldActions) {
  const items: any[] = f.value;
  const [draft, setDraft] = useState<any>();
  const shape = items.length ? blank(items.at(-1)) : /env/i.test(f.key) ? { name: '', value: '' } : '';
  const flat = shape && typeof shape === 'object' && !Array.isArray(shape);
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start' }}>
      {items.map((item, i) => (
        <Stack direction="row" spacing={1} key={i} sx={{ width: '100%', alignItems: 'center' }}>
          <Nested value={item} path={[...f.path, i]} set={set} disabled={!!f.locked} name={`${humanize(f.key)} ${i + 1}`} />
          {!f.locked && <IconButton size="small" aria-label={`Remove entry ${i + 1}`} onClick={() => remove([...f.path, i])}><DeleteIcon fontSize="small" /></IconButton>}
        </Stack>
      ))}
      {!items.length && draft === undefined && <Typography color="textSecondary">Nothing here yet</Typography>}
      {!f.locked && (draft === undefined
        ? <Button size="small" startIcon={<AddIcon />} onClick={() => setDraft(structuredClone(shape))}>Add entry</Button>
        : (
          <Stack component="form" spacing={1} sx={{ width: '100%' }} onSubmit={async (e: React.FormEvent) => { e.preventDefault(); if (await set([...f.path, items.length], draft)) setDraft(undefined); }}>
            {flat
              ? <Box sx={columns}>{Object.keys(draft).map((k, i) => typeof draft[k] === 'object'
                ? <Typography key={k} variant="body2" color="textSecondary">{humanize(k)}: fill in after adding</Typography>
                : <TextField key={k} label={humanize(k)} autoFocus={i === 0} value={String(draft[k])} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />)}</Box>
              : <TextField autoFocus required label="New entry" value={String(draft)} onChange={(e) => setDraft(e.target.value)} />}
            <Stack direction="row" spacing={1}><Button size="small" type="submit" variant="contained">Add</Button><Button size="small" onClick={() => setDraft(undefined)}>Cancel</Button></Stack>
          </Stack>
        ))}
    </Stack>
  );
}

function Nested({ value, path, set, disabled, name, label }: { value: any; path: Path; set: FieldActions['set']; disabled: boolean; name: string; label?: string }) {
  if (value && typeof value === 'object') {
    const keys: (string | number)[] = Array.isArray(value) ? value.map((_, i) => i) : Object.keys(value);
    if (!keys.length) return <Typography variant="body2" color="textSecondary">empty</Typography>;
    return <Box sx={columns}>{keys.map((k) => {
      const child = value[k];
      const title = typeof k === 'number' ? `Entry ${k + 1}` : humanize(k);
      const inner = <Nested key={k} value={child} path={[...path, k]} set={set} disabled={disabled} name={`${name} ${title}`} label={title} />;
      return child && typeof child === 'object'
        ? <Stack key={k} spacing={1} sx={{ gridColumn: '1 / -1', pl: 1.5, borderLeft: 2, borderColor: 'divider' }}><Typography variant="body2" color="textSecondary">{title}</Typography>{inner}</Stack>
        : typeof child === 'boolean' ? <Box key={k}><Typography variant="caption" color="textSecondary">{title}</Typography>{inner}</Box> : inner;
    })}</Box>;
  }
  return <Scalar label={label} name={name} value={value} disabled={disabled} commit={(v) => set(path, v)} />;
}

/** Add a setting by name, for charts whose options we cannot list. */
export function AddSetting({ path, set }: { path: Path; set: FieldActions['set'] }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [type, setType] = useState('text');
  if (!open) return <Button size="small" startIcon={<AddIcon />} sx={{ mt: 1 }} onClick={() => setOpen(true)}>Add a setting{path.length ? ` to ${humanize(String(path.at(-1)))}` : ''}</Button>;
  const typed = () => (type === 'number' ? Number(value) : type === 'yes/no' ? value === 'true' : type === 'list' ? value.split('\n').filter(Boolean) : value);
  const input = { label: 'Value', value, onChange: (e: { target: { value: string } }) => setValue(e.target.value) };
  return (
    <Stack component="form" spacing={1.5} sx={{ py: 2 }} onSubmit={async (e: React.FormEvent) => { e.preventDefault(); if (await set([...path, name], typed())) { setOpen(false); setName(''); setValue(''); } }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <TextField autoFocus required label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        <TextField select label="Type" sx={{ maxWidth: { sm: 130 } }} value={type} onChange={(e) => { setType(e.target.value); setValue(e.target.value === 'yes/no' ? 'true' : ''); }}>{['text', 'number', 'yes/no', 'list'].map((t) => <MenuItem key={t} value={t}>{t}</MenuItem>)}</TextField>
        {type === 'yes/no' ? <TextField select {...input}><MenuItem value="true">yes</MenuItem><MenuItem value="false">no</MenuItem></TextField>
          : type === 'list' ? <TextField {...input} multiline minRows={3} placeholder="One per line" />
            : <TextField {...input} type={type === 'number' ? 'number' : 'text'} required={type === 'number'} slotProps={{ htmlInput: { step: 'any' } }} />}
      </Stack>
      <Stack direction="row" spacing={1}><Button size="small" type="submit" variant="contained">Add</Button><Button size="small" onClick={() => setOpen(false)}>Cancel</Button></Stack>
    </Stack>
  );
}
