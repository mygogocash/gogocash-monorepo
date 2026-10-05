# Issue #1088 — operator closure checklist

**Issue:** [mygogocash/gogocash-monorepo#1088](https://github.com/mygogocash/gogocash-monorepo/issues/1088)  
**Label:** `solve: both` — code/drill machinery is shipped; this checklist is the human gate.

Never paste API keys, dead-man URLs that embed tokens, Mongo URIs, decrypted
Depot/Railway variables, or database documents into the issue, PR, or chat.
Sanitized receipts only (run ids, archive key names, `failed=0`, count floors).

## Already proven in-repo

- Railway `mongo-backup` is the sole offsite producer (`scripts/backup/`).
- Depot drill: [`.depot/workflows/mongo-restore-drill.yml`](../../.depot/workflows/mongo-restore-drill.yml)
  - Weekly schedule `0 5 * * 1` UTC
  - Newest `mongo/railway-*.archive.gz` within **36 hours** (scheduled path)
  - Manual path: an exact `archive_key` (an older archive, no freshness check,
    no dead-man ping), or no key (the newest archive, as on the schedule)
  - `--oplogReplay`, floors, schema probe, shred
- Physical restore of `mongo/railway-2026-07-28T044029Z.archive.gz` documented in
  [knowledge/platform/backups.md](../../knowledge/platform/backups.md)

## Operator steps (blocks closure)

### 1. Cloudflare R2 — read-only restore token

1. Cloudflare dashboard → R2 → **Manage R2 API Tokens**.
2. Create an **Object Read-only** token scoped **only** to bucket
   `gogocash-mongo-backups`.
3. Do **not** reuse the media bucket token or the Railway producer
   Read & Write token.
4. Wrangler OAuth sessions cannot mint durable API tokens — use the dashboard.

Note (do not commit): Account ID, Access Key ID, Secret Access Key, bucket name.

### 2. Depot secrets — restore drill

Store as **workflow-scoped** secrets for `.depot/workflows/mongo-restore-drill.yml`:

| Secret | Value |
| --- | --- |
| `MONGO_BACKUP_R2_ACCOUNT_ID` | Cloudflare account id |
| `MONGO_BACKUP_R2_BUCKET` | `gogocash-mongo-backups` |
| `MONGO_BACKUP_R2_ACCESS_KEY_ID` | read-only token |
| `MONGO_BACKUP_R2_SECRET_ACCESS_KEY` | read-only token |
| `RESTORE_DRILL_DEADMAN_URL` | BetterStack restore heartbeat (step 3) |

Must **not** use public media `R2_*` names.

### 3. BetterStack — escalation + two dead-mans

1. Create a **real escalation destination** first (pager/email/Slack that a
   human will see).
2. Create heartbeat **`BACKUP_DEADMAN_URL`**:
   - Period **24 hours**, grace **2 hours**
   - Ownership: Railway `mongo-backup` producer only
3. Create heartbeat **`RESTORE_DRILL_DEADMAN_URL`**:
   - Period **7 days**, grace **2 hours**
   - Ownership: Depot `mongo-restore-drill` workflow only
4. Do **not** share one ping URL between backup and restore.

### 4. Wire ping URLs

| Variable | Where |
| --- | --- |
| `BACKUP_DEADMAN_URL` | Railway → `mongo-backup` → Variables |
| `RESTORE_DRILL_DEADMAN_URL` | Depot secrets for `mongo-restore-drill.yml` |

Producer pings only after a verified promote. Drill pings only after a green
restore of the newest archive (the weekly schedule, or a manual run without
`archive_key`); empty `RESTORE_DRILL_DEADMAN_URL` fails that run closed. An
exact-key run restores an older archive and skips the 36-hour freshness check,
so it never pings (#3038).

### 5. Prove acceptance

- [ ] Manual Depot drill with an **exact** `archive_key` for a recent
      `mongo/railway-*.archive.gz` succeeds (`failed=0`, floors, schema).
- [ ] Scheduled path can select newest archive within 36 hours (or wait for
      next Monday 05:00 UTC after secrets land).
- [ ] Successful backup dead-man ping visible after a Railway cron run.
- [ ] Successful restore dead-man ping visible after a green newest-archive
      drill (scheduled, or manual without `archive_key`). Exact-key runs do not
      ping.
- [ ] Controlled miss (skip a ping past grace) reaches the escalation
      destination.
- [ ] Attach **sanitized** workflow/dead-man receipts on #1088 (run id, archive
      key name, status). Never attach keys, tokenized URLs, or DB docs.

## Close the issue only when

All boxes in step 5 are checked and receipts are on #1088. Until then leave
the issue **open**.
