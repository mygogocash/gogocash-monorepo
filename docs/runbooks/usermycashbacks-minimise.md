# Minimise the legacy MyCashBack rows (#2229)

The founder decided "Minimise" on 1 Nov 2026, and on 13 Nov 2026 he added seven
personal fields to it (#2229). This is how the script that carries it out is
run. The script is
[`apps/api/scripts/minimise-usermycashbacks.ts`](../../apps/api/scripts/minimise-usermycashbacks.ts).
It does not run itself. It defaults to a dry run, and a dry run prints counts
only.

**A strip cannot be undone from the database.** The only way back is the
backup. Running it on production is the founder's go, after a backup.

## What it does

Each row of `usermycashbacks` lands in exactly one class, tested in this order:

| Class | The test | What happens |
| --- | --- | --- |
| Linked | any `users.mycashback_linked_ids` entry names the row, as an ObjectId or as hex text in any case | kept whole |
| Withdrawal history | any `withdraws.mycashback_id` entry names the row | kept whole |
| Money | the stored `balance` is a list with an entry whose amount is a number other than 0 (a debt counts) | kept whole |
| Unreadable balance | the balance is present but is not a list, or an entry is not an object with a numeric amount (text, null, NaN, a nested list) | kept whole |
| Everything else | none of the above | personal fields removed |

"Kept whole" rows still lose their withdrawal password, because the decision
empties that on every row.

A balance that is missing or null, an empty list, and a list of zero amounts all
hold no money, so such a row is **not** kept for its balance: it falls to the
last class unless a link or a withdrawal keeps it. Only a balance that is
present and cannot be read counts under `kept.unreadable_balance`.

- Removed from every row in the last class: `firstName`, `lastName`,
  `phoneNumber`, `email`, `dateOfBirth`, `address`, `city`, `zipCode` and
  `pictureProfile` (the 1 Nov decision), and `facebookIdentity`,
  `instagramIdentity`, `twitterIdentity`, `lineIdentity`, `gender`, `note` and
  `bannedNote` (the 13 Nov decision). A row whose only personal data is one of
  those seven is stripped too.
- Removed from every row of every class: `withdrawalPassword`.
- Nothing else is written. `updatedAt` is not touched, so the audit's
  last-activity range stays true.
- **Not removed, and not harmless: `buyerId`.** For a MyCashBack buyer it is
  `tmn.` plus the member's phone number
  ([`transactions.service.ts`](../../apps/api/src/admin/transactions/transactions.service.ts),
  #5341), and the reward reconciler joins conversions on it, so it cannot simply
  be stripped. The phone the decision strips from `phoneNumber` therefore
  survives inside `buyerId` on those rows. Every report counts the rows in the
  last class where that happens (`eligible_buyer_id_carries_phone`). On 13 Nov
  the founder decided to replace it with a keyed hash, applied the same way to
  `conversions.aff_sub1` so the join keeps working, in a separate reviewed
  migration. This script does not do that, and leaves `buyerId` as it is; see the
  [retention record](../legal/thai-alignment/usermycashbacks-retention-record.md).
- Left untouched on purpose: `buyerId` (above) and `buyerToken`. The schema
  requires `buyerToken`, so clearing it is its own decision. Every report names
  both as `open_left_untouched`.

## What protects the rows it must not touch

- **Apply is hard to reach.** Without `--apply` it is a dry run, and
  `--dry-run` beats `--apply`. Apply needs `--confirm-target=<hosts>/<database>`
  (as the dry run prints it, with the database name where it prints
  `(driver default)`, which on preview makes it `<hosts>/test`),
  `--confirm-environment=<name>` (it must
  equal the container's `RAILWAY_ENVIRONMENT_NAME`, so a command typed for
  preview cannot run on production just because both databases carry one name)
  and `--confirm-backup=<your reference>`. Any refusal happens before a
  connection is opened, and a dry run is never given a way to write.
- **It stops when it cannot prove what is linked or what is stored.**
  - Before any row is read, a link or withdrawal reference that is not an
    account id, or a row whose `_id` is not an ObjectId, stops a dry run and an
    apply alike, with nothing written (exit 3): everything after it depends on
    those sets. A null entry names no row and is skipped and counted
    (`ignored_null_entries`).
  - The same kind of entry that shows up **during** a run (a link written
    mid-run that cannot be read) stops it there. Nothing more is written, the
    batches before it stay written and complete, and their counts are not
    printed: the message is all the run prints, so use the audit to see what was
    done.
  - A stored field that the field table does not know stops an apply with
    nothing written. A dry run reports it and carries on, so the founder sees it
    beside every other count.
- **A read that fails part way returns what was done.** A timeout or a dropped
  connection after some batches gives the report so far, with `complete: false`,
  exit 3 and a problem such as `stopped after 3 finished batches by
  MongoServerError MaxTimeMSExpired`. Every finished batch is complete; the next
  one may be partly written, and a second run is safe. If the cause was a
  timeout or a dropped connection, run again. Otherwise fix it first, because
  the same failure will come back. The message carries the error's name and code
  only, never the driver's text.
- **Links are read again for every batch, and once more just before each
  write**, so a member who links while the run is going is spared. A link
  written in the one round trip between that last look and the write is not
  caught before it. The check after the run reports it, and the only repair is
  the backup, so hold every link writer still for the run (next section).
- **Mongo checks the balance again at write time.** A balance that turned
  positive after the read still cannot be stripped. The report counts such rows
  as `write_guard_rejected`, and the run exits 3 so someone looks. The same
  count would appear for a balance stored in the deprecated BSON `undefined`
  type: an independent review's probe found the driver reads it as empty while
  the guard's `$type` check refuses it. No such row is known to exist. The
  message would then name the wrong cause, so look at the rows before you assume
  a race. Such a row is left as it was.
- **A stored list is never read as blank.** A value stored as a list beside an
  empty string is still a value, for the strip and for the password.
- **Counts only.** No value, no id and no password is printed or logged. A
  stored field name that is not a plain identifier, or that looks like an id or a
  phone number (a run of 16 or more hex digits, or of 9 or more digits), is
  counted under one fixed label and never shown, because a key can itself be a
  value. That test is a heuristic: a short identifier-shaped key is still shown
  by name, and every stored name reaches the script's memory on its way to being
  counted. Rows are read as `_id` and `balance` and nothing else.
- **After a complete apply it checks itself**: no withdrawal password may
  remain, and the number of linked rows with no personal data may not rise. If
  a check cannot run (a timeout on the full scan), the report is still printed,
  the run exits 3 and says which check, and the audit is the way to finish it.

## Hold every link writer still for the run

A link is created in more than one place. Each of these is how to hold it:

| Writer | Where | How to hold it |
| --- | --- | --- |
| The admin MyCashback claim | head-office approvers with `withdraw:approve`, `POST /admin/mycashback-claim/request` and `/verify` | **It has no switch.** Ask the approvers not to use it for the run. |
| The admin ownership decision, and `scripts/adjudicate-mycashback-link.ts --apply` | `writeAdjudicatedLink`, `apps/api/src/user/mycashback-link-subject.ts` | It writes only when `MYCASHBACK_ADJUDICATION_ENABLED` is exactly `true`. Check it is not set to `true` on the API service, and run no adjudication script. |
| `scripts/backfill-mycashback-links.ts --apply` | | Product-disabled: it fails before it connects. Nothing to hold. |
| `scripts/resolve-mycashback-link-gaps.ts --apply` | | Product-disabled in the same way: its gate runs before it connects. Nothing to hold. |
| The member's own claim | `mycashback-claim.service.ts` | Closed: it refuses every new link. Nothing to hold. |

Only one run at a time. Two applies at once stay idempotent, but each reports
the other's strips as `write_guard_rejected` and exits 3.

## Before you start

All of these, in order:

1. **The audit counts are on #2229.** Run the audit and post the counts only:
   `node -r ./scripts/register-swc-runtime.cjs scripts/audit-usermycashbacks-governance.ts --json`.
2. **The script is in the container.** It arrives with the deploy of this
   change to that environment. Check with `ls scripts/minimise-usermycashbacks.ts`
   in the container before the dry run.
3. **The link index exists.** The link read is hinted to the unique index on
   `users.mycashback_linked_ids` (`uniq_user_mycashback_linked_id`), so it fails
   loudly if that index is missing instead of scanning every user. It is created
   by `migrate:mycashback-link-index`. **Check the exact name in the target
   environment** (`db.users.getIndexes()` in `mongosh` must list
   `uniq_user_mycashback_linked_id`): the migration reports `ready` for any index
   with the same key, uniqueness and partial filter, whatever its name, and a
   hint to a name that is not there stops the run in its first batch.
   [`mongo-index-baseline.md`](../mongo-index-baseline.md) lists the name for
   production; preview is not recorded there.
4. **Every link writer is held still** (the table above), **and only one run is
   going.**
5. **The founder's go** for the environment. Preview first, always.
6. **A backup you can restore**, taken on the day of the run. Either a
   `mongodump` from the Mongo container (see "Database" in
   [RECOVERY](../RECOVERY.md)) or a finished `mongo-backup` run to R2
   ([`scripts/backup/mongo-r2-backup.sh`](../../scripts/backup/mongo-r2-backup.sh)).
   Write down its reference. You type it into `--confirm-backup`.

## The dry run, on preview first

The database is private to Railway, so run it in the API container. `railway
ssh` re-parses its arguments: pass the whole command as one quoted argument.
Preview has its own API service, `gogocash-api-preview`
([`railway-preview-service-split.md`](../railway-preview-service-split.md));
production's is `gogocash-api`.

```sh
railway ssh --environment preview --service gogocash-api-preview -- 'cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/minimise-usermycashbacks.ts'
```

**The database name.** Preview's `MONGO_URI` carries no database path, and its
database is named `test`
([`environments.md`](../../knowledge/delivery/environments.md)). The dry run
therefore prints `<host>/(driver default)`, and to apply you name the database
with `--database=test`. Do not edit the URI: appending `/gogocash` points the
run at a near-empty database, and a rehearsal there reports almost nothing.
**Production's database is probably `gogocash`, and is not certain.**
[`mongo-index-baseline.md`](../mongo-index-baseline.md) records two production
runs, on 2026-09-11 and 2026-10-28, against
`mongodb.railway.internal:27017/gogocash`, but `environments.md` says the name
has not been verified. Before the production run, run the dry run there, read
the label it prints, check the name in the Mongo container (`show dbs` in
`mongosh`, see "Database" in [RECOVERY](../RECOVERY.md)), and check that
`scanned` is about the 1.4 million the 2026-07-28 archive recorded. If the label
says `(driver default)`, pass `--database=<the name you found>`.

It prints the mode and the target, one progress line every 20 batches, then a
JSON report. Read it like this:

| Field | Meaning |
| --- | --- |
| `batches`, `complete`, `ok` | batches finished; `complete` is false when the run stopped early (`--max-batches`, or a failure); `ok` is true only when there is no problem |
| `scanned` | rows read and classified |
| `kept.linked`, `kept.withdraw_history`, `kept.money`, `kept.unreadable_balance` | rows kept, each counted once under the first class that applies; with `eligible` they add up to `scanned` |
| `eligible` | rows in the last class |
| `eligible_with_identity` | of those, the rows that still carry a personal value: what apply would change |
| `eligible_buyer_id_carries_phone` | of the eligible rows, those whose `buyerId` is `tmn.` and digits: the phone that survives the strip |
| `withdrawal_password.non_empty_seen` | rows with a withdrawal password: what apply would empty |
| `undeclared_fields` | stored field names the field table does not know, with counts. Empty on a clean run |
| `ignored_null_entries` | null link or reference entries skipped: they name no row |
| `linked_rows` | accounts that are linked |
| `problems` | empty on a clean run |

Exit code 0 is clean. 2 is a usage error. 3 is "stopped, a check failed, or a
read failed part way, read the message and the report": nothing unprovable was
acted on. 1 is an unexpected failure with the URI and credentials redacted.

- **Stop if `undeclared_fields` is not empty.** The schema is strict and hides
  what it does not declare, but the rows were imported from the legacy app. A
  stored field the table does not know could be personal data the script would
  not remove, or money it would not see. Decide each one, add it to the table in
  a reviewed change, then run again. Apply refuses while one exists.
- **Do not go on if `kept.unreadable_balance` is not what you expect.** Those
  rows are kept because their balance could not be read, and each one is worth a
  look.
- **What the census does not do.** It lists stored field names, one level down
  for `balance` entries, `metadata` and `flags`. It does not look inside a field
  the table knows, does not flag `metadata` or `flags` stored as a list, and
  cannot see a duplicated key. A count under
  `(a name that is not a plain identifier)` means some key looks like a value (a
  phone number, an email, an id), which is worth a look in the collection.
- **If the links or references read, the rows check, the census or the final
  recount stops with `MaxTimeMSExpired`,** run again with a larger
  `--scan-timeout-sec`. They are the reads over the whole collection and are
  capped at 600 seconds each by default. A `MaxTimeMSExpired` in the message
  `stopped after N finished batches` is a different read, of one batch, capped
  at 120 seconds: lower `--batch-size`, because `--scan-timeout-sec` does not
  change it.
- **If the census fails with an error about a size limit rather than a
  timeout,** the collection may hold a very large number of distinct stored
  field names. That is itself the finding: look at the collection before running
  again.

## Apply, in two steps

Apply only after the dry run on this environment looks right and the backup
exists. Type the target as the dry run printed it, with the database name where
it printed `(driver default)` (on preview, `<hosts>/test`).

**Step 1, one batch.** Strips the first 1,000 rows only. Check the report, then
check a few rows by hand.

```sh
railway ssh --environment preview --service gogocash-api-preview -- 'cd /app/apps/api && node -r ./scripts/register-swc-runtime.cjs scripts/minimise-usermycashbacks.ts --apply --database=test --confirm-target=<hosts>/test --confirm-environment=preview --confirm-backup=<your backup reference> --max-batches=1'
```

For production use `--environment production --service gogocash-api`, the
database you verified, and `--confirm-environment=production`.

**Step 2, the rest.** Drop `--max-batches`. It starts from the beginning, skips
nothing it should not, and finds the first batch already done.

It is safe to stop and run again at any point: every batch is independent, a
stop in the middle leaves the earlier batches written (each one complete and
safe), and a second run changes nothing that is already done. A full run reads
about 1.4 million rows in batches of 1,000 with a 25 ms pause (`--batch-size`,
`--sleep-ms`). How long that takes is not measured, and preview cannot measure
it: its database is 27 MB across 108 collections (`environments.md`). The reads
over the whole collection have never run at scale. Time the production dry run,
which only reads, and read how long it took before any apply. Run it off-peak.

## After the run

1. The report says `complete: true`, `ok: true`, `withdrawal_password.non_empty_after: 0`
   and `identity_stripped` close to `eligible_with_identity`.
2. Run the audit again. Its withdrawal password distribution must show every
   row under `nullOrEmpty` and none under the other three: that is the card's
   own acceptance line.
3. Post the counts on #2229, including `eligible_buyer_id_carries_phone`.
   Counts only, no values.

## When a run stops on a link or a reference it cannot read

A single entry such as `mycashback_linked_ids: ['']` or a withdrawal naming a
number stops every run, on purpose: the script will not guess what it meant. (A
null does not stop it: it names no row, and is skipped and counted.) The message
gives a count and no id. To find the documents, run these in
`mongosh` in the Mongo container. A spec runs these exact filters on a real
server.

```js
// users whose list holds something that is not an ObjectId
// (a link written as hex text is legal, and is listed too)
db.users.find({ mycashback_linked_ids: { $elemMatch: { $not: { $type: 'objectId' } } } }, { mycashback_linked_ids: 1 })

// a link written as one bare value instead of a list
db.users.find({ mycashback_linked_ids: { $exists: true, $not: { $type: 'array' }, $ne: null } }, { mycashback_linked_ids: 1 })

// withdrawals naming something that is not an ObjectId
db.withdraws.find({ mycashback_id: { $elemMatch: { $not: { $type: 'objectId' } } } }, { mycashback_id: 1 })
```

Fix the entry, or ask for a decision. Do not clear a link to get past the stop:
a link is what authorises a balance.

## If something looks wrong

Stop. The script cannot undo itself, and it records no list of the rows it
changed, by design: it prints no id. The way back is the backup you named in
`--confirm-backup`. Restore the backup's `usermycashbacks` collection into a
scratch database, then copy the fields in the report's `fields.stripped` back
onto the same `_id` in the live database, for the rows you need back and no
others. **Never copy `withdrawalPassword` back:** the decision empties it for
good, and restoring it undoes the decision. There is no tool for any of this.
Practise it on preview before production, so the first time is not the real one.

## Consequences to accept

- **A stripped row can no longer be found by phone or email in the admin
  MyCashback claim.** That claim, head office only, looks an account up by phone
  or email contact
  ([`admin-mycashback-claim.service.ts`](../../apps/api/src/admin/mycashback-claim/admin-mycashback-claim.service.ts)).
  The member's own claim is closed
  ([`mycashback-claim.service.ts`](../../apps/api/src/user/mycashback-claim.service.ts)
  refuses every new link), so this is the one live path. A former member who
  never linked, and whose account holds nothing, can no longer be matched. Rows
  that hold money keep both, so a claim on money still works.
- **The phone survives in `buyerId` on `tmn.` rows, and is easy to find.** The
  count is in the report. A viewer-role admin who types any part of the phone
  into the head-office MyCashback users directory (`/admin/list-mycashback-users`)
  gets the row, because that search matches `buyerId` by substring and returns
  it. The same number is in `conversions.aff_sub1`, which the Transactions
  search matches by phone digits. (The stranded-balance list does not show a
  stripped row: it lists only funded accounts.) The founder has decided to
  pseudonymise it in a separate migration (above); until that has run this stays
  true.
- **Backups and the 28 July archive still hold the data.** The immutable
  2026-07-28 archive and the backup taken for this run contain the full
  identities, and `conversions.aff_sub1` holds the same `tmn.<phone>` ids. The
  retention record names each copy and leaves its end date for the founder.
- **A later deletion needs a later run.** A member who deletes their account
  releases their links, so their rows become unlinked and are stripped by the
  next run. This is not scheduled.
