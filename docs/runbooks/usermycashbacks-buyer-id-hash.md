# Hash the legacy MyCashBack buyer ids (#2229, decision 1)

On 13 Nov 2026 the founder decided to replace `usermycashbacks.buyerId` and
`conversions.aff_sub1` with one keyed hash, applied the same way to both, so the
reward join keeps working. For a MyCashBack buyer both hold `tmn.` plus the
member's phone number. This is how the script that does it is run. The script is
[`apps/api/scripts/migrate-mycashback-buyer-id-hash.ts`](../../apps/api/scripts/migrate-mycashback-buyer-id-hash.ts),
and the hash is in
[`mycashback-buyer-id-hash.ts`](../../apps/api/scripts/mycashback-buyer-id-hash.ts).
It does not run itself. It defaults to a dry run, a dry run needs no key, and
neither prints an id, a phone number, a hash or the key. They print counts,
booleans, one UTC day, and, whenever the run has the key, the key check value: 8
hex digits of a keyed hash of a public label, which is not the key.

**A hash cannot be undone from the database, and the key cannot be changed
afterwards.** The only way back is the backup. The plain ids are gone from the two
collections (and from `conversions.raw`) once it has run, so no run can re-key them.
Running it on production is the founder's go, after a backup.

It is the second half of the Minimise work: the
[Minimise script](usermycashbacks-minimise.md) removes the personal fields, and
this removes the phone from the id that the strip had to leave in place. The
[retention record](../legal/thai-alignment/usermycashbacks-retention-record.md)
lists the copies it knew of when it was written. The copies this run leaves or
creates are listed under "Copies of the plain id" below, and section 6 of that
record does not name all of them yet. The record is the founder's and this change
does not edit it.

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
- **Buyers that have conversions go first, one at a time.** A buyer is any plain id
  found in `conversions.aff_sub1`, `conversions.raw.aff_sub1` or
  `conversions.raw.aff_sub`. For each one, ONE transaction rewrites the
  `usermycashbacks` row with that id, every conversion that carries it in
  `aff_sub1`, and its plain copies in `raw`. One scan before the first write lists
  which conversions hold the id in `raw`, and the raw writes go by `_id`, so none of
  them scans the collection. A reader that reads one document never sees the row
  hashed and its conversions not. A reader that reads the two collections in
  separate queries (the reconciler's `readMyCashbackLinks`, Transactions'
  `myCashbackPeopleOf`) can see that between its two reads, which is why the
  reconciler is held for the run (below). A conversion whose buyer has no row is
  hashed too, so its phone goes as well.
- **Then the rows that have none**, in batches by `_id`. Each write names the plain
  id it replaces, so a row that changed since it was read does not match: it is
  counted and left for the next run.
- **It recomputes the lifecycle hash stored on each conversion.** The task-v2 lifecycle
  stores `lifecycle_payload_hash`, a hash of the conversion's canonical payload. For a
  MyCashBack conversion (no `user_id`) the owner in that hash is `aff_sub1`, and the
  ingest reads an unchanged re-pull as a duplicate only when the stored hash equals the
  hash of the incoming payload. Left stale, a re-read that carries the stored id would
  be a new version or a parked `provider_order_ambiguous` notice, and anyone holding the
  database could test candidate phone numbers against the stale hash without the key.
  So the buyer's transaction first reads that buyer's conversions that carry a string
  `lifecycle_payload_hash`. For each one whose stored hash reproduces from the row
  (`conversionLifecyclePayloadHash(row)` equals it, the rule the member merge uses), it
  writes, by `_id` and only while the stored hash is still the old one,
  `lifecycle_payload_hash` recomputed with the hashed id, and the hash half of
  `lifecycle_ordering_key` (`<time>:<hash>`) to the same value. A row whose hash does
  not reproduce is counted as left and not touched. A row owned by a member has a hash
  that does not cover `aff_sub1`, so nothing changes for it.
- **Only those fields are written:** `usermycashbacks.buyerId`,
  `conversions.aff_sub1`, the two keys `conversions.raw.aff_sub1` and
  `conversions.raw.aff_sub`, and `conversions.lifecycle_payload_hash` with the hash half
  of `conversions.lifecycle_ordering_key`. One `$set` each, no timestamp, so `updatedAt`
  and the governance audit's dates stay true.
- **Left as they are:** an id that is already a hash, an id with another prefix
  (counted as `other_prefix`), an id that begins like a phone id and is none (counted
  as `tmn_other`), and anything that is not `tmn.` and digits.
- **It checks the join.** Before and after, it counts the join over exact plain and
  hashed ids: the distinct ids in conversions, and how many have a row. A run that
  loses a match, or leaves more ids with no row than before, is not ok. A run that
  repairs a half-done buyer may merge a plain id with its hash, and a conversion that
  arrives for a buyer that has a row adds an id and a match: neither is a worse join.
  The reconciler trims an id with JavaScript before it joins on it. This count does
  not trim, which is why a padded id (a look-alike) stops a run before anything is
  written.
- **It tells two keys apart.** Every run that has the key prints its check value, and
  an apply must be given it back with `--confirm-key-check`, so the second step of a
  staged run cannot use another key. Use one key per environment: the value printed
  by a preview run is for the preview key. The script refuses a key that repeats a
  shorter block of digits, one with fewer than 8 different digits, and the six keys
  that earlier versions of this change committed to its specs (it knows them by their
  key check values: `215469ee`, `c259a202`, `08493309`, `ffe88f85`, `f65f19d9` and
  `f37b53f3`). That is all it can refuse. It cannot tell that some other key was copied
  from an example, a ticket or a chat, so a key must be made fresh, on the operator's own
  machine, and used nowhere else. The specs now make their keys at run time and hold no
  key that the parser accepts, and a spec fails if a good key is written into one as a run of 64 or more hex digits.

## Copies of the plain id

| Copy | What this run does |
| --- | --- |
| `usermycashbacks.buyerId`, `conversions.aff_sub1` | Rewritten. |
| `conversions.lifecycle_payload_hash`, and the hash half of `conversions.lifecycle_ordering_key` | Recomputed with the hashed id, in the same transaction, for each conversion whose stored hash reproduces from its row. Counted as left, and not touched, when it does not reproduce: this run cannot tell what it was made from. A hash that does not reproduce from the row as stored cannot be checked against a candidate id with the row's own fields. The census counts the plain rows that carry one (`plain_rows_with_lifecycle_hash`). |
| `conversions.raw.aff_sub1`, `conversions.raw.aff_sub` | Rewritten with their buyer, in the same transaction. A postback stores its whole query in `raw` ([`involve-postback.mapper.ts`](../../apps/api/src/involve/involve-postback.mapper.ts)), and the top-level `aff_sub1` is the query's `aff_sub` if it has one, else its `aff_sub1`, so when both arrive `raw` can hold an id that the top-level field does not. `raw` is read: the Transactions detail returns the whole stored conversion, and the held-conversions list selects it. A plain copy beside the hash would put a phone next to what names its buyer, so it is rewritten. The script finds only the exact plain shape under those two keys: the same id under another key, or padded, is not found. |
| `quest_conversion_quarantine.payload.aff_sub1` | Counted (`quest_conversion_quarantine.payload_aff_sub1_plain_rows`), never written. A parked partner notice keeps the whole incoming conversion as `payload`, which is immutable evidence. Each counted payload puts a phone beside its hash: its `provider_conversion_id` names a conversion whose `aff_sub1` is now the hash, so anyone who can read the database joins the two without the key and re-identifies that buyer's row and every one of their conversions. The count is a lower bound: it counts only `payload.aff_sub1`, not `payload.raw.*` or `authoritative_payload`. The founder decides from the number on that basis, and it never stops a run. |
| Not looked for, named so they are not forgotten | `quest_conversion_quarantine.authoritative_payload`, and the v2 transition and outbox snapshots, which copy `aff_sub1`, and whose `ordering_key` is the same `<time>:<hash>` as the conversion's `lifecycle_ordering_key` (`conversion-lifecycle.service.ts`). The journal is append-only evidence, so this run does not rewrite it. |
| The backup this run requires, the scratch database a rollback restores into, the offsite backups, the 28 July archive | Hold every plain id. The retention record names the archive, the offsite backups and the backup taken for the Minimise run. It does not yet name the backup this run needs, the scratch database, the raw copies, the quarantine payloads or the Mongo log. Each needs an owner and a delete-by date. |
| The Mongo server's own log | Can hold a plain id beside its hash if a statement was slow. See "The Mongo server's own log" below. |

## What it refuses to write over

Nothing is written in any of these cases, and a dry run reports each one as a
problem (exit 3), except the last, which stops the run before anything is read
(exit 2).

| Refusal | Why |
| --- | --- |
| Ids that look like phone ids in another spelling: padded with any character JavaScript's `trim()` strips (a space, tab or newline, the no-break space, the byte order mark, the line and paragraph separators, the ideographic space, the en and em spaces), upper case, a trailing newline | Some reader treats them as phones. The reward reconciler and Transactions `trim()` an id before they join on it, and rewriting one could break a join that works today. MongoDB's `\s` knows only the six ASCII white-space characters, so the script's filters spell out the others. A person decides what they are first. |
| A plain conversion created or updated in the last `--quiet-days` days (35) | The changeover guard. See "The quiet window guards the changeover" below. |
| The target is not a replica set | The one-step rewrite is a transaction. |
| No unique index on `buyerId` that is visible and has the simple collation | A clash between two hashed ids could not be caught, and a hidden index or one with another collation is ignored by the query planner, so each buyer's row update would scan. |
| No index on `conversions` that starts with `aff_sub1`, is not partial, is not hidden and has the simple collation | Every buyer's update would scan the collection (the planner ignores a hidden index, and an index built with a case-insensitive collation cannot serve a binary comparison), and a slow statement is written to the server's log with the plain id and its hash side by side. Production has none ([`mongo-index-baseline.md`](../mongo-index-baseline.md), as of 17 Oct 2026). Create the existing one first: `npm run migrate:conversion-aff-sub1-status-index -w apps/api` (a dry run by default, and applying needs `--apply --confirm-audit-reviewed --confirm-target=<hosts>/<db>`). |
| A `MONGODB_LOG_*` variable set in the environment, even empty | The MongoDB driver reads eight of them and, when one asks for it, writes every command it sends, with its filter, to a log. The per-buyer update and the join count carry plain ids, a dry run's join count included. Unset them. Only the names are printed. |

**When each refusal happens.** The refusals about how the script is run (an unknown
flag, a missing or malformed key, a missing confirmation, a `--confirm-key-check`
that is absent or does not match, a `MONGODB_LOG_*` variable) happen before a
connection is opened and exit 2. The refusals about what the database holds
(look-alikes, a recent conversion, the replica set, the indexes) need the census, so
they happen after connecting, and before any write. An apply stops with exit 3, and a
dry run reports them as problems. A dry run is never given a way to write.

### The quiet window guards the changeover; it does not prove a row is safe

`aff_sub1` is write-once in the partner ingest (`IMMUTABLE_FINANCIAL_IDENTITY_FIELDS`
in `conversion-lifecycle.service.ts`). If a partner notice for a hashed row still
carries the plain `tmn.` id, the two values differ. Both ingest paths then park the
notice as `immutable_attribution_conflict` before they look for a duplicate, the
quarantine row stores the whole incoming payload (the plain id with it), the stored
row is never written, and the order's partner status stops updating, on every later
notice.

A notice can arrive for a row of any age:

- the daily re-read at 03:30 Bangkok re-reads the last 4 calendar months, and every
  older month that still has a pending Involve row. A stored row that is not final is
  re-ingested at any age (`decideInvolveReRead`);
- an admin's Refresh from partner for a month applies the same rule row by row;
- the single-ID re-read ("Sync now", "Re-sync", "Read again from the partner") asks the
  partner for one conversion by its id and has no age or status gate, and the
  money-operations IDs box reaches it too;
- the partner's own postbacks;
- with `PARTNER_REREAD_BY_STATUS_ENABLED=1`, older months chosen by status (confirmed
  for 30 days, rejected for 90, and open claims).

So the 35-day check passes whenever our own timestamps are old. It does not show that
the partner can no longer send a notice, and there is no partner "pull window" of 30
days that makes a row safe after it. The check is kept because it is the only guard the
migration has, and the lasting fix is to hash at the ingest boundary first (a separate
change that needs the key in the API's environment, which is the founder's credential
step). Until then, after the run do not use Sync now or Refresh from partner on
MyCashBack orders.

A run that stops with a plain conversion left behind (the report says "still hold")
cannot be run again while that conversion is recent: the same check refuses the rerun
until the window has passed. Wait for the quiet window to pass, and run it again. Do not
use `--quiet-days=0` to finish a split run: it lifts the changeover guard for the whole
run, so that run hashes every recent plain conversion and a partner notice for any of
them is parked with the plain id in the quarantine row.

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
   the API service or a file** (the script does not read a `.env`): nothing in the
   API reads it, so it has no business in that service's environment. **Keep it for as
   long as any code needs to compute a hash.** Losing it breaks nothing that is
   already stored, but a later change that hashes a new id or a typed phone has to use
   the same key. Use one key per environment, and write down the key check value that
   the first run with it prints.
4. **`conversions` has an index that starts with `aff_sub1`** (see the refusals above).
5. **The Mongo server's log settings are read and planned for** (see "The Mongo
   server's own log" below), and no `MONGODB_LOG_*` variable is set in the container.
6. **The dry run's recent-conversion count is 0** (see below), and nothing waits on the
   reconciler. **On the first dry run, before any apply, `hashed` and `hashed_rows` are
   0.** A stored 32-digit id that this script did not make is not a hash. The script
   would leave it as it is, and the Minimise phone count would stop counting it.
7. **The founder's go** for the environment. Preview first, always.
8. **A backup you can restore**, of both `usermycashbacks` and `conversions`, taken on
   the day of the run. Either a `mongodump` from the Mongo container (see "Database"
   in [RECOVERY](../RECOVERY.md)) or a finished `mongo-backup` run to R2
   ([`scripts/backup/mongo-r2-backup.sh`](../../scripts/backup/mongo-r2-backup.sh)).
   Write down its reference, where it is written, who can read it and when it is
   deleted. You type the reference into `--confirm-backup`.

## The Mongo server's own log

mongod writes an operation to its diagnostic log, as a `Slow query` entry that holds
the whole command object, when the operation takes longer than `slowms` (100 ms by
default), and also when the log verbosity is 1 or more. For a per-buyer update the
command is the plain id in the filter and its hash in the update. That log is the
Mongo service's output: outside the database, outside the backups, and kept for however
long the platform keeps a service's output (check it, this script does not control it).
The script's guards make a slow statement unlikely: the index requirement, and the
refusal when a `MONGODB_LOG_*` variable is set. A slow disk or a busy server can still
push a statement over the threshold, and the join count (a `$in` of up to 1,000 plain
ids) can do so more easily, on a dry run too. The threshold is per mongod instance, used
by the profiler and the log alike, and not saved across a restart.

For the window of every run, a dry run included (its join count sends up to 1,000 plain
ids in one command, and a cold cache can make one chunk slow), in a Mongo shell connected
to the primary (the run reads and writes the primary only):

1. **Read the settings and write them down:** `db.getProfilingStatus()` prints `slowms`
   and `sampleRate`, and a `filter` if one is set (a filter replaces the other two).
   `db.adminCommand({ getParameter: 1, logLevel: 1 })` prints the verbosity, which
   should be `logLevel: 0`, and `db.getLogComponents()` the verbosity of each component.
   If the verbosity is 1 or more, every client operation is logged with its command:
   stop and decide with whoever owns the Mongo service.
2. **Raise the threshold above any statement this run can legitimately take** (before the
   dry run as well as before the apply), for example `db.setProfilingLevel(0, { slowms: 60000 })`. With the profiler off (level
   0) this configures the diagnostic log only. It applies to every database on that
   instance, so the log is blind to other slow operations until you restore it: agree
   that with whoever watches it. It is per instance, so a member that becomes primary
   during the run has its own value.
3. **Run.**
4. **Restore the values you wrote down**, the same way, `sampleRate` and `filter`
   included.
5. **If the threshold was not raised, or a statement may have run long anyway,** find
   the Mongo service's `Slow query` lines for the window whose command names `buyerId`
   or `aff_sub1`, and record them as a copy: where they live, who can read them, when
   they are deleted.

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
| `key_check` | the key check value of the key this run was given (8 hex digits, never the key), or null when it had none |
| `preflight` | `replica_set`, `buyer_id_unique_index` and `conversions_aff_sub1_index`: all three must be true to apply |
| `before.usermycashbacks` | `scanned`, then each row counted once: `plain` (to rewrite), `hashed`, `other_prefix`, `look_alike`, `tmn_other`, `other` |
| `before.conversions` | `plain_rows` and `plain_values` (distinct plain ids up top), `hashed_rows`, `look_alike_rows`, `tmn_other_rows`, `plain_rows_recent`, `newest_plain_activity` (a UTC day), `raw_aff_sub1_plain_rows` and `raw_aff_sub_plain_rows`: the plain copies in `raw` that an apply rewrites, and `plain_rows_with_lifecycle_hash`: the plain rows that carry a stored lifecycle hash |
| `before.quest_conversion_quarantine` | `payload_aff_sub1_plain_rows`: parked notices whose payload holds a plain id (counted, never written) |
| `join.before` | `values`: distinct ids in conversions; `matched`: how many of them have a row |
| `would_rewrite` | what an apply would change: `rows`, `conversion_values`, `conversion_rows`, `raw_copies`, and `lifecycle_hash_rows` (the rows an apply looks at; only those whose hash reproduces are recomputed) |
| `rewritten`, `skipped_changed_rows` | apply only: rows, conversions and raw copies written, buyers moved in one step, `lifecycle_hashes` (stored hashes recomputed) and `lifecycle_hashes_left` (stored hashes that do not reproduce, not touched), rows left because they changed. `raw_copies` equals the dry run's on a clean run |
| `after`, `join.after` | apply only: the same counts again |
| `problems` | empty on a clean run |

- **Stop if `look_alike` or `look_alike_rows` is not 0.** Decide what those ids are, in a
  reviewed change, before anything is rewritten.
- **Stop if `plain_rows_recent` is not 0.** It means a plain conversion was touched in
  the last `--quiet-days` days, so legacy `tmn.` traffic may still be arriving. Look at
  `newest_plain_activity`. If it is recent, hashing at the ingest has to come first. If
  it is old, read "The quiet window guards the changeover": an old date is not proof
  that no notice can arrive.
- **Stop on the first dry run if `hashed` or `hashed_rows` is not 0.** See "Before you
  start", step 6.
- **`tmn_other` and `tmn_other_rows` are information, not a stop.** They count ids that
  begin like a phone id after any padding and are none: a space or dash inside the
  number, a sign, a trailing letter, digits of another script. The script does not
  rewrite them, so whatever is left in them after the run still looks like a phone, and
  a person decides what to do. The Minimise phone count does not count them either (it
  counts only phone-shaped ids), so it can read 0 while they remain.
- **`other_prefix` is information, not a stop.** Those ids are left as they are. If it
  is not 0, a person decides whether the prefix is a phone id too.
- **The two `raw_` counts are what an apply rewrites.** After a complete run both are 0,
  and a run that leaves one is not ok.
- **`quest_conversion_quarantine.payload_aff_sub1_plain_rows` is information, not a
  stop.** Those payloads stay plain (see "Copies of the plain id").

Exit code 0 is clean, and an early stop you asked for with `--max-batches` is clean too:
the report says `complete: false` and `ok: true`. 2 is a usage error, or a missing or
malformed key, a refused `MONGODB_LOG_*` variable, or a missing or wrong
`--confirm-key-check`. 3 is "stopped, a check failed, or a failure stopped the run part
way, read the message and the report". 1 is an unexpected failure: only the error's name
is printed, because a database error can carry a stored id.

**To learn the key check value before an apply,** run the dry run once with the key set,
in an interactive session, so the key is never in a command (see the next section for the
prompt). It prints `key check value <8 digits>` and puts it in the report. If you also
give it `--confirm-key-check=<the value you wrote down>`, a key that does not match is
refused before any connection: that is how to try the flags of the apply first.

## Apply, in two steps

Apply only after the dry run on this environment looks right and the backup exists.
Type the target as the dry run printed it, with the database name where it printed
`(driver default)` (on preview, `<hosts>/test`).

The key is typed at a hidden prompt in an interactive session, never in the command. A
flag lands in the process arguments, and a one-line `export` lands in the shell history.
Unset `HISTFILE` first, so a key pasted at the prompt by mistake is not kept in the
history file, and clear the clipboard once the key is entered. A `--confirm-backup`
value that holds a run of 64 hex digits (the shape of a key) is refused before
anything runs, with exit 2, and is never printed; a shorter run of a key pasted there
by mistake is not caught, so do not paste the clipboard into a flag.

```sh
railway ssh --environment preview --service gogocash-api-preview
# inside the container:
unset HISTFILE
cd /app/apps/api
read -rs MYCASHBACK_BUYER_ID_HASH_KEY && export MYCASHBACK_BUYER_ID_HASH_KEY   # paste the key, press Enter
# clear the clipboard now: the key is still on it, and the next command takes pasted values
node -r ./scripts/register-swc-runtime.cjs scripts/migrate-mycashback-buyer-id-hash.ts --apply --database=test --confirm-target=<hosts>/test --confirm-environment=preview --confirm-backup=<your backup reference> --confirm-key-check=<the key check value> --max-batches=1
unset MYCASHBACK_BUYER_ID_HASH_KEY
```

**Step 1, one batch.** Moves the first group of buyers only (`--batch-size`, default
1,000, so up to 1,000 buyers with conversions). Check the report: `join.after` equals
`join.before`, `ok` is true, `key_check` is the value you wrote down, and `complete` is
false because it stopped on purpose.

Then check one buyer by hand, with one statement that prints a count and nothing else:
never a bare `find()` (an unprojected read prints neighbouring rows with names and
phones), and never a hashed id for you to read and type back (a hash is pseudonymous
personal data, and the terminal and the shell history would keep it). In a Mongo shell
connected to this database:

```js
// the first hashed conversion, and how many rows carry its value: a number, no id
db.conversions.aggregate([
  { $match: { aff_sub1: /^tmn\.\d{32}$/ } },
  { $limit: 1 },
  { $lookup: { from: 'usermycashbacks', localField: 'aff_sub1', foreignField: 'buyerId', as: 'r' } },
  { $project: { _id: 0, rows: { $size: '$r' } } },
])
```

It prints `[ { rows: 1 } ]`. A buyer with a row and conversions carries the same `tmn.` and
32 digits in both. If it prints `rows: 0`, that conversion's buyer has no row of its own
(the run hashes such a conversion too): that alone is not a break, so read `join.after`
in the report.

**Step 2, the rest.** The same command without `--max-batches`, with the same
`--confirm-key-check`: a different key is refused before anything is written. A run that
a failure stopped (a timeout, a dropped connection) is finished by running it again: the
plain ids that remain are the only ones it touches. A run that stopped with a recent plain
conversion left behind is the exception: wait for the quiet window and run it again (see
"The quiet window guards the changeover").
For production use `--environment production --service gogocash-api`, the database you
verified and `--confirm-environment=production`. **Time the production dry run first:**
preview holds 27 MB, so it cannot say how long the scans over 1.4 million rows take. Each
scan is capped by `--scan-timeout-sec` (default 600).

## After the run

1. **The dry run again:** `would_rewrite` is all zero, `before.usermycashbacks.plain`,
   `before.conversions.plain_rows` and the two `raw_` counts are 0, and `ok` is true.
   `tmn_other`, `tmn_other_rows` and the quarantine count are as they were: this script
   does not rewrite those.
2. **The Minimise dry run:** `eligible_buyer_id_carries_phone` falls to 0 for the
   phone-shaped ids, because a hashed id is not counted as carrying a phone. It does not
   count `tmn_other` ids, so read that number from this script's report.
3. **The join is the same:** the `join.before` of that dry run equals the `join.after` the
   apply printed, and `matched` is not lower.
4. **Make a new legacy reward plan** if one was made before the run.
5. **Restore the Mongo log settings** you wrote down, and record any copy the log holds.

## What changes for people

- **Searching by phone stops finding MyCashBack buyers by their id.** The head-office
  MyCashback users directory matches `buyerId` by substring, and the Conversions list's
  User ID search (the redesign's default key) matches `aff_sub1` by substring: a phone no
  longer finds a row or a conversion that way (a row that keeps its `phoneNumber` or
  `email` is still found by those). A short digit string can now match a hash by chance,
  so in those two places a search for a few digits may list unrelated rows. The
  Transactions list behaves differently: it matches `aff_sub1` by substring only for a
  value that does not hold 24 hexadecimal characters in a row (`AFF_SUB_NAMES_A_MEMBER`),
  and a hash holds 32 digits, so after the run Transactions finds no MyCashBack
  conversion by part of a phone or by the whole hashed id. Fixing the first two means
  hashing the typed phone before it is matched, which needs the key at runtime: a separate
  change and the founder's credential step.
- **Admin screens and a member's data export show the hashed id** in place of the old one.
  The Transactions detail returns the whole stored conversion, `raw` included, and the
  held-conversions list selects `raw`: both show the hash there too, now that the raw
  copies are rewritten.
- **A conversion that still arrives with the plain id will not join its hashed row,** and
  carries the phone into `conversions` again. That is what the quiet window guards
  against, and why the ingest may need to hash at the boundary.
- **Backups and the 28 July archive still hold the plain ids.** See "Copies of the plain
  id".

## If something looks wrong

Stop. The script cannot undo itself, and it records no list of what it changed, by design:
it prints no id. The way back is the backup you named in `--confirm-backup`: restore the
`usermycashbacks` and `conversions` collections into a scratch database and copy
`buyerId`, `aff_sub1`, `raw.aff_sub1`, `raw.aff_sub`, `lifecycle_payload_hash` and
`lifecycle_ordering_key` back onto the same `_id` for the documents you need back, and
no others. Put the two lifecycle fields back with `aff_sub1`: the stored hash covers the
owner, so a row with the old id and the new hash (or the other way round) reads as a new
version at the next re-pull. There is no tool for this. Practise it on preview
before production.

**A run with the wrong key is refused, not silently accepted.** An apply must be given the
key check value of the key it uses, so a second step with another key stops before it
writes. If a wrong key was used anyway (the value was copied from the wrong run), restore
both collections from the backup and run again with the right one. That is why the key is
read from the password manager and not typed from memory, why the value is written down
from the first run, and why a dry run on preview comes first.

## Flags

The Minimise script's flags, read the same way: `--dry-run` (the default; it beats
`--apply`), `--apply`, `--database`, `--confirm-target`, `--confirm-environment`,
`--confirm-backup`, `--batch-size` (1 to 5,000), `--sleep-ms`, `--max-batches` and
`--scan-timeout-sec`. This script adds `--quiet-days` (0 to 365, default 35) and
`--confirm-key-check` (the 8 hex digits a run printed for the key; an apply needs it).
`--help` prints them. A dry run is never given a way to write. The script reads only the
real environment: a `.env` in the working directory is not loaded (the Minimise script,
run on its own, still loads one).
