# Re-record at merge base via git archive overlay, sorted sha256 diff, and positive control

- Lesson: To re-record at `<merge-base>` without touching shared `.git`, extract `git archive <merge-base>`, overlay non-recording PR files with `git archive <head> -- <paths>` (checking sha256), copy donor `node_modules` (root then `apps/api`), run `RECORD_RESPONSES=1` via `heavy1` and `quiet`, compare sorted `shasum -a 256` lists, and verify a positive control differs.
- Why: Round 1 of #6812 used `git worktree add`, which writes into the shared `.git` directory.
- Source: #6812 (6812-eeab13f-r2)
