---
type: Policy
title: Neon Postgres (decided, not live)
description: The database will move to Neon Postgres in Singapore. Nothing has moved yet. The project's state and the rules for touching it.
tags: [audience:internal, platform, money-path]
timestamp: 2026-11-14T00:00:00Z
---

# Neon Postgres (decided, not live)

**Nothing has moved.** Production still runs on Railway MongoDB `rs0`, and
`main` holds no Postgres code. See [mongo-ops](./mongo-ops.md) and
[backups](./backups.md) for the database that is live today.

On 14 Nov 2026 the founder decided that the database moves to Neon Postgres in
Singapore, in one rehearsed switch behind a data-access layer, with the API
unchanged. The plan of record is the Plan on #2137. Stage 0 (measure and
decide) is epic #6338. How a module moves behind that layer, and the files to
copy: [data-access-pattern](../practice/data-access-pattern.md).

## State of the Neon project (set up 14 Nov 2026)

- Project `gogocash`, in AWS Singapore.
- PostgreSQL 18.7.
- Two branches, `production` and `preview`. Both are protected.
- `preview` is the default branch, so anything that names no branch lands on it.
- Each branch has its own password.
- Autoscaling is set from 0.25 to 1 CU.
- Both branches are empty.

## Rules

1. **No Neon API key and no `neon` CLI session** for the `gogocash` project, for
   any agent, CI job or preview service. A key cannot be scoped below the
   project, so it could branch `production`. Do not run `neon login`,
   `neon init` or `neon deploy` for this project.
2. **The `preview` connection string only**, and none before the #3663
   credential reset is posted as done.
3. **No `production` connection string leaves Neon before the switch.** Its
   passwords are reset at the switch.
4. **No child branch of `production`** once it holds members, except by the
   founder for a restore.
5. **Schema reaches `preview` through the migration runner.** Never through a
   branch reset or a restore.
6. **Synthetic data only** until the privacy notice is published and the data
   processing agreement is signed.
7. **Better Auth stays off** on both branches, and nobody runs the console's
   "Copy prompt" set-ups for this project. Sign-in keeps its present design
   through the move (the founder's answer of 14 Nov 2026, call D12 in the Plan).
8. **One exception:** a throwaway Neon project, with a key scoped to that
   project only, for the restart test and the timed copy. It holds synthetic
   data and is deleted after.

Every production step keeps its own go from the founder. Approving the plan did
not approve any of them.

## Pointers

- The Plan on #2137: the route, the stages, the gates, the costs and the later
  calls.
- Epic #6338: the Stage 0 tickets and who builds each.
- [legacy-gcp](../delivery/legacy-gcp.md): the older rule against planning a
  Postgres move, reworded for this decision.
