# Offsite MongoDB backup — setup runbook

Restores the daily offsite backup that stopped on **2026-07-25** when GitHub
Actions was retired. Runs as a Railway **cron service**.

> **Volume snapshots do not cover this.** They protect against volume loss. This
> protects against losing the whole Railway project or an entire region. That
> second layer has had **no cover since 2026-07-25**.

---

## ⚠️ Decide this first: which database?

Backing up the wrong one produces a green job that protects nothing.

| Database | Holds | Back it up? |
| --- | --- | --- |
| **MongoDB Atlas** (`gogocash`) | **Real user balances.** Behind Cloud Run at `api.gogocash.co`. | ✅ **Yes — this is the one that matters** |
| Railway Mongo (`production` env) | Beta data, behind `api-beta.gogocash.co` | Optional, second job |

See [production-cutover-status](../../knowledge/delivery/production-cutover-status.md).
Railway's `production` environment serves `*-beta.gogocash.co` — it is **not**
the canonical stack.

**Point `MONGO_BACKUP_URI` at Atlas.**

If the DNS cutover to Railway later happens, this decision inverts. Re-read that
concept before assuming.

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
> **Backups get their own private bucket and their own token.**

Cloudflare dashboard → R2 → **Create bucket**, e.g. `gogocash-mongo-backups`.

- **No public access.** Do not attach a public r2.dev URL or custom domain.
- Verify: the bucket's Settings → Public Access must read *disabled*.

Then **Manage R2 API Tokens** → create a token scoped to **Object Read & Write**
on **that bucket only**. Note the Access Key ID, Secret, and your Account ID.

Do not reuse the media token, and do not use an account-wide token.

## Step 2 — Create a read-only Mongo user

In Atlas → Database Access → **Add New Database User**.

- Role: **`readAnyDatabase`** — nothing more
- **Never the root user.** This credential lives in a container that only needs
  to read.

Build the connection string from this user.

## Step 3 — Create the Railway service

In the **GoGoCash** project, `production` environment:

1. **+ New** → **GitHub Repo** → `mygogocash/gogocash-monorepo`
2. Name it `mongo-backup`
3. Settings → **Source** → set **Root Directory** to `/` (repo root — the
   Dockerfile path is relative to it)
4. Settings → **Config as code** → point at `scripts/backup/railway.json`

> ❌ **Do not add the cron schedule to the MongoDB service.** Railway's cron
> makes a service *run and exit* on a schedule. Applied to your database, that
> takes Mongo down. It must be its own service.

## Step 4 — Variables

Settings → **Variables**. Set these **by hand in the dashboard** — never in the repo:

| Variable | Value |
| --- | --- |
| `MONGO_BACKUP_URI` | Atlas URI for the read-only user from step 2 |
| `R2_ACCOUNT_ID` | Cloudflare account id |
| `R2_ACCESS_KEY_ID` | from step 1 |
| `R2_SECRET_ACCESS_KEY` | from step 1 |
| `R2_BUCKET` | `gogocash-mongo-backups` |
| `BACKUP_RETENTION_DAYS` | `30` (optional) |
| `BACKUP_DEADMAN_URL` | healthchecks.io ping URL (optional, **strongly recommended**) |

## Step 5 — Schedule

Settings → **Cron Schedule** → **Add Schedule**:

```
0 17 * * *
```

⚠️ **Railway cron is UTC.** Midnight Bangkok (UTC+7) is **17:00 UTC the previous
day**. `0 0 * * *` would run at 07:00 Bangkok — a seven-hour miss that looks
correct in the config.

Leave **Serverless** off. `restartPolicyType: NEVER` in `railway.json` stops
Railway restarting a job that has legitimately finished.

## Step 6 — Run it once, now

Deployments → **⋯** → **Redeploy**. Do not wait for the schedule.

Expected log tail:

```
[backup] dumping to s3://gogocash-mongo-backups/mongo/gogocash-<stamp>.archive.gz
[backup] uploaded <N> bytes
[backup] done
```

The job exits 0 and the service goes idle. That is correct, not a crash.

## Step 7 — Prove a restore ⚠️

**A backup that has never been restored is not a backup.** Do this once, today:

```bash
aws s3 cp "s3://gogocash-mongo-backups/mongo/<newest>.archive.gz" ./test.archive.gz \
  --endpoint-url "https://<R2_ACCOUNT_ID>.r2.cloudflarestorage.com"

docker run -d --name restore-test -p 27099:27017 mongo:8.0.4
mongorestore --uri="mongodb://localhost:27099" --gzip --archive=./test.archive.gz
mongosh "mongodb://localhost:27099" --eval 'db.getMongo().getDBNames()'
```

Confirm the expected databases and a sane document count in a money collection.
Then `docker rm -f restore-test` and delete the local archive — it contains PII.

## Step 8 — Wire the dead-man's switch

Create a check at healthchecks.io with period **1 day**, grace **2 hours**, and
put its ping URL in `BACKUP_DEADMAN_URL`.

The script pings **only on success**. Without this, a job that silently stops
being scheduled looks identical to one that is working — which is exactly how
the last gap went unnoticed.

---

## Design notes

- **Streamed, never staged.** `mongodump | aws s3 cp -` means no PII is written
  to a container layer.
- **Size verification.** A truncated upload that returns success is the
  dangerous failure; the script rejects anything under 1 KiB.
- **Read-only credential.** The backup user cannot write, so a compromised
  container cannot corrupt production.
- **Non-root container.** It holds a DB credential and an R2 key.
