import type { Field, Project, Release } from '../core/project.ts';
import type { CheckResult } from '../core/tools.ts';

export type { CheckResult, Field, Project, Release };
export type ProjectView = Project & { root: string; tools: { helm: boolean; helmfile: boolean }; changes: number };
export type ReleaseView = { release: Release; fields: Field[]; hasDefaults: boolean; files: string[] };
export type ChangeView = { path: string; isNew: boolean; patch: string };

async function request(url: string, init?: RequestInit) {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new Error('Lost contact with Helmfile Studio. Is it still running in the terminal?');
  }
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? 'Request failed');
  return body;
}

export const get = <T>(url: string, query: Record<string, string> = {}): Promise<T> => request(`/api/${url}?${new URLSearchParams(query)}`);
export const post = <T = any>(url: string, body: unknown = {}): Promise<T> =>
  request(`/api/${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
