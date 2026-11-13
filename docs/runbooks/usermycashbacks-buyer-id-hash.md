# Hash the legacy MyCashBack buyer ids (#2229, decision 1)

On 13 Nov 2026 the founder decided to replace `usermycashbacks.buyerId` and
`conversions.aff_sub1` with one keyed hash, applied the same way to both, so the
reward join keeps working. For a MyCashBack buyer both hold `tmn.` plus the
member's phone number. This is how the script that does it is run. The script is
[`apps/api/scripts/migrate-mycashback-buyer-id-hash.ts`](../../apps/api/scripts/migrate-mycashback-buyer-id-hash.ts),
and the hash is in
[`mycashback-buyer-id-hash.ts`](../../apps/api/scripts/mycashback-buyer-id-hash.ts).
It does not run itself. It defaults to a dry run, a dry run needs no key, and
neither prints an id, a phone number, a hash or the key: counts only.

**A hash cannot be undone from the database, and the key cannot be changed
afterwards.** The only way back is the backup. The plain ids are gone from the
two collections once it has run, so no run can re-key them. Running it on
production is the founder's go, after a backup.

It is the second half of the Minimise work: the
[Minimise script](usermycashbacks-minimise.md) removes the personal fields, and
this removes the phone from the id that the strip had to leave in place. The
[retention record](../legal/thai-alignment/usermycashbacks-retention-record.md)
says which copies still hold the plain ids.

## What it does

The hash is HMAC-SHA256 with your key over a version label and the id exactly as
stored. The first 16 bytes are read as a number, taken modulo 10^32 and written
as 32 digits after the prefix: `tmn.0812345678` becomes `tmn.` and 32 digits.
The same id gives the same value in both collections, whoever asks.

- **It keeps the shape on purpose.** The reward reconciler recognises a MyCashback
  id by `^[a-z]+\.\d+$` and a prefix allowlist
  ([`legacy-reward-reconciliation.ts`](../../apps/api/src/tasks/legacy-reward-reconciliation.ts)).
  Its own comment records that 28,067 rows it did not recognise once blocked every
  quest payout. A hash with a letter in it would do the same, so it is digits.
- **32 digits also marks a hash.** A phone has at most 15 digits, so the script
  skips a 32-digit id and a second run never hashes a hash.
- **Buyers that have conversions go first, one at a time.** For each distinct plain
  id in `conversions.aff_sub1`, ONE transaction rewrites the `usermycashbacks` row
  with that id and every conversion that carries it. No reader sees the row hashed
  and its conversions not, or the other way round. A conversion whose buyer has no
  row is hashed too, so its phone goes as well.
- **Then the rows that have none**, in batches by `_id`. Each write names the plain
  id it replaces, so a row that changed since it was read does not match: it is
  counted and left for the next run.
- **Only those two fields are written.** One `$set` each, no timestamp, so
  `updatedAt` and the governance audit's dates stay true.
- **Left as they are:** an id that is already a hash, an id with another prefix
  (counted as `other_prefix`), and anything that is not `tmn.` and digits.
- **Copies it does not touch.** A postback stores its whole query in `conversions.raw`
  ([`involve-postback.mapper.ts`](../../apps/api/src/involve/involve-postback.mapper.ts)), so the
  plain id can sit there a second time, under `aff_sub1` or `aff_sub`. Nothing reads that copy
  back. The script counts it (`raw_aff_sub1_plain_rows`, `raw_aff_sub_plain_rows`) and leaves it,
  because rewriting an audit payload is a policy call and its key spellings are not visible from
  the repository. Engineering recommends rewriting it too, in the same transaction, once the dry
  run shows how many rows carry it and under which keys. A quarantine row that an earlier re-pull
  wrote also copies the incoming payload, and the backups and the 28 July archive hold every
  plain id.
- **It checks the join.** Before and after, it counts the join the way the
  reconciler reads it: the distinct ids in conversions, and how many have a row. A
  run that loses a match or leaves a new id behind is not ok. A run that repairs a
  half-done buyer may merge a plain id with its hash, so the two counts need not be
  equal.

## What it refuses to write over

Nothing is written in any of these cases, and a dry run reports each one as a
problem (exit 3).

| Refusal | Why |
| --- | --- |
| Ids that look like phone ids in another spelling: padded, upper case, a trailing newline | Some reader treats them as phones, and rewriting them could break a join that works today. A person decides what they are first. |
| A plain conversion created or updated in the last `--quiet-days` days (35) | `aff_sub1` is write-once in the partner ingest (`IMMUTABLE_FINANCIAL_IDENTITY_FIELDS`, `conversion-lifecycle.service.ts`). A re-pull that still carries the plain id, against a hashed stored one, is parked as `immutable_attribution_conflict`, and the quarantine row stores the plain id. The partner pull window is 30 days. |
| The target is not a replica set | The one-step rewrite is a transaction. |
| No unique index on `buyerId` | A clash between two hashed ids could not be caught. |

## Hold these still for the run

- **The legacy reward reconciliation.** Its plan pins a checksum over the evidence,
  which includes these ids. No plan may be waiting to be applied, and none may run
  during the migration. A plan made before the run fails its own check afterwards,
  so make a new one.
- **Anything else that writes `usermycashbacks.buyerId` or `conversions.aff_sub1`.** In
  the repository nothing writes `buyerId` (the rows were imported), and the partner
  ingest writes `aff_sub1` (a member merge re-owns `user_id:` tags, not `tmn.` ids).
  Hold any script or manual edit that does.
- **Only one run at a time.** Two at once stay idempotent, but they race for the same
  rows.

## Before you start

All of these, in order:

1. **The audit counts are on #2229** (done on 13 Nov: 1,410,613 rows, 459 linked).
2. **The script is in the container.** It arrives with the deploy of this change to
   that environment. Check with `ls scripts/migrate-mycashback-buyer-id-hash.ts` in
   the container before the dry run.
3. **The key exists.** At least 32 random bytes as hex digits, made with a secure
   generator on the operator's own machine (for example `openssl rand -hex 32`) and
   kept in the password manager. Creating and storing it is the founder's credential
   step. **It is never put in chat, a ticket, a command line, a Railway variable on
   the API service or a file**: nothing in the API reads it, so it has no business in
   that service's environment. **Keep it for as long as any code needs to compute a
   hash.** Losing it breaks nothing that is already stored, but a later change that
   hashes a new id or a typed phone has to use the same key.
4. **The dry run's recent-conversion count is 0** (see below), and nothing waits on
   the reconciler.
5. **The founder's go** for the environment. Preview first, always.
6. **A backup you can restore**, of both `usermycashbacks` and `conversions`, taken on
   the day of the run. Either a `mongodump` from the Mongo container (see "Database"
   in [RECOVERY](../RECOVERY.md)) or a finished `mongo-backup` run to R2
   ([`scripts/backup/mongo-r2-backup.sh`](../../scripts/backup/mongo-r2-backup.sh)).
   Write down its reference. You type it into `--confirm-backup`.

## The dry run, on preview first

The database is private to Railway, so run it in the API container. `railway ssh`
re-parses its arguments: pass the whole command as one quoted argument. A dry run
needs no key.

```sh
railway ssh --environment preview --service gogocash-api-preview -- 'cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/migrate-mycashback-buyer-id-hash.ts'
```

The database name works as in the
[Minimise runbook](usermycashbacks-minimise.md): preview's `MONGO_URI` names none and
its database is `test`, so the dry run prints `<host>/(driver default)` and to apply you
pass `--database=test`. Check the label before the production run.

It prints the mode and the target, then a JSON report. Read it like this:

| Field | Meaning |
| --- | --- |
| `complete`, `ok`, `steps` | `complete` is false when the run stopped early (`--max-batches`, or a failure); `ok` is true only when there is no problem; `steps` counts finished batches |
| `preflight` | `replica_set` and `buyer_id_unique_index`: both must be true to apply |
| `before.usermycashbacks` | `scanned`, then each row counted once: `plain` (to rewrite), `hashed`, `other_prefix`, `look_alike`, `other` |
| `before.conversions` | `plain_rows` and `plain_values` (distinct buyers), `hashed_rows`, `look_alike_rows`, `plain_rows_recent`, `newest_plain_activity` (a UTC day), and `raw_aff_sub1_plain_rows` and `raw_aff_sub_plain_rows`: the copies in `raw` that this script leaves |
| `join.before` | `values`: distinct ids in conversions; `matched`: how many of them have a row |
| `would_rewrite` | what an apply would change |
| `rewritten`, `skipped_changed_rows` | apply only: rows and conversions written, buyers moved in one step, rows left because they changed |
| `after`, `join.after` | apply only: the same counts again |
| `problems` | empty on a clean run |

- **Stop if `look_alike` or `look_alike_rows` is not 0.** Decide what those ids are, in a
  reviewed change, before anything is rewritten.
- **Stop if `plain_rows_recent` is not 0.** It means a plain conversion was touched in
  the last `--quiet-days` days, so legacy `tmn.` traffic may still be arriving. Look at
  `newest_plain_activity`. If it is recent, hashing at the ingest has to come first (a
  separate change that needs the key in the API's environment, which is the
  founder's credential step). A run after the pull window, with the traffic stopped,
  is the other way.
- **`other_prefix` is information, not a stop.** Those ids are left as they are. If it
  is not 0, a person decides whether the prefix is a phone id too.
- **`raw_aff_sub1_plain_rows` and `raw_aff_sub_plain_rows` are information, not a stop.**
  They are the copies in `conversions.raw` that stay plain. If they are not 0, decide
  whether to rewrite them (see "Copies it does not touch").

Exit code 0 is clean. 2 is a usage error, or a missing or malformed key. 3 is
"stopped, a check failed, or the run stopped part way, read the message and the
report". 1 is an unexpected failure: only the error's name is printed, because a
database error can carry a stored id.

## Apply, in two steps

Apply only after the dry run on this environment looks right and the backup exists.
Type the target as the dry run printed it, with the database name where it printed
`(driver default)` (on preview, `<hosts>/test`).

The key is typed at a hidden prompt in an interactive session, never in the command.
A flag or a one-line `export` lands in process arguments and the shell history.

```sh
railway ssh --environment preview --service gogocash-api-preview
# inside the container:
cd /app/apps/api
read -rs MYCASHBACK_BUYER_ID_HASH_KEY && export MYCASHBACK_BUYER_ID_HASH_KEY   # paste the key, press Enter
node -r ./scripts/register-swc-runtime.cjs scripts/migrate-mycashback-buyer-id-hash.ts --apply --database=test --confirm-target=<hosts>/test --confirm-environment=preview --confirm-backup=<your backup reference> --max-batches=1
unset MYCASHBACK_BUYER_ID_HASH_KEY
```

**Step 1, one batch.** Moves the first group of buyers only (`--batch-size`, default
1,000, so up to 1,000 buyers with conversions). Check the report: `join.after` equals
`join.before`, `ok` is true, and `complete` is false because it stopped on purpose.
Then check a buyer by hand: its row and its conversions carry the same `tmn.` and
32 digits.

**Step 2, the rest.** The same command without `--max-batches`. It is safe to run
again after any stop: the plain ids that remain are the only ones it touches. For
production use `--environment production --service gogocash-api`, the database you
verified and `--confirm-environment=production`. **Time the production dry run
first:** preview holds 27 MB, so it cannot say how long the scans over 1.4 million rows
take. Each scan is capped by `--scan-timeout-sec` (default 600).

## After the run

1. **The dry run again:** `would_rewrite` is all zero, `before.usermycashbacks.plain` and
   `before.conversions.plain_rows` are 0, and `ok` is true. The two `raw_` counts are as they
   were: this script does not touch those copies.
2. **The Minimise dry run:** `eligible_buyer_id_carries_phone` falls to 0, because a
   hashed id is not counted as carrying a phone.
3. **The join is the same:** the `join.before` of that dry run equals the `join.after` the
   apply printed, and `matched` is not lower.
4. **Make a new legacy reward plan** if one was made before the run.

## What changes for people

- **Searching by phone stops finding MyCashBack buyers by their id.** The head-office
  MyCashback users directory matches `buyerId` by substring, and the Transactions search
  matches `aff_sub1` by phone digits: a phone no longer finds a row or a conversion that
  way (a row that keeps its `phoneNumber` or `email` is still found by those). A short
  digit string can now match a hash by chance, so a Transactions search for a few digits
  may list unrelated conversions. Fixing that means hashing the typed phone before it is
  matched, which needs the key at runtime: a separate change and the founder's credential
  step.
- **Admin screens and a member's data export show the hashed id** in place of the old one.
- **A conversion that still arrives with the plain id will not join its hashed row,** and
  carries the phone into `conversions` again. That is what the quiet window guards
  against, and why the ingest may need to hash at the boundary.
- **Backups and the 28 July archive still hold the plain ids.** The retention record names
  each copy.

## If something looks wrong

Stop. The script cannot undo itself, and it records no list of what it changed, by design:
it prints no id. The way back is the backup you named in `--confirm-backup`: restore the
`usermycashbacks` and `conversions` collections into a scratch database and copy
`buyerId` and `aff_sub1` back onto the same `_id` for the documents you need back, and no
others. There is no tool for this. Practise it on preview before production.

**A run with the wrong key cannot be told from a right one.** Both are consistent, so the
join check passes. If the wrong key was used, restore both collections from the backup and
run again with the right one. That is why the key is read from the password manager and not
typed from memory, and why a dry run on preview comes first.

## Flags

The Minimise script's flags, read the same way: `--dry-run` (the default; it beats
`--apply`), `--apply`, `--database`, `--confirm-target`, `--confirm-environment`,
`--confirm-backup`, `--batch-size` (1 to 5,000), `--sleep-ms`, `--max-batches` and
`--scan-timeout-sec`. This script adds `--quiet-days` (0 to 365, default 35). `--help`
prints them. Every refusal happens before a connection is opened, and a dry run is never
given a way to write.
