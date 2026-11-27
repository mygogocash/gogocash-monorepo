# Reproduce a red Depot API shard locally from git archive refs/pull/<n>/merge

- Lesson: When Depot logs are unavailable, extract `git archive refs/pull/<n>/merge` into a scratch directory, clone `node_modules`, and run `CI=true npx jest --shard=<i>/3` from `apps/api` (ignoring `script-inventory.spec.ts` which requires `.git`).
- Why: Reproduced #6891's red shard 1/3 locally in 111 s without Depot logs.
- Source: #6891 (`notes/reviews/6891-eb2831d.md`)
