# A killed agent can leave a mutant in the tree

- Lesson: A killed agent left the failing mutant applied in `apps/api/src/fx/bot-fx-rates.ts`, rounding a USD cross half up where the rule is to cut, never round, so a blind `git add` would have committed it.
- Why: When a relaunch finds a dirty tree, read the diff before keeping anything, and in money code search for `Math.round`, `toFixed`, and half-up. A later run ended with no `RESTORED OK` and one guard line blanked, and a terminate signal can skip a Python `finally`, so compare the runner backup with the live file.
- Source: #4550
