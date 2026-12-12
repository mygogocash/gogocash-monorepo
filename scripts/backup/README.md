# Offsite MongoDB backup — setup runbook

Restores the daily offsite backup that stopped on **2026-07-25** when GitHub
Actions was retired. Runs as a Railway **cron service**.

> **Volume snapshots do not cover this.** They protect against volume loss. This
> protects against losing the whole Railway project or an entire region. That
> second layer has had **no cover since 2026-07-25**.

---

## ⚠️ Decide this first: which database?

Backing up the wrong one produces a green job that protects nothing.

| Database                                                  | Holds                                             | Back it up?                   |
| --------------------------------------------------------- | ------------------------------------------------- | ----------------------------- |
| **Railway `MongoDB`** (`mongodb.railway.internal`, `rs0`) | **Live money path.** API `MONGO_URI` points here. | ✅ **Yes — this job**         |
| MongoDB Atlas (`gogocash`)                                | Rollback copy after the Railway cutover           | Atlas's own snapshot schedule |

See [production-cutover-status](../../knowledge/delivery/production-cutover-status.md)
and [backups](../../knowledge/platform/backups.md).

**Point `MONGO_BACKUP_URI` at Railway `MongoDB`.** A Railway reference
`${{ MongoDB.MONGO_URL }}` is fine — the script appends
`authSource=admin&replicaSet=rs0` when those query params are absent.

---

## Step 1 — Create a **new, private** R2 bucket

> ### 🚨 Do not reuse the existing R2 setup
>
> `gogocash-api` already has `R2_BUCKET`, `R2_ACCESS_KEY_ID`, and
> `R2_SECRET_ACCESS_KEY` — but those are for **media uploads** (brand logos,
> avatars). That bucket has an **`R2_PUBLIC_BASE_URL`**: it is **publicly
> readable**, because browsers fetch from it.
>
> Writing a Mongo dump there would publish every user's PII to the internet.
> The variable names are nearly identical to what this job needs, which is
> exactly what makes it dangerous.
>
> **Backups get their own private bucket and their own token**, under the
> namespaced `MONGO_BACKUP_R2_*` variables below.

Cloudflare dashboard → R2 → **Create bucket**, e.g. `gogocash-mongo-backups`.

- **No public access.** Do not attach a public r2.dev URL or custom domain.
- Verify: the bucket's Settings → Public Access must read _disabled_.

Then **Manage R2 API Tokens** → create a token scoped to **Object Read & Write**
on **that bucket only**. Note the Access Key ID, Secret, and your Account ID.

Do not reuse the media token, and do not use an account-wide token.

## Step 2 — Mongo URI (built-in backup role)

Use a dedicated Mongo user with the built-in **`backup`** role. That role is
required for a complete `mongodump --oplog` of the replica set without granting
application-write authority. A temporary `${{ MongoDB.MONGO_URL }}` reference
has root blast radius and does not close least-privilege acceptance. The script
appends `authSource=admin&replicaSet=rs0` when needed.

Never put the URI in this repo.

## Step 3 — Create the Railway service

In the **GoGoCash** project, `production` environment:

1. **+ New** → **GitHub Repo** → `mygogocash/gogocash-monorepo`
2. Name it `mongo-backup`
3. Settings → **Source** → set **Root Directory** to `/` (repo root — the
   Dockerfile path is relative to it)
4. Settings → **Config as code** → point at `scripts/backup/railway.json`

> ❌ **Do not add the cron schedule to the MongoDB service.** Railway's cron
> makes a service _run and exit_ on a schedule. Applied to your database, that
> takes Mongo down. It must be its own service.

## Step 4 — Variables

Settings → **Variables**. Set these **by hand in the dashboard** — never in the repo:

| Variable                            | Value                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------ |
| `MONGO_BACKUP_URI`                  | `${{ MongoDB.MONGO_URL }}` (reference) or a read-only user URI                 |
| `MONGO_BACKUP_R2_ACCOUNT_ID`        | Cloudflare account id                                                          |
| `MONGO_BACKUP_R2_ACCESS_KEY_ID`     | from step 1                                                                    |
| `MONGO_BACKUP_R2_SECRET_ACCESS_KEY` | from step 1                                                                    |
| `MONGO_BACKUP_R2_BUCKET`            | `gogocash-mongo-backups`                                                       |
| `BACKUP_LABEL`                      | `railway` (default in the script; set explicitly for clarity)                  |
| `BACKUP_RETRY_BASE_SECONDS`         | Optional. Default `15`: waits 15/60/135 s between the 4 dump attempts          |
| `BACKUP_SIDECAR`                    | Optional. Set to exactly `1` to write `<key>.meta.json` (off otherwise)        |
| `BACKUP_RETENTION_DAYS`             | **Leave unset** until the retention gate below is met; then `30`               |
| `BACKUP_RETENTION_MIN_KEEP`         | Optional. Default `7`: the newest 7 final archives are never pruned            |
| `BACKUP_RETENTION_KEEP_KEYS`        | Optional. Exact final archive keys that are never pruned (see below)           |
| `BACKUP_DEADMAN_URL`                | BetterStack heartbeat URL; Railway producer only (**required before closure**) |

### Retention prune: leave `BACKUP_RETENTION_DAYS` unset for now

> ⚠️ **Keep `BACKUP_RETENTION_DAYS` unset until both of these are done.**
>
> 1. G0-a ([#3038](https://github.com/mygogocash/gogocash-monorepo/issues/3038))
>    has fingerprinted the historical archives. The first prune deletes every
>    archive older than the window, and G0-a needs them.
> 2. Decision 5 of the zero-loss migration plan has settled the 2026-07-28
>    archive, `mongo/railway-2026-07-28T044029Z.archive.gz`. The plan is not on
>    `main`; see the
>    [archived copy](https://github.com/mygogocash/gogocash-monorepo/blob/archive/main-pre-reset-2026-10-16/docs/migration/zero-loss-plan.md#decision-5).
>    If it stays in this bucket, `BACKUP_RETENTION_KEEP_KEYS` must name it, or the
>    first prune deletes it.
>
> While it is unset or empty, the job lists and deletes nothing and logs one
> line: `BACKUP_RETENTION_DAYS unset — keeping all archives`.

Once it is set, each run prunes after a verified promotion:

- **What can go.** Only top-level final archives this job promotes,
  `mongo/<BACKUP_LABEL>-<stamp>.archive.gz`, whose key stamp is older than
  `BACKUP_RETENTION_DAYS` days, each with its `.sha256` sidecar. The archive is
  deleted first and the sidecar only after it.
- **What never goes.** The newest `BACKUP_RETENTION_MIN_KEEP` final archives
  (default 7) whatever their age; every key in `BACKUP_RETENTION_KEEP_KEYS` and
  its sidecar; and every other key under `mongo/`: other labels, `.meta.json`
  sidecars, orphan `.sha256` files and anything nested (section 6 sweeps
  `.incoming/`).
- **Validation.** `BACKUP_RETENTION_DAYS` and `BACKUP_RETENTION_MIN_KEEP` must be
  whole numbers from 1 to 9999. `BACKUP_RETENTION_KEEP_KEYS` takes exact keys
  such as `mongo/railway-2026-07-28T044029Z.archive.gz`, separated by commas or
  whitespace; each must match the current label and exist in the bucket. Any
  other value logs an `ERROR` line naming the variable (never its value), and
  that night's prune deletes nothing.
- **Failure handling.** A failed listing or delete logs an `ERROR` line with the
  aws exit status and error code only. It never fails the backup or skips the
  dead-man ping. A sidecar is kept whenever its archive's delete fails.

A completed pass ends with one summary line, at error level when `failed` is
not 0:

```
[backup] pruning archives older than 30 days; keeping the newest 7 and 1 listed key(s)
[backup] keeping mongo/railway-2026-07-28T044029Z.archive.gz (BACKUP_RETENTION_KEEP_KEYS)
[backup] pruning mongo/railway-<stamp>.archive.gz
[backup] retention prune summary: candidates=<N> kept_by_list=<N> kept_by_floor=<N> deleted=<N> failed=0
```

## Step 5 — Schedule

`scripts/backup/railway.json` pins:

```
0 17 * * *
```

⚠️ **Railway cron is UTC.** Midnight Bangkok (UTC+7) is **17:00 UTC the previous
day**. `0 0 * * *` would run at 07:00 Bangkok — a seven-hour miss that looks
correct in the config.

Also set the same expression on the service via the dashboard / MCP
(`cron_schedule`) — config-as-code applies per deployment and does not write
back to dashboard settings.

Leave **Serverless** off. `restartPolicyType: NEVER` stops Railway restarting a
job that has legitimately finished.

## Step 6 — Run it once, now

Create an execution for the production `mongo-backup` cron service instance.
Do not use **Redeploy**: it only re-arms the deployment for the next scheduled
run and produces no backup execution.

The Railway API mutation is:

```graphql
mutation RunBackup($input: DeploymentInstanceExecutionCreateInput!) {
  deploymentInstanceExecutionCreate(input: $input)
}
```

Pass the production backup service instance id as
`{"input":{"serviceInstanceId":"<resolved-instance-id>"}}`. Verify the new
execution is `RUNNING`, then require terminal `EXITED`; `SUCCESS` on the
deployment itself is not a backup receipt.

Expected log tail:

```
[backup] dumping to s3://gogocash-mongo-backups/mongo/.incoming/railway-<stamp>.archive.gz
[backup] mongodump completed
[backup] uploaded <N> bytes
[backup] promoted mongo/railway-<stamp>.archive.gz with SHA-256 sidecar
[backup] done
```

Routine fixed progress lines go to stdout (info level). Raw Mongo, AWS and curl
diagnostics are suppressed because even failure messages can reflect credentials.
Mongo tools read the URI from a mode-0600 configuration in a mode-0700 temporary
directory; the URI is absent from their arguments. The configuration exists only
while the tracked Mongo child is running and is removed before AWS-only phases.
Tracked stream and sidecar children are stopped during handled-signal cleanup.
SIGKILL or container loss cannot guarantee that cleanup runs.

Only sanitized `[backup] WARN:` and `[backup] ERROR:` lines go to stderr, so a
clean run shows no error-level lines. Diagnostics retain stage and exit status.
A retried attempt shows as `[backup] WARN: attempt 1/4 failed (…); re-dumping in 15s`
followed by a second `dumping to` line.

The job exits 0 and the service goes idle. That is correct, not a crash.

### Optional: verify the oplog sidecar once

The sidecar is off by default. To prove it, set `BACKUP_SIDECAR=1` on the
`mongo-backup` service, run one execution as above, and expect one more line
before `[backup] done`:

```
[backup] sidecar written mongo/railway-<stamp>.archive.gz.meta.json
```

Confirm the object exists with a metadata-only `head-object` on that key. Never
paste its contents or any credential. A `[backup] WARN: sidecar: …` line means
a read or the upload failed: the fields are `null` (or the object is absent),
and the archive and the dead-man ping are unaffected. Afterwards, set the
variable back unless the rollout decision is to keep it on.

The object holds `v`, `archive_key`, `pre_dump_optime` and `post_dump_optime`
(each `{"ts":{"t":…,"i":…},"t":…}`: the newest oplog entry just before and just
after the promoted dump), `oplog_last_ts` (the post-dump `ts`, an upper bound on
the archive's last oplog entry) and `generated_at`. It carries no document
values. The job reads the oplog with `mongoexport` from the same pinned tools
tarball as `mongodump`. JSON `--fields` always includes `_id`; the parser
extracts root-level `ts` and `t` from that line and never copies the document
into the sidecar.

## Step 7 — Prove a restore ⚠️

**A backup that has never been restored is not a backup.** Do this once, today:

```bash
npm run backup:restore-proof:local
```

The local verifier accepts only the immutable campaign archive key, verifies
its exact size and SHA-256, restores into a uniquely named Mongo `8.3.7`
container with Tools `100.17.0`, asserts exact expected counts and a value-free
Offer schema read, then targets only its own container and private temp
directory for cleanup.

That legacy archive has no oplog and proves **physical recovery only**. Close
point-in-time recovery only after a new `mongodump --oplog` archive restores in
the recurring Depot drill with `--oplogReplay`.

For new backups, the producer calculates SHA-256 while streaming the dump, so
no database archive is written to local disk. It promotes the `.sha256`
sidecar before the matching archive. The recurring drill will not restore an
archive without an exact sidecar match, and its authenticated Mongo container
is exposed only on runner loopback.

## Step 8 — Wire the dead-man's switch

Create a BetterStack heartbeat with period **1 day**, grace **2 hours**, connect
a real escalation destination, and put its ping URL in `BACKUP_DEADMAN_URL`.

The script pings **only on success**. Without this, a job that silently stops
being scheduled looks identical to one that is working — which is exactly how
the last gap went unnoticed. **Do not mark the offsite gap closed until this
pings.**

Full closure for [#1088](https://github.com/mygogocash/gogocash-monorepo/issues/1088)
(read-only Depot R2 token + backup **and** restore dead-mans + alert proof):
[ISSUE-1088-CLOSURE.md](./ISSUE-1088-CLOSURE.md).

---

## Design notes

- **Quarantine then promote.** Stream to `mongo/.incoming/`, size-check, then
  `aws s3 mv` to the final key. Truncated dumps never become restore targets.
- **Point-in-time archive.** `mongodump --oplog` captures writes that happen
  during the dump; recurring restore uses `--oplogReplay`.
- **Streamed, never staged on disk.** `mongodump | aws s3 cp -` means no PII is
  written to a container layer.
- **Retry by re-dumping.** A stream cannot be re-sent, so when an attempt fails
  (for example R2 `InvalidPart` on `CompleteMultipartUpload`, or a size check),
  the job re-runs the whole streamed dump into the same `.incoming/` key. It
  makes at most 4 attempts, waiting 15, 60 and 135 s between them
  (`BACKUP_RETRY_BASE_SECONDS` sets the 15). Only a verified attempt is promoted,
  and the dead-man is pinged once, after promotion, never on a failed night.
- **Fail-safe retention.** The prune is off unless `BACKUP_RETENTION_DAYS` is
  set, deletes only old final archive pairs, always keeps the newest
  `BACKUP_RETENTION_MIN_KEEP` and every `BACKUP_RETENTION_KEEP_KEYS` entry, and
  reports problems at error level without blocking the dead-man ping.
- **Optional oplog sidecar.** `BACKUP_SIDECAR=1` writes `<key>.meta.json` after
  promotion. It is best effort: a failed read or upload logs a `WARN` line and
  never fails the backup or blocks the dead-man ping.
- **Namespaced R2 vars.** `MONGO_BACKUP_R2_*` cannot collide with the public
  media bucket's `R2_*` names.
- **Least-privilege database credential.** The producer uses MongoDB's built-in
  `backup` role rather than an application or root credential.
- **Non-root container.** It holds a DB credential and an R2 key.

---

## Copies inventory (read-only)

[`copies-inventory.mjs`](./copies-inventory.mjs) answers one question for the
Mongo retirement ([#6443](https://github.com/mygogocash/gogocash-monorepo/issues/6443)):
which copies of the data still exist? For each place it prints `present`,
`gone` or `unknown`, with counts, sizes and timestamps only. It never prints a
name, id, object key, error text or secret.

| Copy id                                                  | What it reads                                                                                                                                                                     |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `railway-services`, `railway-volumes`, `railway-backups` | Every Railway project the logged-in account can see: its services and its volumes                                                                                                 |
| `r2-archives`, `r2-incoming`, `r2-pinned-archive`        | The `mongo/` prefix of the private backup bucket: archives and `.sha256` sidecars, `mongo/.incoming/` (finished objects and unfinished multipart uploads), and the 28 Jul archive |
| `atlas-clusters`                                         | Every Atlas project and its clusters, including clusters deleted with retained backups                                                                                            |
| `depot-restore-drill`                                    | Runs and artifacts of the weekly restore drill of this repository, in one named Depot organization                                                                                |
| `team-machines`                                          | Written confirmations from each holder of a throwaway restore, listed by role                                                                                                     |

```bash
# Run against recorded command output. Nothing is contacted.
node scripts/backup/copies-inventory.mjs --fixtures recorded.json [--holders holders.json] [--json]

# Read the real providers: only with the founder's go and read-only credentials.
COPIES_INVENTORY_R2_ACCOUNT_ID=<account id> COPIES_INVENTORY_R2_BUCKET=<bucket name> \
COPIES_INVENTORY_RAILWAY_PROJECT_IDS=<id,id> COPIES_INVENTORY_ATLAS_PROJECT_IDS=<id,id> \
COPIES_INVENTORY_DEPOT_ORG_ID=<organization id> \
  node scripts/backup/copies-inventory.mjs --live [--holders holders.json] [--json]
```

In a recording, the same scope is the `railway_projects` and `atlas_projects`
lists and the `depot_org` string, next to `r2` (`account_id`, `bucket`), `now`
and `calls`.

- **Read-only by construction.** Every command passes `assertReadOnly`, an
  allowlist of eight exact listing commands (`aws s3api list-objects-v2` and
  `aws s3api list-multipart-uploads`, both with `--no-paginate`; `railway list`
  and one `railway api` query; two `atlas api` list calls; `depot ci workflow
  list`, which names the organization and this repository, and `depot ci
  artifacts list`, which names the organization). The same check runs in
  fixtures mode. Anything else is refused before it runs.
- **No credentials in the script.** It starts the `aws`, `railway`, `atlas` and
  `depot` CLIs with the logins already on the machine, so use a bucket token
  that can only list. It opens no connection of its own and starts no shell.
- **`unknown` is never `gone`.** A missing CLI, a rejected login, an unusual or
  blank answer, a cut-short listing, or an account that sees no project at all
  reads `unknown` with a fixed reason code. Only a well-formed listing that says
  it is complete can say `gone`.
- **R2 is read one page at a time.** `--no-paginate` makes the CLI print the raw
  reply of a single call. That reply says whether it was cut short even when the
  prefix is empty, so a blank answer is refused: silence proves nothing. More
  than 1,000 keys under `mongo/` reads `unknown` (`listing-incomplete`). A list
  that is `null`, or a `KeyCount` that disagrees with the keys listed, is not an
  empty prefix and reads `unknown` (`output-unparsed`).
  Unfinished multipart uploads under `mongo/.incoming/` are listed on their own,
  because the backup streams its dump as an upload and an unfinished upload is
  not an object. The upload listing is read first and the key listing second: a
  backup that finishes between the two calls then shows up as an object, where
  the other order could miss it in both. `r2-incoming` reads `gone` only when
  both listings are complete and empty, and its `bytes` cover finished objects
  only.
- **Railway, Atlas and Depot need a named scope.** A login that sees only some
  other project or organization reads as "nothing here", the same as a wrong
  login. Name the project ids the login must be able to see in
  `COPIES_INVENTORY_RAILWAY_PROJECT_IDS` and `COPIES_INVENTORY_ATLAS_PROJECT_IDS`
  (comma separated). `gone` needs every named id to be visible; other visible
  projects are read too. Without them the rows read `unknown` with
  `scope-not-set`, or `scope-project-missing` when a named id is not visible.
  Those ids are only compared: they are never sent to a command and never
  printed. Depot is named differently: `COPIES_INVENTORY_DEPOT_ORG_ID` goes into
  both Depot commands, so the listing can only come from that organization, and
  without it no Depot command runs and the row reads `unknown` with
  `scope-not-set`. Anything found is `present` with or without a scope.
- **Replies must be about what was asked.** A Railway reply has to name the
  project it was asked for, and an Atlas page that links to a next page is cut
  short whatever its count says. A Depot run list with an entry from another
  repository, or with an entry that does not say which repository and workflow
  it belongs to, is not the list that was asked for. Each of these reads
  `unknown`, never `gone`.
- **Railway backups are derived.** Railway removes a volume's backups with the
  volume, and the CLI cannot list them, so `railway-backups` reads `gone` (basis
  `derived`) only once no volume is left. Deleting a service leaves its volume
  behind, which is why volumes are read on their own.
- **Attestations.** `--holders` takes a local JSON file such as
  `{"holders":[{"role":"holder-a","status":"gone","confirmed_at":"<UTC time of the written confirmation>"}]}`
  with one entry per person who restored a copy, each confirmed in writing.
  A confirmation counts only from an entry with a `role` that no other entry
  uses (compared without regard to case), so an anonymous or repeated entry
  reads `holders-file-invalid`, never `gone`. Roles are never printed. Keep the
  file out of the repository.
- **Reason codes.** `not-configured`, `command-refused`, `cli-missing`,
  `timeout`, `cli-failed`, `credentials-rejected`, `bucket-not-found`,
  `output-unparsed`, `listing-incomplete`, `no-projects-visible`,
  `scope-not-set`, `scope-project-missing`, `backups-not-listed`,
  `no-attestations`, `holders-file-invalid`, `holder-not-confirmed`,
  `probe-error`.
- **Exit codes.** `0` every copy is gone, `1` a copy is present, `2` incomplete
  (something is `unknown`), `64` usage error.

The command and output shapes come from the vendors' documentation and are not
yet proven against the live accounts. A surprise in the first live run reads
`unknown`, never `gone`.
