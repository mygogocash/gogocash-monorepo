---
type: Policy
title: Neon Postgres (live)
description: Production and preview run on Neon PostgreSQL 19 in AWS Singapore. Rules for credentials, migrations, and the Railway Mongo rollback copy.
tags: [audience:internal, platform, money-path]
timestamp: 2026-12-12T00:00:00Z
---

# Neon Postgres (live)

**Production and preview are live on Neon PostgreSQL 19** (AWS Singapore,
project `gogocash`; `production` is the default branch and `preview` is a
child of `production`). Cutover completed in Dec 2026: the API and the worker
run as Cloudflare Containers (`gogocash-api` and `gogocash-worker`) with
`DATA_STORE=postgres` and `POSTGRES_PRODUCTION_ENABLED=1`. The four retired
Railway services (`gogocash-api`, `gogocash-worker`, `gogocash-api-preview`,
`mongo-preview`) were deleted on 10 Dec 2026. Only `MongoDB` and `mongo-backup`
remain on Railway, as a read-only archive copy that is eligible for deletion
after about 17 Dec 2026. See
[production-cutover-status](../delivery/production-cutover-status.md),
[environments](../delivery/environments.md), and [backups](./backups.md).

On 14 Nov 2026 the founder decided to move the database to Neon Postgres in
Singapore behind a data-access layer (`#2137`). On **7 Dec 2026**, the founder
approved the fast-track execution plan **`1A 2A 3A 4A`** in
[fast-track-plan.md](../../docs/migration/fast-track-plan.md). How modules stay
behind the data-access layer:
[data-access-pattern](../practice/data-access-pattern.md).

## State of the Neon project (live Dec 2026)

- Project `gogocash`, in AWS Singapore.
- **PostgreSQL 19**, created on 8 Dec 2026 at 00:54 UTC (re-created per
  `#6864`).
- As of 12 Dec 2026, the `production` branch is protected and the project keeps
  7 days of restore history, both on the founder's choice. The `preview` branch
  is not protected.
- Each branch uses dedicated role credentials. The roles are `gogocash_migrator`
  (runs the migrations and owns the objects), `gogocash_api_a` and
  `gogocash_api_b` (the API's rotation pair; `gogocash_api` is a single-slot
  alias), `gogocash_worker` (the worker) and `gogocash_readonly` (audit and
  analytics). The four app logins inherit `gogocash_api_rw`, a NOLOGIN
  group that holds the DML grants and no DDL. See
  [postgres-access-and-rotation](../../docs/runbooks/postgres-access-and-rotation.md).
- Automated offsite backups run via `.depot/workflows/postgres-backup.yml`
  (`BACKUP_LABEL: depot-neon`, AES-256-GCM encrypted to private Cloudflare R2)
  and are verified weekly by `.depot/workflows/postgres-restore-drill.yml`.

## Rules

1. **No Neon API key and no `neon` CLI session** for the `gogocash` project, for
   any agent, CI job or preview service. A key cannot be scoped below the
   project, so it could branch `production`. Do not run `neon login`,
   `neon init` or `neon deploy` for this project.
2. **Branch-scoped direct connection strings only** — preview migration URLs stay
   scoped to `preview`; production migration/backup URLs stay scoped to
   `production` / `main` in Depot CI secrets and never touch PR branches.
3. **Never auto-apply production DDL on push.** `.depot/workflows/postgres-migrate.yml`
   runs a dry-run drift gate on `production` pushes and requires explicit
   `main`-only manual `apply` with exact `confirm_target=<host>/<database>`.
4. **No child branch of `production`** holding member data, except by the
   founder for a restore. `preview` is a child of `production` and is allowed
   because it holds no member data. As of 12 Dec 2026 it holds one test user
   (created that day, with no email) and no wallet adjustment, points or
   withdrawal rows. Never reset `preview` from `production`, because that
   copies member data into it.
5. **Schema reaches `preview` and `production` through the migration runner**
   (see "The migration runner" below). Never through a branch reset or a
   restore.
6. **Better Auth stays off** on both branches, and nobody runs the console's
   "Copy prompt" set-ups for this project. Admin sign-in uses Cloudflare Access
   (Google Workspace / Passkey) plus the API's allowlist/session exchange;
   customer sign-in keeps its existing backend session architecture.
7. **One exception:** a throwaway Neon project, with a key scoped to that
   project only, for isolated testing with synthetic data and deletion after.

Every production DDL apply or destructive cutover step keeps its own explicit
go from the founder.

## The migration runner

Schema reaches a Postgres database through a small runner of our own, not
Prisma Migrate (decided on #6529, built in #6408 PR C). Preview pushes
auto-apply pending migrations via `.depot/workflows/postgres-migrate.yml`;
production runs require `POSTGRES_PRODUCTION_ENABLED=1` and explicit founder
dispatch with `--confirm-target=<host>/<database>`.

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
