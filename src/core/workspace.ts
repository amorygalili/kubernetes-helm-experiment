/** Files under one root folder, with edits held in memory until the user saves them. */
import fs from 'node:fs';
import path from 'node:path';
import { EditError } from './yamlEdit.ts';

interface Draft { base: string | null; text: string }
export interface Change { path: string; before: string | null; after: string }

const toDisk = (text: string, crlf: boolean) => (crlf ? text.replaceAll('\n', '\r\n') : text);
const usesCrlf = (raw: string) => raw.includes('\r\n') && !/(^|[^\r])\n/.test(raw);

export class Workspace {
  readonly root: string;
  private drafts = new Map<string, Draft>();

  constructor(root: string) {
    this.root = fs.realpathSync(root);
  }

  /** Normalise to a root-relative path with forward slashes, refusing anything outside the root. */
  rel(file: string): string {
    const abs = path.resolve(this.root, file);
    let probe = abs;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    const real = path.join(fs.realpathSync(probe), path.relative(probe, abs));
    const relative = path.relative(this.root, real);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new EditError(`"${file}" is outside the project folder.`);
    }
    if (relative.split(path.sep).includes('.git')) throw new EditError('Git internals cannot be opened.');
    return path.relative(this.root, abs).split(path.sep).join('/');
  }

  private disk(rel: string): string | null {
    try {
      return fs.readFileSync(path.join(this.root, rel), 'utf8');
    } catch (e: any) {
      if (e.code === 'ENOENT' || e.code === 'EISDIR' || e.code === 'ENOTDIR') return null;
      throw e;
    }
  }

  read(file: string): string | null {
    const rel = this.rel(file);
    const draft = this.drafts.get(rel);
    if (draft) return draft.text;
    const raw = this.disk(rel);
    return raw !== null && usesCrlf(raw) ? raw.replaceAll('\r\n', '\n') : raw;
  }

  write(file: string, text: string) {
    const rel = this.rel(file);
    const base = this.drafts.has(rel) ? this.drafts.get(rel)!.base : this.disk(rel);
    if (base !== null && toDisk(text, usesCrlf(base)) === base) this.drafts.delete(rel);
    else this.drafts.set(rel, { base, text });
  }

  /** Run several writes as one: if any step throws, none of them stick. */
  transaction<T>(fn: () => T): T {
    const before = new Map(this.drafts);
    try {
      return fn();
    } catch (e) {
      this.drafts = before;
      throw e;
    }
  }

  exists = (file: string) => this.drafts.has(this.rel(file)) || fs.existsSync(path.join(this.root, this.rel(file)));

  isDir(file: string): boolean {
    const rel = this.rel(file);
    if ([...this.drafts.keys()].some((k) => k.startsWith(rel + '/'))) return true;
    return fs.statSync(path.join(this.root, rel), { throwIfNoEntry: false })?.isDirectory() ?? false;
  }

  /** Files below a directory, drafts included. */
  list(dir: string): string[] {
    const rel = this.rel(dir);
    const out = new Set([...this.drafts.keys()].filter((k) => k.startsWith(rel ? rel + '/' : '')));
    const walk = (d: string, depth: number) => {
      if (depth > 6 || out.size > 2000) return;
      let entries: fs.Dirent[] = [];
      try { entries = fs.readdirSync(path.join(this.root, d), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const child = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory()) walk(child, depth + 1);
        else if (e.isFile()) out.add(child);
      }
    };
    walk(rel, 0);
    return [...out].sort();
  }

  changes(): Change[] {
    return [...this.drafts].map(([p, d]) => ({ path: p, before: d.base === null ? null : d.base.replaceAll('\r\n', '\n'), after: d.text }))
      .sort((a, b) => Number(a.before === null) - Number(b.before === null) || a.path.localeCompare(b.path));
  }

  discard(file?: string) {
    if (file === undefined) this.drafts.clear();
    else this.drafts.delete(this.rel(file));
  }

  save(): string[] {
    const stale = [...this.drafts].filter(([p, d]) => this.disk(p) !== d.base).map(([p]) => p);
    if (stale.length) {
      throw new EditError(`Nothing was saved: ${stale.join(', ')} changed on disk since you started editing. Discard your change to ${stale.length > 1 ? 'those files' : 'that file'} and redo it.`);
    }
    const saved: string[] = [];
    for (const [p, d] of [...this.drafts]) {
      const abs = path.join(this.root, p);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, toDisk(d.text, d.base !== null && usesCrlf(d.base)));
      this.drafts.delete(p);
      saved.push(p);
    }
    return saved;
  }

  /** Copy of the project with drafts applied, for running external checks. */
  exportTo(dest: string) {
    fs.cpSync(this.root, dest, { recursive: true, filter: (s) => !['.git', 'node_modules'].includes(path.basename(s)) });
    for (const [p, d] of this.drafts) {
      fs.mkdirSync(path.dirname(path.join(dest, p)), { recursive: true });
      fs.writeFileSync(path.join(dest, p), d.text);
    }
  }
}
