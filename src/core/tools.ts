/** Optional integration with the real helm and helmfile programs. Never contacts the cluster. */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HelmProject, Release } from './project.ts';
import { EditError, findNode, parse, renderBlock, toValue } from './yamlEdit.ts';

export interface CheckResult { name: string; ok: boolean; detail: string }

function run(cmd: string, args: string[], cwd: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: err ? (stderr || err.message).trim() : stdout }));
  });
}

let found: { at: number; tools: Promise<{ helm: boolean; helmfile: boolean }> } | undefined;

/** Looked up again every minute, so installing helm does not need a restart. */
export function availableTools() {
  if (!found || Date.now() - found.at > 60_000) found = { at: Date.now(), tools: findTools() };
  return found.tools;
}

async function findTools() {
  const [helm, helmfile] = await Promise.all([run('helm', ['version', '--short'], os.tmpdir()), run('helmfile', ['--version'], os.tmpdir())]);
  return { helm: helm.ok, helmfile: helm.ok && helmfile.ok };
}

/** Render everything with drafts applied, in a temporary copy of the project. */
export async function check(hp: HelmProject, env: string): Promise<CheckResult[]> {
  const project = hp.load(env);
  const results: CheckResult[] = project.problems.map((p) => ({ name: 'Project', ok: false, detail: p }));
  const tools = await availableTools();
  if (!tools.helm) {
    if (!results.length) results.push({ name: 'Files and references', ok: true, detail: 'Every linked file was found. Install helm (and helmfile) for a full check.' });
    return results;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helmfile-studio-'));
  const tidy = (s: string) => s.replaceAll(dir + path.sep, '').replaceAll(dir.replaceAll('\\', '/') + '/', '').slice(-3000);
  try {
    hp.ws.exportTo(dir);
    if (tools.helmfile) {
      const r = await run('helmfile', ['-f', hp.main, '-e', env, 'template'], dir);
      results.push({ name: `helmfile template (${env})`, ok: r.ok, detail: r.ok ? 'Everything renders correctly.' : tidy(r.out) });
      return results;
    }
    results.push(...await Promise.all(project.releases.filter((r) => r.chartPath && r.installed !== false).map(async (r) => {
      const args = ['template', r.name, r.chartPath!];
      if (r.name.startsWith('-') || r.name.includes('{{')) return { name: r.name, ok: true, detail: 'Skipped: the name comes from a template.' };
      if (r.namespace) args.push(`--namespace=${r.namespace}`);
      let skipped = r.setPaths.length > 0;
      for (const l of r.layers) {
        if (l.kind === 'file' && !l.file!.endsWith('.gotmpl')) args.push('-f', path.join(dir, l.file!));
        else if (l.kind === 'inline' && l.editable) {
          const p = parse(hp.ws.read(l.file!)!);
          const tmp = path.join(dir, `.inline-${r.index}-${l.id}-${Math.random().toString(36).slice(2)}.yaml`);
          fs.writeFileSync(tmp, renderBlock(toValue(p, findNode(p, l.base), p.docs[l.base[0] as number])));
          args.push('-f', tmp);
        } else skipped = true;
      }
      const out = await run('helm', args, dir);
      return { name: r.name, ok: out.ok, detail: out.ok ? (skipped ? 'Renders, but some templated or secret settings were left out of this check.' : 'Renders correctly.') : tidy(out.out) };
    })));
    return results;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Download a remote chart's default settings so they can be shown in the form. */
export async function fetchDefaults(hp: HelmProject, r: Release, repos: { name: string; url: string; oci: boolean }[]) {
  const args = ['show', 'values'];
  const slash = r.chart.indexOf('/');
  const repo = repos.find((x) => x.name === r.chart.slice(0, slash));
  if (r.chart.startsWith('oci://')) args.push(r.chart);
  else if (!repo || repo.url.includes('{{')) throw new EditError(`The repository for "${r.chart}" is not listed in the helmfile.`);
  else if (repo.oci) args.push(`oci://${repo.url}/${r.chart.slice(slash + 1)}`);
  else args.push(r.chart.slice(slash + 1), `--repo=${repo.url}`);
  if (args[2].startsWith('-')) throw new EditError('Unexpected chart name.');
  if (r.version) args.push(`--version=${r.version}`);
  const out = await run('helm', args, os.tmpdir());
  if (!out.ok) throw new EditError(`Could not download the chart's settings. ${out.out.slice(-500)}`);
  hp.remoteDefaults.set(`${r.chart}@${r.version ?? ''}`, out.out);
}
