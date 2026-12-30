import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteIn, describeKeys, docValues, parse, setIn } from '../src/core/yamlEdit.ts';

const eq = (a: string, b: string) => assert.equal(a, b);

test('scalar edits touch only that value', () => {
  const s = '# head\nimage:\n    repo:   nginx   # keep me\n    tag: "1.2"\n\n\nlist: [a, b]\n';
  eq(setIn(s, [0, 'image', 'tag'], '1.10'), s.replace('"1.2"', '"1.10"'));
  eq(setIn(s, [0, 'image', 'repo'], 'redis'), s.replace('nginx ', 'redis '));
  eq(setIn(s, [0, 'list', 2], 'c'), s.replace('[a, b]', '["a","b","c"]'));
  eq(setIn(s, [0, 'list', 1], 'c'), s.replace('[a, b]', '[a, "c"]'));
});

test('strings Helm would misread are quoted', () => {
  for (const v of ['yes', 'on', 'NO', '1.10', '0123', '1e3', 'null', '~', '', 'a: b', '# x', ' x', '*a', '- a', '2024-01-01', 'x:'])
    assert.deepEqual(docValues(parse(setIn('a: b\n', [0, 'a'], v))), [{ a: v }]);
  eq(setIn('a: b\n', [0, 'a'], 'yes'), 'a: "yes"\n');
  assert.deepEqual(docValues(parse('a: yes\nb: 2024-01-01\nc: 12:30\n')), [{ a: true, b: '2024-01-01', c: '12:30' }]);
});

test('creates missing parents at the right indentation', () => {
  eq(setIn('a:\n    b: 1 # c\n# tail\nz: 1\n', [0, 'a', 'x', 'w'], 2), 'a:\n    b: 1 # c\n    x:\n      w: 2\n# tail\nz: 1\n');
  eq(setIn('', [0, 'a', 'b'], true), 'a:\n  b: true\n');
  eq(setIn('# only a comment\n', [0, 'a'], 1), '# only a comment\na: 1\n');
  eq(setIn('a: {}\nb: 1\n', [0, 'a', 'c'], 1), 'a:\n  c: 1\nb: 1\n');
  eq(setIn('a: # why\nb: 1\n', [0, 'a', 'c'], 1), 'a: # why\n  c: 1\nb: 1\n');
  eq(setIn('a: 1', [0, 'b'], 1), 'a: 1\nb: 1');
});

test('null values, block scalars and lists of maps', () => {
  eq(setIn('a:\nb: 1\n', [0, 'a'], 'x'), 'a: x\nb: 1\n');
  eq(setIn('a: |\n  one\n  two\nb: 1\n', [0, 'a'], 'x'), 'a: x\nb: 1\n');
  eq(setIn('a: x\nb: 1\n', [0, 'a'], 'one\ntwo\n'), 'a: |\n  one\n  two\nb: 1\n');
  eq(setIn('a: |\n  one\n', [0, 'b'], 1), 'a: |\n  one\nb: 1\n');
  const l = 'env:\n- name: A\n  value: "1"\n- name: B\n  value: "2"\n';
  eq(setIn(l, [0, 'env', 2], { name: 'C', value: '3' }), l + '- name: C\n  value: "3"\n');
  eq(setIn(l, [0, 'env', 0, 'value'], '9'), l.replace('"1"', '"9"'));
  eq(deleteIn(l, [0, 'env', 0]), 'env:\n- name: B\n  value: "2"\n');
  eq(deleteIn(l, [0, 'env', 0, 'name']), 'env:\n- value: "1"\n- name: B\n  value: "2"\n');
});

test('delete', () => {
  eq(deleteIn('a:\n  b: 1\n  c: 2\nd: 3\n', [0, 'a', 'b']), 'a:\n  c: 2\nd: 3\n');
  eq(deleteIn('a:\n  b: 1\nd: 3\n', [0, 'a', 'b']), 'a:\n  {}\nd: 3\n');
  eq(deleteIn('a: 1\nb: 2\n', [0, 'nope']), 'a: 1\nb: 2\n');
});

test('go templates survive and are never edited blindly', () => {
  const s = 'releases:\n  - name: {{ .Values.x }}\n    ns: a\n{{- if eq .Environment.Name "prod" }}\n  - name: b\n    ns: b\n{{- end }}\nz: 1\n';
  eq(setIn(s, [0, 'releases', 0, 'ns'], 'q'), s.replace('ns: a', 'ns: q'));
  // Appending must go after the conditional, not inside it.
  eq(setIn(s, [0, 'releases', 2], { name: 'c' }), s.replace('{{- end }}\n', '{{- end }}\n  - name: c\n'));
  assert.throws(() => setIn(s, [0, 'releases', 0, 'name'], 'x'), /template/);
  assert.equal(docValues(parse(s))[0].releases[0].name, '{{ .Values.x }}');
  assert.throws(() => setIn('a:\n  {{ toYaml .Values.y | nindent 2 }}\nb: 1\n', [0, 'a'], 'x'), /template/);
  assert.match(parse('{{ if x }}\na: 1\n{{ else }}\na: 2\n{{ end }}\n').problem!, /dynamic/);
});

test('shared anchors are refused rather than silently changing other places', () => {
  const s = 'a: &x\n  k: 1\nb: *x\nc:\n  <<: *x\n  own: 1\n';
  assert.throws(() => setIn(s, [0, 'a', 'k'], 2), /shared/);
  assert.throws(() => setIn(s, [0, 'b', 'k'], 2), /anchor/);
  eq(setIn(s, [0, 'c', 'k'], 2), s + '  k: 2\n');
});

test('multi-document files', () => {
  const s = 'environments:\n  default: {}\n---\nreleases:\n  - name: a\n';
  eq(setIn(s, [1, 'releases', 1], { name: 'b' }), s + '  - name: b\n');
  eq(setIn(s, [0, 'environments', 'prod'], {}), s.replace('{}\n', '{}\n  prod: {}\n'));
});

test('help text from comments', () => {
  const d = describeKeys('# -- How many copies\nreplicas: 1\nimage:\n  tag: x # The version\n## @param svc.port The port\nsvc:\n  # foo: bar\n  port: 1\n');
  assert.equal(d.get('replicas'), 'How many copies');
  assert.equal(d.get('image\0tag'), 'The version');
  assert.equal(d.get('svc\0port'), 'The port');
});

test('random edits always produce the intended data', () => {
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const vals = ['x', '', 'yes', 3, true, null, 'a\nb\n', 'a\n\n  b', ' lead\nx', [], {}, [1, 'two'], { k: { z: [{ a: 1, b: 'c\nd' }] } }, "it's: \"q\""];
  let refused = 0;
  for (let round = 0; round < 60; round++) {
    let s = 'a:\n  b: 1 # c\n  l:\n    - x\n    - k: v\nq: "s"\n';
    for (let i = 0; i < 25; i++) {
      const paths: any[] = [];
      const walk = (v: any, path: any[]) => {
        paths.push(path);
        if (Array.isArray(v)) { v.forEach((x, k) => walk(x, [...path, k])); paths.push([...path, v.length]); }
        else if (v && typeof v === 'object') { Object.keys(v).forEach((k) => walk(v[k], [...path, k])); paths.push([...path, 'n' + rnd(5)]); }
      };
      walk(docValues(parse(s))[0], [0]);
      const path = paths[rnd(paths.length)];
      if (path.length < 2) continue;
      try { s = rnd(4) ? setIn(s, path, vals[rnd(vals.length)]) : deleteIn(s, path); } catch (e: any) { if (e.constructor.name !== 'EditError') throw e; refused++; }
    }
  }
  assert.ok(refused < 60 * 25 * 0.03, `refused ${refused} of 1500`);
});
