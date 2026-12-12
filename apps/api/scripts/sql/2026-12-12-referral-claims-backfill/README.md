# Referral claim backfill (#9098)

From the move to PostgreSQL on 10 Dec 2026 until #9111 reached production, a
friend who answered "Who invited you?" had their inviter credited, but the
PostgreSQL adapter wrote no approved claim row for that credit. #9111 writes
the row for every credit from now on. These two files add the rows the earlier
credits left out.

| File          | What it does                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------- |
| `dry-run.sql` | Read only. One `SELECT` that prints counts and two times, never a member id.                                      |
| `apply.sql`   | Writes. One statement, so one transaction: adds exactly the rows the dry run counts as `rows_to_add`, or nothing. |

The header of each file explains how a credit is found and what every column
holds.

## Procedure

1. **Wait for #9111 in production.** `git merge-base --is-ancestor c39ee9496e origin/production`
   must succeed. Credits made before that still leave no row, so an apply run
   earlier misses them; if it ran earlier, run steps 2 to 5 again afterwards.
2. **Dry run.** Run `dry-run.sql` and note `rows_to_add`.
3. **The founder's go** to apply that count.
4. **Apply.** In a local copy of `apply.sql`, set
   `expected_rows CONSTANT integer := <rows_to_add>;` and run the whole file
   as one statement (`psql -v ON_ERROR_STOP=1 -f apply.sql`, or pasted into the
   Neon SQL editor). Do not commit the edited copy. The statement refuses, and
   writes nothing, when the count is not set or when it finds a different
   number of rows than the dry run did (a member answered in between): run the
   dry run again and use its new count. Keep the `created_at` its closing
   notice prints: an undo needs it (below).
5. **Dry run again.** `rows_to_add` must be 0, and `already_recorded` must have
   grown by the number of rows added. A second apply adds nothing.

A run that starts while another holds its lock waits for it, then finds nothing
to add and refuses.

## What changes

Only `referralclaims` gains rows: one approved, automatic `friend_named` row
per friend, with the columns #9111's adapter writes. No other table changes and
no existing row changes.

Each run stamps all its rows with one `created_at`, the run's own time to the
microsecond, and its closing notice prints that time in UTC. To undo a run,
delete only the rows that carry it (the `DELETE` below).

If the notice was not kept, the `SELECT` below finds the time. A credit's own
row is written in the same request as the credit, so its `created_at` is
within moments of its `decided_at`. A backfilled row keeps the `decided_at` of
a credit made before #9111, so its `created_at` is much later. The run is the
newest time whose `rows_added` equals the count the apply added:

```sql
SELECT created_at, count(*) AS rows_added
FROM public.referralclaims
WHERE decided_by = 'auto' AND evidence = 'friend_named' AND named_by IS NULL
  AND created_at > decided_at + interval '1 minute'
GROUP BY created_at
ORDER BY created_at DESC
LIMIT 3;

DELETE FROM public.referralclaims
WHERE decided_by = 'auto' AND evidence = 'friend_named' AND named_by IS NULL
  AND created_at = '<the run''s created_at>';
```

The rows change no payment (below), so an undo only restores the old record.

## No payment changes

Every reader of `referralclaims` was checked:

| Reader                                                                                      | Effect of the new rows                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Join points check (`attributionRestsOnInviterWord`, from the quest awards and phone rescue) | None. It answers "only the inviter's word" only when every approved row is automatic without join points evidence. No row and a `friend_named` row both answer no. |
| The inviter's list of reports (`findReferralClaimsByInviter`)                               | None. It lists rows named by email, phone or member id; these rows name no method.                                                                                 |
| Pending claims of a friend (`findPendingReferralClaimsForClaimant`)                         | None. It reads pending rows only.                                                                                                                                  |
| Admin referral claims list and count                                                        | The rows appear among approved claims, as the ones #9111 writes do.                                                                                                |
| Admin settle                                                                                | None. It decides pending rows only, so an approved row cannot be decided again.                                                                                    |

The files touch no users, quest outbox, points, wallet, withdrawal or bonus
rows; `apps/api/src/point/**` never reads `referralclaims`. The inviter was
already credited (`users.referred_by`) and the join points receipt was already
queued when each friend answered, so cash and points stay exactly as they are.

## Proof

`apps/api/src/user/referral-claims-backfill.postgres.spec.ts` runs both files,
exactly as they ship, on a PostgreSQL 19 server, against rows the real adapter
wrote: answers from every question source, credits with the claim row removed,
an answer at the first instant of 10 Dec in Bangkok time, and each case that
must not be added (a credit #9111 already recorded, an inviter changed since, a
refused answer, a receipt more than a minute after its answer, an answer a
millisecond before 10 Dec, a receipt with no answer, an unknown code and a code
typed at sign-up). It checks the counts, the refusals, that the added rows
equal the adapter's rows column for column, that nothing else changes, that a
second and a concurrent run add nothing, that the readers above read the same,
and that every session time zone gives the same counts.
