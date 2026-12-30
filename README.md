# Helmfile Studio

A local web interface for changing a helmfile project without writing YAML: edit service settings, add services and
Kubernetes resources, review the exact file changes, then save. It only edits files. It never contacts or deploys to a cluster.

## Run it

Needs Node 22.18 or newer.

```sh
npm install
npm run example                                  # try it (saving changes examples/shop)

npm run build                                    # once, and after changing src/web
npm start -- path/to/helmfile.yaml --open        # your own project
```

| Option | Meaning |
| --- | --- |
| `--root <folder>` | Folder the tool may read and change. Default: the enclosing git repository, or the helmfile's folder |
| `--port <n>` | Default 4680. Only reachable from this computer |
| `--open` | Open the browser |

If `helm` and `helmfile` are on the PATH, "Check for mistakes" renders the whole project, drafts included, in a temporary
copy. This runs any hooks and `exec` calls that rendering your helmfile normally triggers, and may download charts.

## How it works

- **Settings form.** Chart defaults and every values layer are combined. Each setting shows which file it comes from and
  which other services share that file. Help text comes from comments in the chart's `values.yaml` (plain, helm-docs and Bitnami styles).
- **Edits go where they take effect.** By default a setting is changed in the file that currently sets it. A save
  location that a later file would override is refused.
- **Small diffs.** Edits replace only the affected text, so comments and formatting stay. Each edit is re-parsed and refused
  if anything other than the intended value changed.
- **Templates are left alone.** Values containing `{{ }}` are read-only in the form and editable in the Files tab.
- **Drafts** live in the server's memory. Stopping the server loses unsaved changes.

## Limits

- Template logic is not executed. Simple lookups (`.Environment.Name`, `.Release.Name`, `.Values.x`) and
  `if eq/ne .Environment.Name "..."` are understood. Services generated with `range` appear once, mostly read-only.
- Files listed under `secrets:` are never opened. Creating plain `Secret` resources is refused.
- Remote helmfiles and remote values are not followed. Private chart repositories may need `helm repo` credentials.
- One user at a time. There is no login, so do not expose the port.

## Code

| Path | Contents |
| --- | --- |
| `src/core/yamlEdit.ts` | Parsing and text-level YAML edits |
| `src/core/project.ts` | Helmfile model, layered settings |
| `src/core/scaffold.ts` | New services and resources |
| `src/core/tools.ts` | helm and helmfile checks |
| `src/server/index.ts` | HTTP API and command line |
| `src/web/` | React interface |

`npm test` runs the tests (rendering checks are skipped when helm is missing). `npm run typecheck` checks types.
