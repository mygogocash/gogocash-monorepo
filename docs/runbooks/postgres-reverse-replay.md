# PostgreSQL → MongoDB Reverse Replay (72h Rollback Window)

Runbook for `#6429`: capturing PostgreSQL writes during the 72-hour post-cutover
rollback window (`#6440`) and idempotently replaying them back to MongoDB if a
rollback is triggered before `#6441` closes the window.

## 1. Security & Pre-Flight Rules

- Connection URIs come strictly from environment variables:
  - `REPLAY_PG_URI` (or `REPLAY_PG_URI_FILE`)
  - `REPLAY_MONGO_URI` (or `REPLAY_MONGO_URI_FILE`)
- Never pass URIs as CLI arguments (`UriArgument` fails closed).
- Every non-`--dry-run` invocation requires `--confirm-target=<mongo-host>`
  matching the MongoDB authority host.
- Never print URIs, credentials, emails, phones, names, or payout account
  details; logs use `redactId(...)` only.

## 2. Arming Triggers During Cutover (`#6440`)

Before opening live traffic on PostgreSQL, install the `pg_reverse_write_log`
table, `pg_reverse_replay_checkpoints` table, and `AFTER INSERT OR UPDATE OR DELETE`
triggers across `CORE_TABLE_ORDER` and child array tables:

```bash
node scripts/migration/pg-to-mongo-reverse-replay.mjs \
  --install-triggers \
  --confirm-target=<mongo-host>
```

Dry-run (opens zero DB connections):

```bash
node scripts/migration/pg-to-mongo-reverse-replay.mjs --dry-run
```

## 3. Running Reverse Replay (Scaling with Write Count)

Replay reads pending rows from `pg_reverse_write_log` in strict ascending `seq`
order (`WHERE seq > last_seq ORDER BY seq ASC LIMIT $batchSize`), reconstructs
MongoDB BSON documents (`ObjectId`, `Decimal128`, `Date`, nested fields,
`user_mycashback_links` → `users.mycashback_linked_ids`, and
`user_mycashback_balances` → `usermycashbacks.balance`), applies idempotent
`replaceOne(..., { upsert: true })` / `deleteOne`, and advances
`pg_reverse_replay_checkpoints` per entry:

```bash
node scripts/migration/pg-to-mongo-reverse-replay.mjs \
  --confirm-target=<mongo-host> \
  --batch-size=500
```

- **Fail-closed behavior:** Any unknown table, invalid id, corrupt payload, or
  MongoDB write error halts immediately without advancing the checkpoint and
  exits non-zero with a value-free `{ ok: false, seq, table, reason }` report.
- **Scaling:** Increase `--batch-size` (up to `10000`) or run on a tight cron
  interval during the 72h window so lag stays bounded before any rollback.

## 4. Closing the T+72h Window (`#6441`)

Once the 72-hour stability window closes and rollback to MongoDB is retired:

```bash
node scripts/migration/pg-to-mongo-reverse-replay.mjs \
  --remove-triggers \
  --confirm-target=<mongo-host>
```

Verify triggers are dropped and archive/truncate `pg_reverse_write_log` per
retention policy.
