import { Box, Chip, Paper } from '@mui/material';
import { SimpleTreeView, TreeItem } from '@mui/x-tree-view';
import { useState } from 'react';
import type { Ctx } from './App.tsx';
import { FileEditor } from './FileEditor.tsx';
import { FileIcon, FolderIcon } from './theme.tsx';

interface Folder { name: string; path: string; folders: Folder[]; files: string[] }

function toTree(files: string[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], files: [] };
  for (const file of files) {
    let at = root;
    for (const part of file.split('/').slice(0, -1)) {
      let next = at.folders.find((f) => f.name === part);
      if (!next) at.folders.push(next = { name: part, path: at.path ? `${at.path}/${part}` : part, folders: [], files: [] });
      at = next;
    }
    at.files.push(file);
  }
  const tidy = (f: Folder): Folder => {
    // Show "charts/web" as one row when "charts" holds nothing else.
    while (f.path && f.folders.length === 1 && !f.files.length) f = { ...f.folders[0], name: `${f.name}/${f.folders[0].name}` };
    return { ...f, folders: f.folders.map(tidy).sort((a, b) => a.name.localeCompare(b.name)), files: [...f.files].sort() };
  };
  return tidy(root);
}

const folderIds = (f: Folder): string[] => [...(f.path ? [`dir:${f.path}`] : []), ...f.folders.flatMap(folderIds)];

const Label = ({ icon, text, edited }: { icon: React.ReactNode; text: string; edited?: boolean }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
    {icon}<Box component="span" sx={{ flex: 1, overflowWrap: 'anywhere' }}>{text}</Box>
    {edited && <Chip size="small" color="warning" label="edited" title="Edited, not yet in your draft" />}
  </Box>
);

export function FileBrowser({ files, initial, ...ctx }: Ctx & { files: string[]; initial: { file: string; line?: number } }) {
  const [chosen, setChosen] = useState(initial);
  const open = files.includes(chosen.file) ? chosen.file : files[0];
  const tree = toTree(files);

  const contents = (f: Folder): React.ReactNode[] => [
    ...f.folders.map((d) => <TreeItem key={d.path} itemId={`dir:${d.path}`} label={<Label icon={<FolderIcon fontSize="small" color="action" />} text={d.name} />}>{contents(d)}</TreeItem>),
    ...f.files.map((file) => <TreeItem key={file} itemId={file} label={<Label icon={<FileIcon fontSize="small" color="action" />} text={file.slice(file.lastIndexOf('/') + 1)} edited={!!ctx.buffers[file]} />} />),
  ];
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '280px minmax(0, 1fr)' }, gap: 3, alignItems: 'start' }}>
      <Paper sx={{ p: 1 }}>
        <SimpleTreeView aria-label="Files" defaultExpandedItems={folderIds(tree)} selectedItems={open ?? null}
          onSelectedItemsChange={(_e, id) => { if (typeof id === 'string' && !id.startsWith('dir:')) setChosen({ file: id }); }}>
          {contents(tree)}
        </SimpleTreeView>
      </Paper>
      {open && <FileEditor key={open} {...ctx} path={open} line={chosen.line} embedded />}
    </Box>
  );
}
