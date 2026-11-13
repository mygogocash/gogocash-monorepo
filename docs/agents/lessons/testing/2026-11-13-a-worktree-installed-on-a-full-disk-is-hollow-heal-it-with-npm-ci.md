# A worktree installed on a full disk is hollow: heal it with npm ci, not with a bin relink

- Lesson: When `jest` or `tsc` says "command not found" in a fresh worktree, look for a missing `node_modules/.bin` or `node_modules/.package-lock.json`, then count packages that have no `package.json`. `npm rebuild --ignore-scripts` relinks the bins in a second but leaves the hollow packages; `npm ci` (about 40 s with a warm cache) restores both. Check `df` before blaming the code.
- Why: On 13 Nov 2026 the data volume was at 100% when the worktree was provisioned. 90 of 1,902 packages (class-validator, @babel/types, knip and @swc/helpers among them) had no `package.json`, so tests and typecheck would have failed for reasons that had nothing to do with the change.
- Source: #2229
