/** Understands helmfiles: which releases exist, where their settings come from, and how to change them. */
import path from 'node:path';
import { isAlias, isMap } from 'yaml';
import { decodeKey, deleteIn, describeKeys, docValues, EditError, enclosingConditions, findNode, isTemplated, keyText, parse, setIn, toValue } from './yamlEdit.ts';
import type { Parsed, Path } from './yamlEdit.ts';
import type { Workspace } from './workspace.ts';

const posix = path.posix;
type Json = any;

export interface Layer {
  id: number;
  label: string;
  kind: 'defaults' | 'file' | 'inline' | 'secret' | 'missing' | 'unresolved';
  file?: string;
  base: Path;
  editable: boolean;
  reason?: string;
  sharedWith: string[];
}

export interface Release {
  id: string;
  file: string;
  doc: number;
  index: number;
  name: string;
  namespace: string;
  chart: string;
  chartKind: 'local' | 'remote';
  chartPath?: string;
  version?: string;
  installed: boolean | string;
  condition?: string;
  /** Wrapped in a template condition that rules out the current environment. */
  excluded: boolean;
  notes: string[];
  layers: Layer[];
  setPaths: string[][];
}

export interface Field {
  path: Path;
  key: string;
  kind: 'group' | 'list' | 'scalar';
  value: Json;
  defaultValue?: Json;
  type: 'string' | 'number' | 'boolean' | 'null' | 'list' | 'group';
  description?: string;
  options?: Json[];
  /** Layer the effective value comes from; -1 is the chart's defaults. */
  source: number;
  /** Where the effective value is written, with a 1-based line. Absent if that is not a project file. */
  at?: { file: string; line: number };
  locked?: string;
  children?: Field[];
}

export interface Helmfile { path: string; releases: number; problem?: string }
export interface Project {
  main: string;
  helmfiles: Helmfile[];
  environments: string[];
  repositories: { name: string; url: string; oci: boolean }[];
  releases: Release[];
  charts: { path: string; name: string; description: string }[];
  problems: string[];
}

interface FileInfo { path: string; parsed: Parsed; docs: Json[]; templates: Json; envValues: Json }

const isObj = (v: any): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const asList = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v]);

export function mergeValues(a: any, b: any): any {
  if (!isObj(a) || !isObj(b)) return b;
  const out = { ...a };
  for (const k of Object.keys(b)) if (k !== '__proto__') out[k] = k in a ? mergeValues(a[k], b[k]) : b[k];
  return out;
}

/** Evaluates only simple lookups. Anything else gives null, and the UI says it could not be worked out. */
export function renderSimple(text: string, ctx: Json): string | null {
  let failed = false;
  const out = text.replace(/\{\{-?\s*(?:`([^`]*)`|"([^"]*)"|\.([\w.]+))\s*-?\}\}/g, (_m, tick, str, ref) => {
    if (tick !== undefined || str !== undefined) return tick ?? str;
    const v = ref.split('.').reduce((o: any, k: string) => (isObj(o) ? o[k] : undefined), ctx);
    if (v === undefined || v === null || typeof v === 'object') failed = true;
    return String(v);
  });
  if (failed) return null;
  if (!out.includes('{{')) return out;
  return out === text ? null : renderSimple(out, ctx);
}

export class HelmProject {
  readonly ws: Workspace;
  readonly main: string;
  /** Defaults fetched for remote charts, keyed by chart + version. */
  remoteDefaults = new Map<string, string>();

  constructor(ws: Workspace, main: string) {
    this.ws = ws;
    this.main = ws.rel(main);
  }

  // ------------------------------------------------------------ loading

  private inDir(file: string, ref: string) {
    return this.ws.rel(posix.isAbsolute(ref) || path.isAbsolute(ref) ? ref : posix.join(posix.dirname(file), ref));
  }

  load(env: string): Project {
    const problems: string[] = [];
    const files: FileInfo[] = [];
    const seen = new Set<string>();
    const environments = new Set<string>(['default']);
    const repositories: Project['repositories'] = [];

    const readBase = (file: string, into: FileInfo, trail: string[]) => {
      if (trail.includes(file)) return;
      const text = this.ws.read(file);
      if (text === null) return void problems.push(`${into.path} refers to ${file}, which does not exist.`);
      absorb(file, docValues(parse(text)), into, [...trail, file]);
    };
    const absorb = (file: string, docs: Json[], into: FileInfo, trail: string[]) => {
      for (const d of docs) {
        if (!isObj(d)) continue;
        for (const b of asList(d.bases)) {
          const ref = renderSimple(String(b), { Environment: { Name: env } });
          if (ref === null) problems.push(`${file}: could not work out the path "${b}".`);
          else this.attempt(problems, () => readBase(this.inDir(file, ref), into, trail));
        }
        for (const r of asList(d.repositories)) if (isObj(r)) repositories.push({ name: String(r.name), url: String(r.url ?? ''), oci: r.oci === true });
        if (isObj(d.templates)) into.templates = { ...into.templates, ...d.templates };
        if (isObj(d.environments)) {
          for (const name of Object.keys(d.environments)) if (!name.includes('{{')) environments.add(name);
          for (const v of asList(d.environments[env]?.values)) {
            if (isObj(v)) into.envValues = mergeValues(into.envValues, v);
            else {
              const ref = renderSimple(String(v), { Environment: { Name: env } });
              const text = ref && this.attempt(problems, () => this.ws.read(this.inDir(file, ref)));
              if (text) into.envValues = mergeValues(into.envValues, docValues(parse(text))[0] ?? {});
            }
          }
        }
      }
    };

    const visit = (file: string) => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = this.ws.read(file);
      if (text === null) return void problems.push(`${file} does not exist.`);
      const parsed = parse(text);
      const info: FileInfo = { path: file, parsed, docs: docValues(parsed), templates: {}, envValues: {} };
      if (parsed.problem) problems.push(`${file}: ${parsed.problem}`);
      files.push(info);
      absorb(file, info.docs, info, [file]);
      for (const d of info.docs) {
        for (const h of asList(d?.helmfiles)) {
          const raw = String(isObj(h) ? h.path : h);
          const ref = renderSimple(raw, { Environment: { Name: env }, Values: info.envValues });
          if (ref === null) problems.push(`${file}: could not work out the helmfile path "${raw}".`);
          else if (/^\w+::|:\/\//.test(ref)) problems.push(`${file} includes a remote helmfile (${ref}), which is not shown here.`);
          else this.attempt(problems, () => this.expand(this.inDir(file, ref)).forEach(visit));
        }
      }
    };
    if (this.ws.isDir(this.main)) this.expand(this.main).forEach(visit);
    else visit(this.main);

    const every = files.flatMap((f) => this.releasesOf(f, env));
    this.markShared(every);
    const releases = every.filter((r) => !r.excluded);
    const names = new Map<string, string>();
    for (const r of releases) {
      const key = `${r.namespace}/${r.name}`;
      if (names.has(key)) problems.push(`"${r.name}" is defined twice (${names.get(key)} and ${r.file}).`);
      names.set(key, r.file);
      if (r.chartKind === 'local' && !r.chartPath) problems.push(`${r.name}: its chart "${r.chart}" was not found.`);
      for (const l of r.layers) if (l.kind === 'missing') problems.push(`${r.name}: values file ${l.file} does not exist.`);
    }
    return {
      main: this.main,
      helmfiles: files.map((f) => ({ path: f.path, releases: releases.filter((r) => r.file === f.path).length, problem: f.parsed.problem })),
      environments: [...environments],
      repositories: repositories.filter((r, i) => repositories.findIndex((o) => o.name === r.name) === i),
      releases,
      charts: this.charts(releases),
      problems: [...new Set(problems)],
    };
  }

  private attempt<T>(problems: string[], fn: () => T): T | undefined {
    try { return fn(); } catch (e) {
      if (!(e instanceof EditError)) throw e;
      problems.push(e.message);
    }
  }

  private expand(ref: string): string[] {
    if (!ref.includes('*')) return this.ws.isDir(ref) ? this.ws.list(ref).filter((f) => posix.dirname(f) === ref && /\.ya?ml(\.gotmpl)?$/.test(f)) : [ref];
    const fixed = ref.slice(0, ref.indexOf('*'));
    const dir = fixed.includes('/') ? fixed.slice(0, fixed.lastIndexOf('/')) : '';
    const re = new RegExp('^' + ref.split(/(\*\*\/|\*)/).map((s) => (s === '**/' ? '(?:.*/)?' : s === '*' ? '[^/]*' : s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('') + '$');
    return this.ws.list(dir).filter((f) => re.test(f));
  }

  private releasesOf(f: FileInfo, env: string): Release[] {
    const out: Release[] = [];
    f.docs.forEach((d, doc) => {
      if (!Array.isArray(d?.releases)) return;
      d.releases.forEach((own: Json, index: number) => {
        if (!isObj(own)) return;
        const inherited = asList(own.inherit).reduce((acc, i) => mergeValues(acc, f.templates[i?.template] ?? {}), {});
        const eff: Json = { ...inherited, ...own };
        const name = String(eff.name ?? '(unnamed)');
        const namespace = String(eff.namespace ?? '');
        const ctx = { Environment: { Name: env }, Values: f.envValues, StateValues: f.envValues, Release: { Name: name, Namespace: namespace } };
        const show = (v: any) => renderSimple(String(v ?? ''), ctx) ?? String(v ?? '');
        const chart = show(eff.chart);
        const notes: string[] = [];
        let chartPath: string | undefined;
        let local = /^\.{0,2}\//.test(chart) || chart === '.';
        if (!chart.includes('{{') && !chart.includes('://')) {
          try {
            const p = this.inDir(f.path, chart);
            if (this.ws.isDir(p)) { chartPath = p; local = true; }
          } catch (e: any) { if (local) notes.push(e.message); }
        }
        const base: Path = [doc, 'releases', index];
        if (name.includes('{{')) notes.push('This service is generated by a template, so some details can only be changed in the Files tab.');
        for (const k of ['valuesTemplate', 'setTemplate', 'jsonPatches', 'strategicMergePatches', 'transformers', 'hooks'])
          if (eff[k]) notes.push(`This service also uses "${k}", which is not shown in the form.`);
        const at = findNode(f.parsed, base)?.range?.[0] ?? 0;
        let excluded = false;
        for (const c of enclosingConditions(f.parsed.source, at)) {
          const m = /^if (eq|ne) (?:\.Environment\.Name "([^"]*)"|"([^"]*)" \.Environment\.Name)$/.exec(c);
          if (!m) notes.push(`This service only exists under a template condition: ${c}`);
          else if ((m[1] === 'eq') !== ((m[2] ?? m[3]) === env)) excluded = true;
        }
        out.push({
          excluded,
          id: [f.path, doc, index, name].join('|'), file: f.path, doc, index, name, namespace, chart,
          chartKind: local ? 'local' : 'remote', chartPath,
          version: eff.version === undefined ? undefined : show(eff.version),
          installed: typeof eff.installed === 'string' ? show(eff.installed) : eff.installed !== false,
          condition: eff.condition ? String(eff.condition) : undefined,
          notes,
          layers: this.layersOf(f, base, eff, ctx),
          setPaths: asList(eff.set).filter(isObj).map((s) => String(s.name).split(/(?<!\\)\./).map((x) => x.replaceAll('\\.', '.'))),
        });
      });
    });
    return out;
  }

  private layersOf(f: FileInfo, base: Path, eff: Json, ctx: Json): Layer[] {
    const ownValues = findNode(f.parsed, [...base, 'values']);
    const own = ownValues !== undefined && !isAlias(ownValues);
    const layers: Layer[] = [];
    const add = (l: Omit<Layer, 'id' | 'sharedWith'>) => layers.push({ ...l, id: layers.length, sharedWith: [] });

    asList(eff.values).forEach((v, j) => {
      if (isObj(v)) {
        const editable = own && !f.parsed.problem;
        return add({ kind: 'inline', label: `${f.path} (inside the service)`, file: f.path, base: [...base, 'values', j], editable, reason: editable ? undefined : 'These settings come from a shared template in the helmfile.' });
      }
      const ref = renderSimple(String(v), ctx);
      if (ref === null || /^\w+(\+\w+)?::|:\/\//.test(ref)) return add({ kind: 'unresolved', label: String(v), base: [0], editable: false, reason: 'This file is chosen by a template or stored elsewhere.' });
      let file: string;
      try { file = this.inDir(f.path, ref); } catch (e: any) { return add({ kind: 'unresolved', label: ref, base: [0], editable: false, reason: e.message }); }
      const text = this.ws.read(file);
      const problem = text === null ? undefined : parse(text).problem;
      add({ kind: text === null ? 'missing' : 'file', label: file, file, base: [0], editable: !problem, reason: problem });
    });
    for (const s of asList(eff.secrets)) add({ kind: 'secret', label: String(s), base: [0], editable: false, reason: 'Encrypted secrets are not opened by this tool.' });
    return layers;
  }

  private markShared(releases: Release[]) {
    const users = new Map<string, Set<string>>();
    for (const r of releases) for (const l of r.layers) if (l.kind === 'file') users.set(l.file!, (users.get(l.file!) ?? new Set()).add(r.name));
    for (const r of releases) for (const l of r.layers) if (l.kind === 'file') l.sharedWith = [...users.get(l.file!)!].filter((n) => n !== r.name);
  }

  private charts(releases: Release[]): Project['charts'] {
    const dirs = new Set(releases.map((r) => r.chartPath).filter((p): p is string => !!p));
    for (const f of this.ws.list('')) if (posix.basename(f) === 'Chart.yaml' && !/\/charts\/[^/]+\/charts\//.test('/' + f)) dirs.add(posix.dirname(f));
    return [...dirs].sort().map((p) => {
      const meta = docValues(parse(this.ws.read(`${p}/Chart.yaml`) ?? ''))[0] ?? {};
      return { path: p, name: String(meta.name ?? posix.basename(p)), description: String(meta.description ?? '') };
    });
  }

  release(id: string, env: string): { project: Project; release: Release } {
    const project = this.load(env);
    const release = project.releases.find((r) => r.id === id);
    if (!release) throw new EditError('That service no longer exists or has moved. Pick it again from the list.');
    return { project, release };
  }

  /** Files whose contents must never be shown. */
  secretFiles(): Set<string> {
    const out = new Set<string>();
    for (const env of this.load('default').environments) {
      for (const r of this.load(env).releases) for (const l of r.layers) {
        if (l.kind === 'secret') try { out.add(this.inDir(r.file, l.label)); } catch { /* outside the project */ }
      }
    }
    return out;
  }

  // ------------------------------------------------------------ settings

  defaultsText(r: Release): string | null {
    if (r.chartPath) return this.ws.read(`${r.chartPath}/values.yaml`);
    return this.remoteDefaults.get(`${r.chart}@${r.version ?? ''}`) ?? null;
  }

  fields(r: Release): Field[] {
    const defaults = this.defaultsText(r);
    const help = defaults ? describeKeys(defaults) : new Map<string, string>();
    let schema: Json;
    try { schema = r.chartPath && JSON.parse(this.ws.read(`${r.chartPath}/values.schema.json`) ?? 'null'); } catch { /* unreadable schema: just no hints */ }

    interface Src { layer: number; p: Parsed; node: any; doc: number; key?: any }
    const sources: Src[] = [];
    if (defaults) { const p = parse(defaults); sources.push({ layer: -1, p, node: p.docs[0]?.contents, doc: 0 }); }
    for (const l of r.layers) {
      if (l.kind !== 'file' && l.kind !== 'inline') continue;
      const p = parse(this.ws.read(l.file!)!);
      const doc = l.base[0] as number;
      // Inline settings inherited from a template are not at this path; layersOf marked them read-only.
      sources.push({ layer: l.id, p, node: l.kind === 'inline' && !l.editable ? undefined : l.base.length > 1 ? findNode(p, l.base) : p.docs[doc]?.contents, doc });
    }
    const deref = (s: Src): Src => (isAlias(s.node) ? { ...s, node: s.node.resolve(s.p.docs[s.doc]) } : s);
    const entries = (s: Src): [string, Src][] => {
      const out: [string, Src][] = [];
      for (const pair of s.node.items as any[]) {
        const child = deref({ ...s, node: pair.value, key: pair.key });
        if (keyText(pair.key) === '<<') { if (isMap(child.node)) out.unshift(...entries(child)); }
        else out.push([decodeKey(s.p, pair.key), child]);
      }
      return out;
    };

    const build = (path: string[], srcs: Src[], sub: Json): Field => {
      const top = srcs.at(-1)!;
      const pinned = r.setPaths.some((s) => s.join('\0') === path.join('\0')) ? 'Fixed by a "set" entry in the helmfile.' : undefined;
      const file = top.layer >= 0 ? r.layers[top.layer].file : r.chartPath && `${r.chartPath}/values.yaml`;
      const at = file && top.key?.range && !pinned ? { file, line: top.p.source.slice(0, top.key.range[0]).split('\n').length } : undefined;
      const base = { path, key: path.at(-1) ?? '', description: help.get(path.join('\0')) ?? sub?.description, source: top.layer, at };
      const valueOf = (s: Src) => toValue(s.p, s.node, s.p.docs[s.doc]);
      if (isMap(top.node)) {
        let from = srcs.length - 1;
        while (from > 0 && isMap(srcs[from - 1].node)) from--;
        const children = new Map<string, Src[]>();
        for (const s of srcs.slice(from)) for (const [k, c] of entries(s)) {
          const list = (children.get(k) ?? []).filter((x) => x.layer !== s.layer);
          children.set(k, [...list, c]);
        }
        return { ...base, kind: 'group', type: 'group', value: null, locked: pinned, children: [...children].map(([k, s]) => build([...path, k], s, sub?.properties?.[k])) };
      }
      const value = top.node ? valueOf(top) : null;
      const locked = pinned ?? (isTemplated(top.p, top.node) ? 'Calculated by a template. Change it in the Files tab.' : undefined);
      const def = srcs[0].layer === -1 && srcs.length > 1 ? valueOf(srcs[0]) : undefined;
      if (Array.isArray(value)) return { ...base, kind: 'list', type: 'list', value, defaultValue: def, locked };
      return { ...base, kind: 'scalar', type: value === null ? 'null' : (typeof value as any), value, defaultValue: def, options: Array.isArray(sub?.enum) ? sub.enum : undefined, locked };
    };
    const maps = sources.map(deref).filter((s) => isMap(s.node));
    return maps.length ? build([], maps, schema).children! : [];
  }

  private fieldAt(fields: Field[], path: Path): Field | undefined {
    let list: Field[] | undefined = fields;
    let hit: Field | undefined;
    for (const k of path) {
      if (hit?.kind === 'list') return hit;
      hit = list?.find((f) => f.key === String(k));
      if (!hit) return undefined;
      list = hit.children;
    }
    return hit;
  }

  private edit(file: string, fn: (text: string) => string) {
    this.ws.write(file, fn(this.ws.read(file) ?? ''));
  }

  /** Change one setting, in the layer where the change will actually take effect. */
  setValue(id: string, env: string, path: Path, value: Json, target: number | 'auto', remove = false): string {
    if (!path.length) throw new EditError('Choose a setting first.');
    let { release: r } = this.release(id, env);
    const field = this.fieldAt(this.fields(r), path);
    if (field?.locked) throw new EditError(field.locked);
    const owner = field && field.kind !== 'group' ? field.source : -1;

    let layer = target === 'auto' ? (owner >= 0 ? r.layers[owner] : r.layers.findLast((l) => l.editable)) : r.layers[target];
    if (target !== 'auto' && (!layer || !layer.editable)) throw new EditError('That location cannot be edited.');
    if (layer && owner > layer.id) throw new EditError(`${r.layers[owner].label} also sets this and would win. Save it there, or remove that override first.`);
    if (layer && !layer.editable) throw new EditError(layer.reason ?? 'That location cannot be edited.');
    if (!layer) {
      r = this.attachValuesFile(r, env);
      layer = r.layers.at(-1)!;
    }
    if ((layer.kind === 'inline' || layer.file!.endsWith('.gotmpl')) && JSON.stringify(value ?? '').includes('{{')) {
      throw new EditError('"{{" has a special meaning in this file. Use the Files tab to add it.');
    }

    // Helm replaces lists whole, so changing one entry of an inherited list needs a full copy.
    let where = path;
    if (field?.kind === 'list' && field.path.length < path.length && field.source !== layer.id) {
      if (JSON.stringify(field.value).includes('{{')) throw new EditError('This list contains template code. Copy it in the Files tab.');
      const holder = { list: structuredClone(field.value) };
      const keys = ['list', ...path.slice(field.path.length)] as any[];
      const parent = keys.slice(0, -1).reduce((o, k) => o[k], holder as any);
      if (!remove) parent[keys.at(-1)] = value;
      else if (Array.isArray(parent)) parent.splice(keys.at(-1), 1);
      else delete parent[keys.at(-1)];
      where = field.path;
      value = holder.list;
      remove = false;
    }
    const full = [...layer.base, ...where];
    this.edit(layer.file!, (t) => (remove ? deleteIn(t, full) : setIn(t, full, value)));
    return layer.file!;
  }

  /** Remove the winning override so the value underneath shows through. */
  resetValue(id: string, env: string, path: Path): string {
    const { release: r } = this.release(id, env);
    const field = this.fieldAt(this.fields(r), path);
    if (!field || field.source < 0) throw new EditError('This setting is already at its default.');
    const layer = r.layers[field.source];
    if (!layer.editable) throw new EditError(layer.reason ?? 'That location cannot be edited.');
    this.edit(layer.file!, (text) => {
      // Also drop parents that would be left empty.
      const p = parse(text);
      let full = [...layer.base, ...path];
      while (full.length > layer.base.length + 1) {
        const parent = findNode(p, full.slice(0, -1));
        if (!isMap(parent) || parent.items.length > 1) break;
        full = full.slice(0, -1);
      }
      return deleteIn(text, full);
    });
    return layer.file!;
  }

  private attachValuesFile(r: Release, env: string): Release {
    const file = this.freePath(posix.join(this.valuesDir(r.file), `${slug(r.name)}.yaml`));
    const own = findNode(parse(this.ws.read(r.file)!), [r.doc, 'releases', r.index, 'values']);
    if (own === undefined && r.layers.some((l) => l.kind !== 'secret')) throw new EditError('This service takes its settings from a shared template. Add a values file in the Files tab.');
    const at = r.layers.filter((l) => l.kind !== 'secret').length;
    this.ws.write(file, '');
    this.edit(r.file, (t) => setIn(t, [r.doc, 'releases', r.index, 'values', at], this.refFrom(r.file, file)));
    return this.release(r.id, env).release;
  }

  setMeta(id: string, env: string, key: string, value: Json) {
    if (!['namespace', 'version', 'installed'].includes(key)) throw new EditError('That cannot be changed here.');
    const { release: r } = this.release(id, env);
    if (typeof value === 'string' && value.includes('{{')) throw new EditError('Use the Files tab for template code.');
    if (key === 'installed' ? typeof value !== 'boolean' : typeof value !== 'string') throw new EditError('Unexpected value.');
    if (key === 'namespace' && value && !DNS.test(value)) throw new EditError(NAME_RULE);
    const at = [r.doc, 'releases', r.index, key];
    this.edit(r.file, (t) => (value === '' ? deleteIn(t, at) : setIn(t, at, value)));
  }

  removeRelease(id: string, env: string) {
    const { release: r } = this.release(id, env);
    this.edit(r.file, (t) => deleteIn(t, [r.doc, 'releases', r.index]));
  }

  // ------------------------------------------------------------ helpers for adding things

  refFrom(file: string, target: string) {
    const rel = posix.relative(posix.dirname(file), target);
    return rel.startsWith('.') ? rel : './' + rel;
  }

  freePath(file: string): string {
    if (this.ws.exists(file)) throw new EditError(`${file} already exists. Choose another name.`);
    return file;
  }

  /** Follow the project's own convention where there is one. */
  valuesDir(helmfile: string): string {
    const project = this.load('default');
    const dirs = project.releases.flatMap((r) => r.layers).filter((l) => (l.kind === 'file') && !/\/(charts)\//.test('/' + l.file) && posix.basename(l.file!) !== 'values.yaml').map((l) => posix.dirname(l.file!))
      // values/web/common.yaml: "web" is one service's own folder, so look one level up.
      .map((d) => (project.releases.some((r) => r.name === posix.basename(d)) ? posix.dirname(d) : d));
    return mostCommon(dirs) ?? posix.join(posix.dirname(helmfile), 'values');
  }

  chartsDir(helmfile: string): string {
    return mostCommon(this.load('default').charts.map((c) => posix.dirname(c.path))) ?? posix.join(posix.dirname(helmfile), 'charts');
  }

  addRelease(helmfile: string, release: Json) {
    const file = this.ws.rel(helmfile);
    const project = this.load('default');
    if (!project.helmfiles.some((h) => h.path === file)) throw new EditError('Choose one of the project\'s helmfiles.');
    if (!DNS.test(release.name ?? '')) throw new EditError(NAME_RULE);
    if (release.namespace && !DNS.test(release.namespace)) throw new EditError(NAME_RULE);
    if (project.environments.some((e) => this.load(e).releases.some((r) => r.name === release.name))) throw new EditError(`There is already a service called "${release.name}".`);
    this.edit(file, (t) => {
      const docs = docValues(parse(t));
      let doc = docs.findIndex((d) => d && 'releases' in d);
      if (doc < 0) doc = Math.max(0, docs.length - 1);
      return setIn(t, [doc, 'releases', asList(docs[doc]?.releases).length], release);
    });
  }

  addRepository(helmfile: string, name: string, url: string) {
    if (!DNS.test(name)) throw new EditError(NAME_RULE);
    const oci = url.startsWith('oci://');
    if (!/^(https?|oci):\/\/[^\s{}]+$/.test(url)) throw new EditError('The repository address should start with https:// or oci://');
    this.edit(helmfile, (t) => {
      const docs = docValues(parse(t));
      const at = docs.findIndex((d) => d && 'repositories' in d);
      const doc = Math.max(0, at);
      const entry = oci ? { name, url: url.slice(6), oci: true } : { name, url };
      return setIn(t, [doc, 'repositories', asList(docs[doc]?.repositories).length], entry);
    });
  }
}

export const DNS = /^[a-z0-9]([-a-z0-9]{0,51}[a-z0-9])?$/;
export const NAME_RULE = 'Names can use lowercase letters, numbers and dashes, must start and end with a letter or number, and be at most 53 characters.';
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'service';

function mostCommon(list: string[]): string | undefined {
  const count = new Map<string, number>();
  for (const x of list) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}
