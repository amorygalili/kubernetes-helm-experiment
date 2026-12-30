import { Accordion, AccordionDetails, AccordionSummary, Alert, AlertTitle, Box, Button, Chip, Stack, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { get, post } from './api.ts';
import type { ChangeView, CheckResult } from './api.ts';
import type { Ctx } from './App.tsx';
import { ExpandIcon, mono } from './theme.tsx';

const tint = (line: string) => {
  const c = line[0] === '+' ? 'success' : line[0] === '-' ? 'error' : undefined;
  return c && { bgcolor: `color-mix(in srgb, var(--mui-palette-${c}-main) 16%, transparent)` };
};

export function ChangesPage({ act, env, project, revision, buffers, go, confirm }: Ctx & { revision: number }) {
  const [changes, setChanges] = useState<ChangeView[]>();
  const [results, setResults] = useState<CheckResult[]>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { get<ChangeView[]>('changes').then(setChanges, () => {}); setResults(undefined); }, [revision, env]);

  const check = async () => {
    setBusy(true);
    try { setResults(await post<CheckResult[]>('check', { env })); } catch (e: any) { setResults([{ name: 'Check', ok: false, detail: e.message }]); }
    setBusy(false);
  };
  const discardAll = async () => {
    if (await confirm({ title: 'Discard every unsaved change?', text: 'Your draft will be thrown away. This cannot be undone.', action: 'Discard all' })) act(() => post('discard'), 'Changes discarded.');
  };
  if (!changes) return null;
  return (
    <Stack spacing={2} sx={{ maxWidth: 900 }}>
      <Typography variant="h1">Review changes</Typography>
      <Typography>{changes.length ? 'Look over what will change, then save. Saving updates the files on this computer. Commit and deploy them the way your team normally does.' : 'There is nothing to save. You can still check that the project is valid.'}</Typography>
      {Object.keys(buffers).map((f) => (
        <Alert severity="warning" key={f} action={<Button color="inherit" size="small" onClick={() => go({ at: 'file', path: f })}>Open the file</Button>}>Your edits to {f} are not in the draft yet, so they will not be saved.</Alert>
      ))}
      <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1 }}>
        {changes.length > 0 && <Button variant="contained" onClick={() => act(() => post('save'), 'Saved.')}>Save {changes.length} file{changes.length > 1 ? 's' : ''}</Button>}
        <Button variant="outlined" onClick={check} loading={busy}>Check for mistakes in “{env}”</Button>
        {changes.length > 0 && <Button color="error" onClick={discardAll}>Discard all</Button>}
      </Stack>
      {!project.tools.helm && <Typography color="textSecondary">Helm is not installed on this computer, so checking only covers files and links between them.</Typography>}
      {results?.map((r, i) => <Alert key={i} severity={r.ok ? 'success' : 'error'}><AlertTitle>{r.name}</AlertTitle><Box sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.detail}</Box></Alert>)}
      <Box>
        {changes.map((c) => (
          <Accordion key={c.path} defaultExpanded={!c.isNew}>
            <AccordionSummary expandIcon={<ExpandIcon />}>
              <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere', mr: 1 }}>{c.path}</Typography>{c.isNew && <Chip size="small" label="new file" />}
            </AccordionSummary>
            <AccordionDetails>
              <Box component="pre" sx={{ m: 0, mb: 1, overflowX: 'auto', fontFamily: mono, fontSize: '.85rem', lineHeight: 1.6 }}>
                {c.patch.split('\n').slice(4).filter((l) => l && !l.startsWith('\\')).map((l, i) => <Box component="span" key={i} sx={{ display: 'block', minWidth: 'max-content', px: 1, ...tint(l) }}>{l.startsWith('@@') ? '⋯' : l}</Box>)}
              </Box>
              <Button size="small" color="error" onClick={() => act(() => post('discard', { path: c.path }))}>Discard this change</Button>
            </AccordionDetails>
          </Accordion>
        ))}
      </Box>
    </Stack>
  );
}
