---
type: Policy
title: Neon Postgres (decided, not live)
description: The database will move to Neon Postgres in Singapore. Nothing has moved yet. The project's state and the rules for touching it.
tags: [audience:internal, platform, money-path]
timestamp: 2026-12-07T00:00:00Z
---

# Neon Postgres (decided, not live)

**Nothing has moved in production.** Production still runs on Railway MongoDB
`rs0`, while Stage 1 sits at `78.1%` (`44` files / `543` calls left) and `78`
SQL tables (`0001`–`0042`) are in the repo (not yet applied to Neon). See
[mongo-ops](./mongo-ops.md) and [backups](./backups.md) for the database that
is live today.

On 14 Nov 2026 the founder decided that the database moves to Neon Postgres in
Singapore, in one rehearsed switch behind a data-access layer, with the API
unchanged (`#2137`). On **7 Dec 2026**, the founder approved the fast-track
execution plan **`1A 2A 3A 4A`** in
[fast-track-plan.md](../../docs/migration/fast-track-plan.md) (running Neon PG
19 alongside Customer Web → Cloudflare Workers `#6394`, switching Postgres
adapters to direct `pg` + shared core-table repos, and fast-tracking the
remaining 44 Stage 1 files). How a module moves behind that layer:
[data-access-pattern](../practice/data-access-pattern.md).

## State of the Neon project (set up 14 Nov 2026)

- 21 Nov 2026: Fronk decided to re-create the project at PostgreSQL 19 (#6864); until then this section describes the 18.7 project.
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
5. **Schema reaches `preview` through the migration runner** (see "The
   migration runner" below). Never through a branch reset or a restore.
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

## The migration runner

Schema reaches a Postgres database through a small runner of our own, not
Prisma Migrate (decided on #6529, built in #6408 PR C). It is built and tested
on a throwaway PostgreSQL. **It has not run against Neon.** The first run on
`preview` is Part 5 step 2 of the #6529 Plan, and any run against a Neon branch
needs the founder's go. A run against `production` also needs
`POSTGRES_PRODUCTION_ENABLED=1`, as the app does.

What it does:

- It runs the files in `apps/api/src/data-access/postgres/migrations/`, named
  `NNNN_slug.sql` and numbered from 0001 with no gap or repeat, in name order.
- Each file runs in one transaction together with its row in
  `schema_migrations` (the file's name, the SHA-256 of its bytes, the time). A
  file that fails leaves neither its changes nor its row.
- A recorded file with the same hash is skipped, so a second run does nothing.
  A recorded file that has changed, or a recorded name with no file, refuses
  the whole run before any file runs. Never edit a migration that ran: add the
  next numbered file.
- It works in the `public` schema, where the app's pool looks for its tables.
- One runner at a time: an apply run holds a session advisory lock, so use the
  direct address of the database, not the pooled one. A second run waits for
  the lock, up to the statement timeout, and then refuses.

Run a dry run first. It lists each file as `applied`, `pending` or `changed`,
creates nothing (not even `schema_migrations`), and exits 1 if a file has
changed. `POSTGRES_URL` goes through the app's own checks, no `DATA_STORE` is
needed, and the output shows the target as `<host>/<database>` and never the
URL.

```
npm run pg:migrate:dry -w gogocash-api
npm run pg:migrate -w gogocash-api -- --apply --confirm-target=<host>/<database>
```

The runtime image has no npm. From `/app/apps/api`:

```
node -r ./scripts/register-swc-runtime.cjs scripts/postgres-migrate.ts
node -r ./scripts/register-swc-runtime.cjs scripts/postgres-migrate.ts \
  --apply --confirm-target=<host>/<database>
```

Exit code 1 means a refusal or a failure, and the output says which file. A
file that fails is undone and stays `pending`: fix it and run again. The pool's
statement timeout applies (15 s unless `POSTGRES_STATEMENT_TIMEOUT_MS` is set,
at most 300000), so a migration that needs longer is undone: raise it for that
run.

## Pointers

- [fast-track-plan.md](../../docs/migration/fast-track-plan.md): approved 7 Dec 2026 execution plan (`1A 2A 3A 4A`) for Phases 0–4 + Track B (`#6394`) + Track C (`#6446`).
- The Plan on #2137: the route, the stages, the gates, the costs and the later
  calls.
- Epic #6338: the Stage 0 tickets and who builds each.
- [legacy-gcp](../delivery/legacy-gcp.md): the older rule against planning a
  Postgres move, reworded for this decision.
