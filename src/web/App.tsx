import {
  Alert, AppBar, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Drawer, IconButton, InputAdornment, List,
  ListItemButton, ListItemText, ListSubheader, MenuItem, Paper, Snackbar, Stack, TextField, Toolbar, Typography,
} from '@mui/material';
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post } from './api.ts';
import type { ProjectView, ReleaseView } from './api.ts';
import { AddPage } from './AddPage.tsx';
import { ChangesPage } from './ChangesPage.tsx';
import { FileEditor } from './FileEditor.tsx';
import type { Buffers } from './FileEditor.tsx';
import { ServicePage } from './ServicePage.tsx';
import { AddIcon, MenuIcon, SearchIcon } from './theme.tsx';

export type Page = { at: 'home' } | { at: 'service'; id: string } | { at: 'add' } | { at: 'changes' } | { at: 'file'; path: string };
export interface Question { title: string; text: string; action: string }
export interface Ctx {
  env: string;
  project: ProjectView;
  go: (p: Page) => void;
  /** Run an edit, refresh everything, and report problems. Resolves to false on failure. */
  act: (fn: () => Promise<unknown>, done?: string) => Promise<boolean>;
  /** Ask before something hard to undo. */
  confirm: (q: Question) => Promise<boolean>;
  buffers: Buffers;
  setBuffer: (path: string, value: Buffers[string] | undefined) => void;
}

const WIDTH = 270;

export function App() {
  const [env, setEnv] = useState('default');
  const [project, setProject] = useState<ProjectView>();
  const [service, setService] = useState<ReleaseView>();
  const [page, setPage] = useState<Page>({ at: 'home' });
  const [notice, setNotice] = useState<{ text: string; bad: boolean }>();
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [menu, setMenu] = useState(false);
  const [question, setQuestion] = useState<Question & { answer: (yes: boolean) => void }>();
  const [asking, setAsking] = useState(false);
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
  const confirm: Ctx['confirm'] = (q) => new Promise((answer) => { setQuestion({ ...q, answer }); setAsking(true); });
  const answer = (yes: boolean) => { question?.answer(yes); setAsking(false); };
  const go = (p: Page) => { setNotice(undefined); setMenu(false); setPage(p); };

  if (!project) {
    return <Stack sx={{ alignItems: 'center', p: 6, gap: 2 }}>{notice ? <Alert severity="error">{notice.text}</Alert> : <><CircularProgress /><Typography>Reading the project…</Typography></>}</Stack>;
  }
  const ctx: Ctx = { env, project, go, act, confirm, buffers, setBuffer };
  const shown = project.releases.filter((r) => `${r.name} ${r.namespace}`.toLowerCase().includes(query.toLowerCase()));
  const groups = [...new Set(shown.map((r) => r.namespace))].sort();

  const services = (
    <Box component="nav" aria-label="Services" sx={{ p: 2 }}>
      <Button fullWidth variant="outlined" startIcon={<AddIcon />} onClick={() => go({ at: 'add' })} sx={{ mb: 2 }}>Add something new</Button>
      <TextField type="search" placeholder="Find a service" value={query} onChange={(e) => setQuery(e.target.value)}
        slotProps={{ htmlInput: { 'aria-label': 'Find a service' }, input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }} />
      {groups.map((g) => (
        <List key={g} dense subheader={<ListSubheader disableGutters sx={{ px: 1, bgcolor: 'transparent', position: 'static' }}>{g || 'No namespace'}</ListSubheader>}>
          {shown.filter((r) => r.namespace === g).map((r) => {
            const here = page.at === 'service' && page.id === r.id;
            return (
              <ListItemButton key={r.id} selected={here} aria-current={here ? 'page' : undefined} onClick={() => go({ at: 'service', id: r.id })} sx={{ borderRadius: 1 }}>
                <ListItemText primary={r.name} sx={{ overflowWrap: 'anywhere' }} />{r.installed === false && <Chip size="small" label="off" />}
              </ListItemButton>
            );
          })}
        </List>
      ))}
      {!shown.length && <Typography color="textSecondary" sx={{ p: 1 }}>{project.releases.length ? 'Nothing matches.' : 'No services yet.'}</Typography>}
    </Box>
  );
  const paper = { width: WIDTH, boxSizing: 'border-box', borderWidth: '0 1px 0 0' };

  return (
    <Box sx={{ display: 'flex' }}>
      <AppBar position="fixed" color="inherit" elevation={0} sx={{ zIndex: (t) => t.zIndex.drawer + 1, borderWidth: '0 0 1px' }}>
        <Toolbar sx={{ gap: { xs: 1, sm: 2 } }}>
          <IconButton edge="start" aria-label="Show services" onClick={() => setMenu(!menu)} sx={{ display: { md: 'none' } }}><MenuIcon /></IconButton>
          <Button color="inherit" onClick={() => go({ at: 'home' })} sx={{ mr: 'auto', fontSize: '1.05rem', fontWeight: 650, minWidth: 0 }}>{project.root}</Button>
          <TextField select label="Environment" value={env} onChange={(e) => setEnv(e.target.value)} sx={{ width: { xs: 120, sm: 180 } }}>
            {project.environments.map((e) => <MenuItem key={e} value={e}>{e}</MenuItem>)}
          </TextField>
          <Button variant={project.changes ? 'contained' : 'outlined'} onClick={() => go({ at: 'changes' })}>
            {project.changes ? `Review ${project.changes}` : 'No'}
            <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' }, whiteSpace: 'pre' }}>{project.changes ? ` changed file${project.changes > 1 ? 's' : ''}` : ' unsaved'}</Box>
            {!project.changes && <Box component="span" sx={{ whiteSpace: 'pre' }}> changes</Box>}
          </Button>
        </Toolbar>
      </AppBar>
      <Drawer variant="permanent" sx={{ width: WIDTH, flexShrink: 0, display: { xs: 'none', md: 'block' } }} slotProps={{ paper: { sx: paper } }}><Toolbar />{services}</Drawer>
      <Drawer variant="temporary" open={menu} onClose={() => setMenu(false)} sx={{ display: { md: 'none' } }} slotProps={{ paper: { sx: paper } }}><Toolbar />{services}</Drawer>
      <Box component="main" sx={{ flex: 1, minWidth: 0, p: { xs: 2, sm: 4 }, pb: 12 }}>
        <Toolbar />
        {page.at === 'home' && <Home {...ctx} />}
        {page.at === 'add' && <AddPage {...ctx} />}
        {page.at === 'changes' && <ChangesPage {...ctx} revision={revision} />}
        {page.at === 'file' && <FileEditor key={page.path} {...ctx} path={page.path} />}
        {page.at === 'service' && (service?.release.id === page.id
          ? <ServicePage key={page.id + env} {...ctx} view={service} />
          : project.releases.some((r) => r.id === page.id) ? <CircularProgress /> : <Alert severity="info">This service is not part of the “{env}” environment. Pick another one from the list.</Alert>)}
      </Box>
      <Snackbar open={!!notice} autoHideDuration={notice?.bad ? null : 4000} onClose={(_e, why) => why !== 'clickaway' && setNotice(undefined)} anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}>
        <Alert variant="filled" severity={notice?.bad ? 'error' : 'success'} onClose={() => setNotice(undefined)} sx={{ maxWidth: 640 }}>{notice?.text}</Alert>
      </Snackbar>
      <Dialog open={asking} onClose={() => answer(false)}>
        <DialogTitle>{question?.title}</DialogTitle>
        <DialogContent><DialogContentText>{question?.text}</DialogContentText></DialogContent>
        <DialogActions><Button onClick={() => answer(false)}>Cancel</Button><Button color="error" variant="contained" onClick={() => answer(true)}>{question?.action}</Button></DialogActions>
      </Dialog>
    </Box>
  );
}

function Home({ project, env, go }: Ctx) {
  const files = (title: string, rows: { path: string; open: string; note: string }[]) => (
    <Box component="section">
      <Typography variant="h2" sx={{ mb: 1 }}>{title}</Typography>
      <Paper><List dense>{rows.map((r) => <ListItemButton key={r.path} onClick={() => go({ at: 'file', path: r.open })}><ListItemText primary={r.path} secondary={r.note} /></ListItemButton>)}</List></Paper>
    </Box>
  );
  return (
    <Stack spacing={3} sx={{ maxWidth: 860 }}>
      <Box>
        <Typography variant="h1" gutterBottom>{project.releases.length} service{project.releases.length === 1 ? '' : 's'} in “{env}”</Typography>
        <Typography>Pick a service to change its settings. Your edits are kept as a draft until you review and save them, and saving only updates files. Nothing is deployed from here.</Typography>
      </Box>
      {project.problems.map((p) => <Alert severity="warning" key={p}>{p}</Alert>)}
      {files('Project files', project.helmfiles.map((h) => ({ path: h.path, open: h.path, note: `${h.releases} service${h.releases === 1 ? '' : 's'}` })))}
      {project.charts.length > 0 && files('Local charts', project.charts.map((c) => ({ path: c.path, open: `${c.path}/values.yaml`, note: c.description })))}
    </Stack>
  );
}
