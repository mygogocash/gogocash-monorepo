# Run audit:call-sites in an archive scratch tree and inspect sites via SWC runtime

- Lesson: Because `npm run audit:call-sites` rewrites tracked files under `docs/migration/` (since #6982 the per-file shards under `docs/migration/call-sites/`; the `*.rows.jsonl` files only with `--totals`), run it inside a `git archive` scratch tree of `origin/main` rather than a read-only worktree, and print per-call lines with `scanCallSites().sites` via `node -r ./scripts/register-swc-runtime.cjs`.
- Why: Review briefs ask for call-site output on read-only worktrees where running the mutating generator directly would dirty tracked migration files (#6902).
- Source: #6902 (6902-9908266.md), 23 Nov 2026
