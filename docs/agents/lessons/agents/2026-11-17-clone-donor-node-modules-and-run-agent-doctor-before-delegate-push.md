# Clone donor node_modules and run agent-doctor before pushing from a delegate worktree

- Lesson: Before pushing from any delegate worktree—even a docs-only worktree—clone both root and `apps/api` `node_modules` from the donor cache and run `node scripts/agent-doctor.mjs`.
- Why: On 17 Nov 2026, a Gemini docs worktree for `#6705` had no `node_modules` because its lesson check is a plain Node script, so `push-by-sha`'s pre-push `agent-doctor` refused the push with `knip`, `turbo`, and `expo` missing.
- Source: #6705, coordinator notes, 17 Nov 2026
