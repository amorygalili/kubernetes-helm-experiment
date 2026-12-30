/**
 * Surgical YAML editing.
 *
 * Edits are text splices located through the parser's source ranges, so comments, quoting,
 * blank lines and key order elsewhere in the file are untouched and diffs stay small.
 * Every edit is re-parsed and compared with the intended result; if they differ we refuse.
 *
 * Go template expressions are replaced, before parsing, by same-length filler. Offsets in the
 * masked text are therefore valid in the original text.
 */
import { isDeepStrictEqual } from 'node:util';
import { isAlias, isMap, isScalar, isSeq, parseAllDocuments } from 'yaml';
import type { Document, Pair, YAMLMap } from 'yaml';

export type Path = (string | number)[];
export class EditError extends Error {}

const MASK = '\uE000';
type AnyNode = any;

export interface Parsed {
  source: string;
  masked: string;
  docs: Document.Parsed[];
  /** Set when the file can be displayed but is not safe to edit through forms. */
  problem?: string;
}

export function maskTemplates(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const open = source.indexOf('{{', i);
    if (open < 0) break;
    let j = open + 2;
    let end = -1;
    while (j < source.length) {
      if (source[j] === '`') {
        const close = source.indexOf('`', j + 1);
        if (close < 0) break;
        j = close + 1;
      } else if (source.startsWith('}}', j)) {
        end = j + 2;
        break;
      } else j++;
    }
    if (end < 0) break;
    out += source.slice(i, open) + source.slice(open, end).replace(/[^\n]/g, MASK);
    i = end;
  }
  out += source.slice(i);
  // A line made only of template directives is not YAML content: turn it into a comment.
  return out.replace(/^([ \t]*)\uE000([\uE000 \t]*)$/gm, (_m, ws, rest) => ws + '#' + rest);
}

const cache = new Map<string, Parsed>();

export function parse(source: string): Parsed {
  const hit = cache.get(source);
  if (hit) return hit;
  const masked = maskTemplates(source);
  // Helm reads YAML 1.1 (yes/on are booleans) but without 1.1's timestamps and 12:30-style numbers.
  const options = {
    version: '1.1' as const,
    keepSourceTokens: true,
    logLevel: 'silent' as const,
    customTags: (tags: any[]) => tags.filter((t) => !String(t?.tag).endsWith(':timestamp') && t?.format !== 'TIME'),
  };
  let docs = parseAllDocuments(masked, { ...options, uniqueKeys: true }) as Document.Parsed[];
  let problem: string | undefined;
  const firstError = () => docs.flatMap((d) => d.errors)[0];
  if (firstError()) {
    const strict = firstError()!.message;
    docs = parseAllDocuments(masked, { ...options, uniqueKeys: false }) as Document.Parsed[];
    problem = firstError()
      ? `This file is not valid YAML: ${firstError()!.message.split('\n')[0]}`
      : `This file is too dynamic for form editing (${strict.split('\n')[0]})`;
  }
  const result = { source, masked, docs, problem };
  if (cache.size > 500) cache.clear();
  cache.set(source, result);
  return result;
}

export const keyText = (key: AnyNode): string =>
  isScalar(key) ? (typeof key.value === 'symbol' ? '<<' : String((key as any).source ?? key.value)) : String(key);

const isMergeKey = (key: AnyNode) => keyText(key) === '<<';

function resolve(node: AnyNode, doc: Document): AnyNode {
  return isAlias(node) ? node.resolve(doc) : node;
}

export function decodeKey(p: Parsed, key: AnyNode): string {
  const text = keyText(key);
  return text.includes(MASK) ? p.source.slice(key.range[0], key.range[1]) : text;
}

export function isTemplated(p: Parsed, node: AnyNode): boolean {
  if (!node?.range) return false;
  const [start, end] = node.range;
  if (isScalar(node) && start === end) {
    // "key:" followed by a line such as {{ toYaml .Values.x | nindent 4 }}
    return /^[^\n]*\n\s*#\uE000/.test(p.masked.slice(start));
  }
  return p.masked.slice(start, end).includes(MASK);
}

/** Convert to plain JS, expanding aliases and merges and showing template expressions verbatim. */
export function toValue(p: Parsed, node: AnyNode, doc: Document, depth = 0): any {
  if (depth > 60) throw new EditError('This YAML is nested too deeply.');
  node = resolve(node, doc);
  if (node == null) return null;
  if (isMap(node)) {
    const own: Record<string, any> = {};
    const merged: Record<string, any> = {};
    for (const pair of node.items as Pair<any, any>[]) {
      if (isMergeKey(pair.key)) {
        const v = toValue(p, pair.value, doc, depth + 1);
        for (const m of Array.isArray(v) ? v : [v]) for (const k in m) if (!(k in merged)) merged[k] = m[k];
      } else define(own, decodeKey(p, pair.key), toValue(p, pair.value, doc, depth + 1));
    }
    return { ...merged, ...own };
  }
  if (isSeq(node)) return node.items.map((i) => toValue(p, i, doc, depth + 1));
  if (typeof node.value === 'string' && node.value.includes(MASK)) {
    return p.source.slice(node.range[0], node.range[1]).replace(/^(["'])([\s\S]*)\1$/, '$2');
  }
  return typeof node.value === 'bigint' ? Number(node.value) : (node.value ?? null);
}

function define(target: any, key: string, value: any) {
  Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
}

export const docValues = (p: Parsed): any[] => p.docs.map((d) => toValue(p, d.contents, d));

/** Find a node written directly at this path (not through an alias or merge). path[0] is the document. */
export function findNode(p: Parsed, path: Path): AnyNode | undefined {
  let node: AnyNode = p.docs[path[0] as number]?.contents;
  for (const key of path.slice(1)) {
    if (isMap(node)) node = findPair(p, node, key)?.value;
    else if (isSeq(node)) node = node.items[key as number];
    else return undefined;
    if (node === undefined) return undefined;
  }
  return node;
}

function findPair(p: Parsed, map: YAMLMap, key: string | number): Pair<any, any> | undefined {
  return (map.items as Pair<any, any>[]).find((i) => decodeKey(p, i.key) === String(key));
}

// ---------------------------------------------------------------- rendering

const AMBIGUOUS = /^(y|n|yes|no|on|off|true|false|null|nan|inf)$/i;

export function renderScalar(value: any, indent: number, quote?: '"' | "'"): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'string') return String(value);
  const clean = !/[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\ufeff]/.test(value);
  if (value.includes('\n')) {
    const body = value.replace(/\n$/, '');
    if (clean && body && !/^\s/.test(body) && !/\n$/.test(body) && !/[ \t](\n|$)/.test(body)) {
      const pad = ' '.repeat(indent);
      return (value.endsWith('\n') ? '|' : '|-') + '\n' + body.split('\n').map((l) => (l ? pad + l : l)).join('\n');
    }
    return JSON.stringify(value);
  }
  if (quote === "'" && clean) return `'${value.replaceAll("'", "''")}'`;
  if (quote === '"') return JSON.stringify(value);
  const plain = /^(\.{1,2}\/)?[A-Za-z_/][\w ./@:+-]*$/.test(value) && !/:( |$)| $/.test(value) && !AMBIGUOUS.test(value);
  return plain ? value : JSON.stringify(value);
}

const isEmptyCollection = (v: any) => typeof v === 'object' && v !== null && Object.keys(v).length === 0;
const isCollection = (v: any) => typeof v === 'object' && v !== null;

/** First line carries no indentation; following lines are indented to `indent`. */
export function renderBlock(value: any, indent = 0): string {
  const nl = '\n' + ' '.repeat(indent);
  if (!isCollection(value)) return renderScalar(value, indent);
  if (isEmptyCollection(value)) return Array.isArray(value) ? '[]' : '{}';
  if (Array.isArray(value)) return value.map((v) => '- ' + renderBlock(v, indent + 2)).join(nl);
  return Object.entries(value).map(([k, v]) => renderScalar(k, 0) + ':' + renderAfterColon(v, indent)).join(nl);
}

function renderAfterColon(value: any, indent: number): string {
  if (!isCollection(value) || isEmptyCollection(value)) return ' ' + renderBlock(value, indent + 2);
  return '\n' + ' '.repeat(indent + 2) + renderBlock(value, indent + 2);
}

// ---------------------------------------------------------------- edits

const column = (text: string, pos: number) => pos - (text.lastIndexOf('\n', pos - 1) + 1);
const lineEnd = (text: string, pos: number) => {
  const e = text.indexOf('\n', pos);
  return e < 0 ? text.length : e;
};

/** How many {{ if/range/with }} blocks are open at this offset. */
function templateDepth(source: string, pos: number): number {
  let depth = 0;
  for (const m of source.slice(0, pos).matchAll(/\{\{-?\s*(if|range|with|define|block|end)\b/g)) depth += m[1] === 'end' ? -1 : 1;
  return depth;
}

/** The template conditions wrapped around an offset, outermost first. */
export function enclosingConditions(source: string, pos: number): string[] {
  const stack: string[] = [];
  for (const m of source.slice(0, pos).matchAll(/\{\{-?\s*(if|range|with|define|block|else|end)\b\s*([\s\S]*?)\s*-?\}\}/g)) {
    if (m[1] === 'end') stack.pop();
    else if (m[1] === 'else') stack[stack.length - 1] = `otherwise (after: ${stack.at(-1)})`;
    else stack.push(`${m[1]} ${m[2]}`);
  }
  return stack;
}

function pairEnd(pair: Pair<any, any>): number {
  const colon = colonEnd(pair);
  const v = pair.value;
  if (!v?.range || v.range[0] === v.range[1]) return colon;
  return Math.max(isCollectionNode(v) ? contentEnd(v) : v.range[1], colon);
}

const isCollectionNode = (n: AnyNode): boolean => isMap(n) || isSeq(n);
const isFlow = (n: AnyNode) => isCollectionNode(n) && !!(n as any).flow;

/** End of the last real content, excluding trailing comments the parser attributes to a block. */
function contentEnd(node: AnyNode): number {
  if (!isCollectionNode(node) || isFlow(node) || !node.items.length) return (node as any).range[1];
  const last: AnyNode = node.items.at(-1);
  return isMap(node) ? pairEnd(last as any) : last?.range ? contentEnd(last) : node.range[1];
}

function colonEnd(pair: Pair<any, any>): number {
  const sep = (pair as any).srcToken?.sep ?? [];
  const colon = sep.find((t: any) => t.type === 'map-value-ind');
  return colon ? colon.offset + 1 : pair.key.range[1];
}

function guardSpan(p: Parsed, from: number, to: number) {
  if (/\{\{/.test(p.source.slice(from, to))) {
    throw new EditError('This part of the file contains template code. Edit it in the Files tab instead.');
  }
}

const splice = (s: string, from: number, to: number, text: string) => s.slice(0, from) + text + s.slice(to);

function expectSet(root: any[], path: Path, value: any): any[] {
  const holder = { root: JSON.parse(JSON.stringify(root)) };
  let cur: any = holder;
  let at: string | number = 'root';
  for (const key of path) {
    if (cur[at] === null || cur[at] === undefined) define(cur, String(at), typeof key === 'number' ? [] : {});
    cur = cur[at];
    at = key;
    if (!isCollection(cur)) throw new EditError(`Cannot set "${path.slice(1).join('.')}": a parent of it is a single value.`);
  }
  define(cur, String(at), value);
  return holder.root;
}

function verify(result: string, expected: any[]): string {
  const p = parse(result);
  if (p.problem || !isDeepStrictEqual(JSON.parse(JSON.stringify(docValues(p))), JSON.parse(JSON.stringify(expected)))) {
    throw new EditError('This value cannot be changed safely from the form (it may be shared with other places in the file). Edit it in the Files tab instead.');
  }
  return result;
}

function requireEditable(source: string): Parsed {
  const p = parse(source);
  if (p.problem) throw new EditError(p.problem);
  return p;
}

export function setIn(source: string, path: Path, value: any): string {
  const p = requireEditable(source);
  const expected = expectSet(p.docs.length ? docValues(p) : [null], path, value);
  return verify(applySet(p, path, value), expected);
}

function applySet(p: Parsed, path: Path, value: any): string {
  const { source, masked } = p;

  // Walk to the deepest node that exists; whatever remains of the path gets created.
  let depth = 1;
  let node: AnyNode = p.docs[path[0] as number]?.contents;
  while (depth < path.length && isCollectionNode(node)) {
    const key = path[depth];
    const next: AnyNode = isMap(node) ? findPair(p, node, key) : node.items[key as number];
    if (next === undefined) break;
    node = isMap(node) ? (next as any).value : next;
    depth++;
  }
  const rest = path.slice(depth);
  const wrap = (keys: Path) => keys.reduceRight<any>((v, k) => (typeof k === 'number' ? [v] : { [k]: v }), value);

  if (rest.length && isCollectionNode(node) && !isFlow(node) && node.items.length) {
    // Append to an existing block collection.
    const first = isMap(node) ? (node.items[0] as any).key.range[0] : dashOffset(p, node.items[0]);
    const indent = column(masked, first);
    const entry = isMap(node) ? { [rest[0]]: wrap(rest.slice(1)) } : [wrap(rest.slice(1))];
    let pos = contentEnd(node);
    if (masked[pos - 1] === '\n') pos--;
    pos = lineEnd(source, pos);
    // Do not land inside an {{ if }} that only wraps the last entry.
    const anchor = depth > 1 ? ownerOffset(p, path.slice(0, depth)) : p.docs[path[0] as number].range[0];
    const wanted = templateDepth(source, anchor);
    while (templateDepth(source, pos) !== wanted) {
      if (pos >= source.length) throw new EditError('Could not find a safe place to add this. Use the Files tab.');
      pos = lineEnd(source, pos + 1);
    }
    return splice(source, pos, pos, '\n' + ' '.repeat(indent) + renderBlock(entry, indent));
  }

  const replacement = rest.length ? (isFlow(node) && node.items.length ? withFlowEntry(p, node, path[0] as number, rest[0], wrap(rest.slice(1))) : wrap(rest)) : value;
  if (isAlias(node) && rest.length) throw new EditError('This setting is shared through a YAML anchor. Edit it in the Files tab.');

  if (depth === 1) {
    // Whole document.
    if (p.docs.length > 1) throw new EditError('This file holds several documents. Use the Files tab.');
    const text = renderBlock(replacement) + '\n';
    if (!node?.range || node.range[0] === node.range[1]) return source.trim() ? source.replace(/\n*$/, '\n') + text : text;
    guardSpan(p, node.range[0], contentEnd(node));
    return splice(source, node.range[0], contentEnd(node), text.trimEnd());
  }

  const owner = path.slice(0, depth);
  if (node && isTemplated(p, node)) throw new EditError('This value is calculated by a template. Edit it in the Files tab.');
  const parent = findNode(p, owner.slice(0, -1));
  const inFlow = isFlow(parent) || insideFlow(p, owner);
  const [start, end] = node?.range ? [node.range[0], isCollectionNode(node) ? contentEnd(node) : node.range[1]] : [0, 0];

  if (inFlow) return splice(source, start, end, JSON.stringify(replacement));

  const oneLine = isScalar(node) && start !== end && !source.slice(start, end).includes('\n');
  if (isFlow(node) && isCollection(replacement) && rest.length && node.items.length) return splice(source, start, end, JSON.stringify(replacement));
  if (oneLine && !isCollection(replacement)) {
    const quote = ({ QUOTE_DOUBLE: '"', QUOTE_SINGLE: "'" } as any)[(node as any).type];
    const base = isMap(parent) ? column(masked, findPair(p, parent, owner.at(-1)!)!.key.range[0]) : column(masked, start) - 2;
    return splice(source, start, end, renderScalar(replacement, base + 2, quote));
  }

  if (isMap(parent)) {
    const pair = findPair(p, parent, owner.at(-1)!)!;
    const from = colonEnd(pair);
    const to = start === end ? from : Math.max(from, end); // an absent value may be placed after a comment
    guardSpan(p, from, to);
    const indent = column(masked, pair.key.range[0]);
    const tail = to > from && source[to - 1] === '\n' ? '\n' : '';
    if (from === to && isCollection(replacement) && !isEmptyCollection(replacement)) {
      const eol = lineEnd(source, from); // keep a trailing comment on the key's line
      return splice(source, eol, eol, renderAfterColon(replacement, indent));
    }
    return splice(source, from, to, renderAfterColon(replacement, indent) + tail);
  }
  guardSpan(p, start, end);
  const indent = column(masked, dashOffset(p, node)) + 2;
  return splice(source, start, end, renderBlock(replacement, indent) + (source[end - 1] === '\n' ? '\n' : ''));
}

function insideFlow(p: Parsed, path: Path): boolean {
  for (let i = 1; i < path.length; i++) if (isFlow(findNode(p, path.slice(0, i)))) return true;
  return false;
}

function withFlowEntry(p: Parsed, node: AnyNode, doc: number, key: string | number, value: any) {
  if (isTemplated(p, node)) throw new EditError('This value is calculated by a template. Edit it in the Files tab.');
  const current = toValue(p, node, p.docs[doc]);
  if (Array.isArray(current)) return [...current, value];
  return { ...current, [key]: value };
}

function ownerOffset(p: Parsed, path: Path): number {
  const parent = findNode(p, path.slice(0, -1));
  if (isMap(parent)) return findPair(p, parent, path.at(-1)!)!.key.range[0];
  return dashOffset(p, parent.items[path.at(-1) as number]);
}

function dashOffset(p: Parsed, item: AnyNode): number {
  let i = (item?.range?.[0] ?? 0) - 1;
  while (i >= 0 && /\s/.test(p.masked[i])) i--;
  if (p.masked[i] !== '-') throw new EditError('This list uses an unusual layout. Edit it in the Files tab.');
  return i;
}

export function deleteIn(source: string, path: Path): string {
  const p = requireEditable(source);
  if (findNode(p, path) === undefined) return source;
  const expected = JSON.parse(JSON.stringify(docValues(p)));
  const holder = path.slice(0, -1).reduce((v: any, k) => v[k], expected);
  if (Array.isArray(holder)) holder.splice(path.at(-1) as number, 1);
  else delete holder[path.at(-1)!];
  return verify(applyDelete(p, path, holder), expected);
}

function applyDelete(p: Parsed, path: Path, remaining: any): string {
  const { source } = p;
  const parentPath = path.slice(0, -1);
  const parent = findNode(p, parentPath);
  if (parent.items.length === 1 || isFlow(parent)) {
    if (isTemplated(p, parent)) guardSpan(p, parent.range[0], contentEnd(parent));
    const from = parent.range[0];
    const to = contentEnd(parent);
    guardSpan(p, from, to);
    return splice(source, from, to, JSON.stringify(remaining) + (source[to - 1] === '\n' ? '\n' : ''));
  }
  let start: number;
  let end: number;
  let nextStart: number | undefined;
  if (isMap(parent)) {
    const i = parent.items.indexOf(findPair(p, parent, path.at(-1)!)!);
    start = (parent.items[i] as any).key.range[0];
    end = pairEnd(parent.items[i] as any);
    nextStart = (parent.items[i + 1] as any)?.key.range[0];
  } else {
    const item = parent.items[path.at(-1) as number];
    start = dashOffset(p, item);
    end = contentEnd(item);
  }
  if (source[end - 1] === '\n') end--;
  const control = /\{\{-?\s*(if|else|range|with|define|block|end)\b/;
  if (control.test(source.slice(start, end))) guardSpan(p, start, end);
  const lineStart = start - column(source, start);
  if (source.slice(lineStart, start).trim()) {
    // First key of a "- key: value" item: pull the next key up onto the dash line.
    if (nextStart === undefined) throw new EditError('Edit this in the Files tab.');
    if (control.test(source.slice(start, nextStart))) guardSpan(p, start, nextStart);
    return splice(source, start, nextStart, '');
  }
  const stop = Math.min(source.length, lineEnd(source, end) + 1);
  const result = splice(source, lineStart, stop, '');
  return source.slice(stop).trim() ? result : result.replace(/\n{2,}$/, '\n');
}

// ---------------------------------------------------------------- comments as help text

/** Help text for keys, taken from the comments chart authors write in values.yaml. */
export function describeKeys(source: string): Map<string, string> {
  const p = parse(source);
  const out = new Map<string, string>();
  const lines = source.split('\n');
  const clean = (l: string) => l.replace(/^\s*#+\s?/, '').replace(/^--\s*/, '').trim();
  const lineOf = (pos: number) => source.slice(0, pos).split('\n').length - 1;

  const visit = (node: AnyNode, path: string[]) => {
    if (!isMap(node)) return;
    for (const pair of node.items as Pair<any, any>[]) {
      if (!pair.key?.range) continue;
      const here = [...path, decodeKey(p, pair.key)];
      const at = lineOf(pair.key.range[0]);
      const above: string[] = [];
      for (let i = at - 1; i >= 0 && /^\s*#/.test(lines[i]); i--) above.unshift(clean(lines[i]));
      const useful = above.filter((l) => l && !/^@|^[-=#*]+$|^- |^[\w.\-/]+:(\s|$)|^[{}[\]]/.test(l));
      const inline = isScalar(pair.value) && pair.value.range ? /^\s+#\s?(.*)/.exec(source.slice(pair.value.range[1], lineEnd(source, pair.value.range[1]))) : null;
      const text = (useful.join(' ') || inline?.[1] || '').trim();
      if (text) out.set(here.join('\0'), text);
      visit(pair.value, here);
    }
  };
  visit(p.docs[0]?.contents, []);
  // Bitnami style: "## @param image.tag Description"
  for (const m of source.matchAll(/^\s*##?\s*@param\s+(\S+)\s+(?:\[[^\]]*\]\s*)?(.+)$/gm)) out.set(m[1].split('.').join('\0'), m[2].trim());
  return out;
}
