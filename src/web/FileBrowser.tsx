import { useState } from 'react';
import type { Ctx } from './App.tsx';
import { FileEditor } from './FileEditor.tsx';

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

export function FileBrowser({ files, initial, ...ctx }: Ctx & { files: string[]; initial: string }) {
  const [chosen, setChosen] = useState(initial);
  const open = files.includes(chosen) ? chosen : files[0];

  const contents = (f: Folder) => (
    <ul>
      {f.folders.map((d) => <li key={d.path}><details open><summary>{d.name}</summary>{contents(d)}</details></li>)}
      {f.files.map((file) => (
        <li key={file}>
          <button className="item" aria-current={file === open ? 'true' : undefined} onClick={() => setChosen(file)}>
            <span>{file.slice(file.lastIndexOf('/') + 1)}</span>{ctx.buffers[file] && <small title="Edited, not yet in your draft">edited</small>}
          </button>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="browser">
      <nav className="tree" aria-label="Files">{contents(toTree(files))}</nav>
      {open && <FileEditor key={open} {...ctx} path={open} embedded />}
    </div>
  );
}
