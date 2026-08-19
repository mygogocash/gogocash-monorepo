# AGENTS.md

## Cursor Cloud specific instructions

### What this repository is

This is the `gitbook` branch of `mygogocash/gogocash-monorepo` — a **content-only GitBook
documentation site** (Markdown + images under `.gitbook/assets/`). It is authored/synced through
GitBook's Git integration; there is **no application code, `package.json`, build system, test
suite, or linter** on this branch. Do not add build/test tooling unless explicitly asked.

- `SUMMARY.md` is the table of contents (GitBook navigation). Every page must be listed here.
- Each section folder has a `README.md` landing page; nested pages live beside it.
- `undefined.md` files are the Thai-language (`ภาษาไทย`) variants of a page — GitBook's default
  filename. They are intentional and referenced by `SUMMARY.md`; do not delete or rename them.
- Pages use YAML front matter (e.g. `icon:`, `hidden:`, `cover:`) that GitBook consumes; leave it
  intact when editing.

### There is nothing to install

The startup update script is intentionally a no-op — there are no dependencies. Node, npm, and
Python 3 are available on the VM if needed.

### Running / previewing the docs (the "application")

There is no committed preview tool, and global `npm -g` installs fail (read-only `/usr/lib`).
Preview the rendered docs with zero installs using CDN-loaded [docsify](https://docsify.js.org)
plus Python's built-in static server:

1. Create a temporary `index.html` at the repo root that loads docsify from
   `https://cdn.jsdelivr.net/npm/docsify@4/...` with `homepage: 'README.md'` and
   `loadSidebar: true`, plus the `front-matter` plugin (so YAML front matter isn't shown as body).
2. Create a temporary `_sidebar.md` from `SUMMARY.md` (drop its first `# Table of contents` line).
3. Serve the repo: `python3 -m http.server 4000 --bind 127.0.0.1`, then open
   `http://127.0.0.1:4000`. Edits to `.md` files render on browser reload.
4. `index.html` and `_sidebar.md` are preview scaffolding only — **do not commit them** (delete
   before committing). CDN egress is required for docsify to load.

### Validating changes

- Confirm every `SUMMARY.md` link resolves to a real file, e.g.:
  `grep -oE '\]\(([^)]+\.md)\)' SUMMARY.md | sed -E 's/\]\(|\)//g' | while read f; do [ -f "$f" ] || echo "MISSING $f"; done`
- Preview affected pages in the docsify server above before committing.
