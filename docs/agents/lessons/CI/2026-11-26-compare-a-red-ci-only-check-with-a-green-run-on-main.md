# Compare a red CI-only check with a green run on main

- Lesson: Before reading a red check on a CI-only pull request as caused by that pull request, compare its inputs with a green run on main. The same apps tree, packages tree and workflow on both sides means the red is not this diff.
- Why: #7034's red mongo-specs shard had the same `apps/`, `packages/` and workflow as main's green run 15 minutes earlier.
- Source: #7034 (`notes/reviews/7034-108f2e1.md`)
