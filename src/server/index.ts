import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createTwoFilesPatch } from 'diff';
import { HelmProject } from '../core/project.ts';
import { addResource, addService } from '../core/scaffold.ts';
import { availableTools, check, fetchDefaults } from '../core/tools.ts';
import { Workspace } from '../core/workspace.ts';
import { EditError, parse } from '../core/yamlEdit.ts';

const EDITABLE = /\.(ya?ml|gotmpl|tpl|json|txt|md)$|(^|\/)(\.helmignore|NOTES\.txt)$/;

export function createServer(hp: HelmProject, dist: string) {
  const { ws } = hp;
  const guardFile = (file: string) => {
    const rel = ws.rel(file);
    if (!EDITABLE.test(rel)) throw new EditError('This type of file cannot be opened here.');
    if (hp.secretFiles().has(rel)) throw new EditError('Encrypted secrets are not opened by this tool.');
    return rel;
  };
  const releaseView = async (id: string, env: string) => {
    const { release } = hp.release(id, env);
    const files = [release.file, ...release.layers.filter((l) => l.kind === 'file').map((l) => l.file!), ...(release.chartPath ? ws.list(release.chartPath) : [])];
    const secrets = hp.secretFiles();
    return { release, fields: hp.fields(release), hasDefaults: hp.defaultsText(release) !== null, files: [...new Set(files)].filter((f) => EDITABLE.test(f) && !secrets.has(f)) };
  };

  type Handler = (q: any) => unknown;
  const routes: Record<string, Handler> = {
    'GET /api/project': async (q) => ({ ...hp.load(q.env || 'default'), root: path.basename(ws.root), tools: await availableTools(), changes: ws.changes().length }),
    'GET /api/release': (q) => releaseView(q.id, q.env),
    'GET /api/file': (q) => {
      const file = guardFile(q.path);
      const text = ws.read(file);
      if (text === null) throw new EditError(`${file} does not exist.`);
      return { path: file, text };
    },
    'GET /api/changes': () => ws.changes().map((c) => ({ path: c.path, isNew: c.before === null, patch: createTwoFilesPatch(c.path, c.path, c.before ?? '', c.after, '', '', { context: 3 }) })),

    'POST /api/file': (b) => {
      const file = guardFile(b.path);
      if (typeof b.text !== 'string') throw new EditError('Missing text.');
      ws.write(file, b.text);
      const problem = /\.ya?ml$/.test(file) && !file.includes('/templates/') ? parse(b.text).problem : undefined;
      return { warning: problem };
    },
    'POST /api/value': (b) => ({ file: b.reset ? hp.resetValue(b.id, b.env, b.path) : hp.setValue(b.id, b.env, b.path, b.value, b.target ?? 'auto', b.remove === true) }),
    'POST /api/meta': (b) => hp.setMeta(b.id, b.env, b.key, b.value),
    'POST /api/release/remove': (b) => hp.removeRelease(b.id, b.env),
    'POST /api/service': (b) => addService(hp, b),
    'POST /api/resource': (b) => ({ files: addResource(hp, b) }),
    'POST /api/chart-defaults': async (b) => {
      const { release, project } = hp.release(b.id, b.env);
      await fetchDefaults(hp, release, project.repositories);
    },
    'POST /api/check': (b) => check(hp, b.env),
    'POST /api/save': () => ({ saved: ws.save() }),
    'POST /api/discard': (b) => ws.discard(b.path),
  };

  return http.createServer(async (req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body ?? {}));
    };
    try {
      // Only pages served from this machine may talk to us (blocks DNS rebinding and cross-site requests).
      const host = req.headers.host ?? '';
      if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) return send(403, { error: 'Forbidden host' });
      if (req.headers.origin && req.headers.origin !== `http://${host}`) return send(403, { error: 'Forbidden origin' });
      const url = new URL(req.url ?? '/', 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return serveStatic(dist, url.pathname, res);
      const handler = routes[`${req.method} ${url.pathname}`];
      if (!handler) return send(404, { error: 'Not found' });
      let input: any = Object.fromEntries(url.searchParams);
      if (req.method === 'POST') {
        if (!req.headers['content-type']?.startsWith('application/json')) return send(415, { error: 'Expected JSON' });
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > 5_000_000) return send(413, { error: 'Too large' });
          chunks.push(c);
        }
        input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      }
      // Synchronous edits are all-or-nothing.
      send(200, await (req.method === 'POST' && url.pathname !== '/api/save' ? ws.transaction(() => handler(input)) : handler(input)));
    } catch (e: any) {
      if (e instanceof EditError) return send(400, { error: e.message });
      console.error(e);
      send(500, { error: 'Something went wrong. Details are in the terminal.' });
    }
  });
}

function serveStatic(dist: string, urlPath: string, res: http.ServerResponse) {
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  let file = path.join(dist, path.normalize(decodeURIComponent(urlPath)));
  if (!file.startsWith(dist) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) file = path.join(dist, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(503, { 'content-type': 'text/plain' });
    return res.end('The interface has not been built yet. Run: npm run build');
  }
  res.writeHead(200, { 'content-type': (types[path.extname(file)] ?? 'application/octet-stream') + '; charset=utf-8' });
  fs.createReadStream(file).pipe(res);
}

function findRoot(start: string): string {
  for (let d = start; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (path.dirname(d) === d) return start;
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { root: { type: 'string' }, port: { type: 'string', default: '4680' }, open: { type: 'boolean', default: false } } });
  const target = path.resolve(positionals[0] ?? 'helmfile.yaml');
  if (!fs.existsSync(target)) {
    console.error(`Cannot find ${target}\nUsage: npm start -- path/to/helmfile.yaml [--root folder] [--port 4680] [--open]`);
    process.exit(1);
  }
  const root = values.root ? path.resolve(values.root) : findRoot(path.dirname(target));
  const hp = new HelmProject(new Workspace(root), target);
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dist');
  createServer(hp, dist).listen(Number(values.port), '127.0.0.1', () => {
    const url = `http://localhost:${values.port}`;
    console.log(`Helmfile Studio: ${url}\nProject folder:  ${root}`);
    if (values.open) {
      const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
      spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
    }
  });
}
