# Legacy MyCashBack rows (`usermycashbacks`): retention record

**Controller:** GOGO HOLDING Limited Partnership, registration `0323568000161`
**Status:** working draft for the founder and counsel. Not adopted.
**Decision recorded:** "Minimise", founder, 1 Nov 2026; seven more fields added, and the `buyerId` approach chosen, founder, 13 Nov 2026 (#2229)
**First drafted:** 13 Nov 2026, by engineering, from #2229
**Next review:** after the production run, and on any trigger in section 7.

This is the written retention record the 1 Nov ready check on #2229 asks for:
which rows are kept, why, and until when, including backups and the 28 July
archive. It is not legal advice. Every fact below is sourced to the repository
or to a comment on #2229. Where the answer is a policy or legal call, the
engineering draft stops and leaves a `‹‹…››` marker for the founder or counsel,
as in the [section 41 assessment](pdpa-section-41-dpo-assessment.md). The
script this record describes is run as in the
[runbook](../../runbooks/usermycashbacks-minimise.md).

## 1. The decision

On 1 Nov 2026 the founder chose **Minimise** for the legacy MyCashBack rows:
keep the rows that are linked or still hold money, with a written end date;
strip name, phone, email, birth date, address and photo from every other row;
empty the old withdrawal password on every row.

On 13 Nov 2026 the founder decided, as engineering recommended on #2229, to add
seven fields to the strip: `facebookIdentity`, `instagramIdentity`,
`twitterIdentity`, `lineIdentity`, `gender`, `note` and `bannedNote`. He also
confirmed that "address" means street, city and postcode, and chose to replace
`buyerId` and `conversions.aff_sub1` with a keyed hash, applied the same way to
both so the reward join keeps working, in a separate reviewed migration.
`buyerToken` is decided separately.

## 2. Facts

| Fact | Value | Source |
| --- | --- | --- |
| Legacy rows in the production archive | **1,410,613** | [RECOVERY](../../RECOVERY.md), immutable archive of 2026-07-28 |
| Registered GoGoCash users in that archive | **760** | same |
| Withdrawal rows in that archive | **96** | same |
| Rows linked to a member, rows holding money, withdrawal password formats | not yet measured | the read-only audit (#2415) has no production run recorded on #2229 |

The figure of 1,410,613 is a count from an archive, not from a live query.
Re-measure before quoting it outside the company.

## 3. What is kept, and why

Each row is in exactly one class, tested in this order.

| Class | What stays | Why it stays | Until when |
| --- | --- | --- | --- |
| Linked to a member | the whole row, except the withdrawal password | the link is the only thing that authorises a MyCashBack balance for a member (`apps/api/src/user/mycashback-link.ts`), and that member is a registered data subject with an export and a deletion route | the member's account deletion releases the link; the next run then treats the row as unlinked. ‹‹FOUNDER SET: whether that run is scheduled, and how often›› |
| Named by a withdrawal | the whole row, except the withdrawal password | the withdrawal records money that already moved against this account | ‹‹COUNSEL CONFIRM: the retention period for payout records under Thai tax and commercial law›› |
| Holding money, or a balance that cannot be read | the whole row, except the withdrawal password | the row is the only record of what a former member is owed; deleting it could destroy that record (the "Delete unlinked" option the founder declined) | ‹‹FOUNDER SET: the end date for holding a balance record, and what happens to the money on that date›› |
| Everything else | the row without its personal fields: the account id (`buyerId`, which for a MyCashBack buyer is `tmn.` plus the member's phone number, see section 5), the publisher, the zero balance, flags, counters and timestamps, plus `buyerToken` (section 5) | no member, no money and no withdrawal remain to give the identity a purpose | ‹‹COUNSEL CONFIRM: whether what remains is still personal data. For a MyCashBack buyer it includes the phone number, inside `buyerId`›› |

## 4. What is removed

| Field | Removed from | Basis |
| --- | --- | --- |
| `firstName`, `lastName` | the last class | the decision: name |
| `phoneNumber` | the last class | the decision: phone |
| `email` | the last class | the decision: email |
| `dateOfBirth` | the last class | the decision: birth date |
| `address`, `city`, `zipCode` | the last class | the decision: address. Engineering read "address" as its three parts, and the founder confirmed that reading on 13 Nov 2026 |
| `pictureProfile` | the last class | the decision: photo |
| `facebookIdentity`, `instagramIdentity`, `twitterIdentity`, `lineIdentity` | the last class | the 13 Nov decision: social handles identify a person |
| `gender` | the last class | the 13 Nov decision: a personal attribute |
| `note`, `bannedNote` | the last class | the 13 Nov decision: free text that may name the person |
| `withdrawalPassword` | every row | the decision: empty on every row |

`updatedAt` is not written, so the last-activity dates the audit reports stay
true.

## 5. Personal data the script leaves untouched

These two are in the schema and are **left untouched** by the script. Each
report names them. The first, `buyerId`, matters most and is not like the other.
The strip list, the cleared-on-every-row list and the open list are pinned as
literals in the spec, together with the founder's own list written out again
beside the query pins, so a change to any of them is a visible edit.

| Field | What it is | Engineering recommendation |
| --- | --- | --- |
| `buyerId` | for a MyCashBack buyer, `tmn.` plus the member's **phone number** (`apps/api/src/admin/transactions/transactions.service.ts`, #5341). The reward reconciler joins conversions on it (`conversions.aff_sub1` holds the same value, `apps/api/src/tasks/legacy-reward-reconciliation.ts`), so it cannot simply be stripped | decided by the founder on 13 Nov 2026: replace it with a keyed hash, applied the same way to `usermycashbacks.buyerId` and `conversions.aff_sub1`, so the join keeps working, in a separate reviewed migration. Not done by this script. Every dry run counts the eligible rows where the phone is still there (`eligible_buyer_id_carries_phone`) |
| `buyerToken` | a legacy credential-shaped token, shown in admin only as its last 4 characters | decide separately: the schema marks it required, so clearing it needs a schema change |

‹‹FOUNDER DECIDE: `buyerToken`››
Until the `buyerId` migration has run, a stripped row can still carry a phone
number inside `buyerId`.

The script also refuses to apply while a stored field exists that none of these
tables knows. The schema is strict and hides what it does not declare, but the
rows were imported from the legacy app, so the dry run lists any such field by
name and count before anything is written. That census has limits: it reads
field names only, one level down for `balance` entries, `metadata` and `flags`;
it does not look inside a field the tables know; it does not flag `metadata` or
`flags` stored as a list, and cannot see a duplicated key; and a name that looks
like a value (a run of 16 or more hex digits, a run of 9 or more digits, or
longer than a field name is) is counted under one fixed label and never printed,
which is a heuristic: a short identifier-shaped key is still shown.

## 6. Where copies still exist

Minimising the live rows does not reach any of these.

| Copy | Holds | Source | Ends |
| --- | --- | --- | --- |
| Live production database | the minimised rows, after the run | [RECOVERY](../../RECOVERY.md) | not applicable |
| The immutable archive of 2026-07-28 | all 1,410,613 rows with full identities | [RECOVERY](../../RECOVERY.md) | ‹‹FOUNDER SET: the date it is deleted, or the reason it must stay. It is immutable, so it cannot be minimised in place›› |
| The backup taken for the minimise run | full identities as of the day of the run | the [runbook](../../runbooks/usermycashbacks-minimise.md) | ‹‹FOUNDER SET: a delete-by date, kept short, once the post-run audit passes›› |
| Image files named by `pictureProfile` | the photo itself, if the legacy app stored one at the address the field held. The script unsets the field, which removes the reference and not the file | the schema (`apps/api/src/user/schemas/user-my-cashback.schema.ts`); nothing in the repository says where the legacy app kept its images | ‹‹FOUNDER CONFIRM: where the legacy profile images live, whether they can be deleted, and by whom. Until then the photos remain, with no row that points at them›› |
| `conversions.aff_sub1`, in the live database | the same `tmn.<phone>` as a MyCashBack buyer's `buyerId`, on every conversion made through that buyer | `apps/api/src/tasks/legacy-reward-reconciliation.ts` ("`aff_sub1` on a MyCashback purchase is the FULL `buyerId`"), `apps/api/src/admin/transactions/transactions.service.ts` | decided on 13 Nov 2026: pseudonymised with `buyerId`, in a separate reviewed migration. Minimising `usermycashbacks` does not touch it, so until that migration has run it is unchanged |
| The offsite backups (`mongo-backup` to R2) | the whole database, every day | `scripts/backup/mongo-r2-backup.sh` | the job prunes only when `BACKUP_RETENTION_DAYS` is set, and its header says to keep it unset by default. ‹‹FOUNDER CONFIRM: whether it is set on production, and to what. Identities age out of these only when the oldest backup does›› |
| The Atlas rollback copy | the database before the Railway cutover | [RECOVERY](../../RECOVERY.md): "retained at least 7 days after cutover" | ‹‹FOUNDER CONFIRM: that it no longer exists››. If it does, it is a copy with full identities |

## 7. Consequences and open questions

- **Admin claims by phone or email stop working for stripped rows.** The
  member's own claim is closed (`apps/api/src/user/mycashback-claim.service.ts`
  refuses every new link). The live path is the head-office admin claim, which
  looks a legacy account up by phone or email contact
  (`apps/api/src/admin/mycashback-claim/admin-mycashback-claim.service.ts`). A
  former member who never linked, and whose account holds nothing, can no longer
  be matched that way. Rows that hold money keep both, so a claim on money still
  works.
- **The phone is still findable through `buyerId`, and easily.** Any head-office
  admin with the viewer role who types part of the number into the MyCashback
  users directory (`/admin/list-mycashback-users`, `apps/api/src/admin/admin.controller.ts`)
  gets every row whose `buyerId` contains it, with `buyerId` shown in full: the
  search is a case-insensitive substring match (`apps/api/src/admin/admin.service.ts`),
  and it needs no exact id and no balance. The same number is in
  `conversions.aff_sub1`, which the Transactions search matches by phone digits.
  (The stranded-balance list does not show a stripped row: it lists only funded
  accounts.) The founder has decided to pseudonymise it (section 5); until that
  migration has run this is true.
- **The section 41 question is not settled by the strip.** The
  [assessment](pdpa-section-41-dpo-assessment.md) names these rows as the one
  fact that could change its answer. After the run, the rows that still carry
  identity are the linked ones and the ones holding money, and a stripped
  MyCashBack row still carries its phone inside `buyerId` until the migration
  that pseudonymises it has run.
  ‹‹COUNSEL CONFIRM: whether stripped rows, which keep an account id that is a
  phone number for MyCashBack buyers, still count toward the 100,000 threshold,
  and the same for the rows that keep their identity››
- **Rights for people who never linked.** A person in the last class has no
  identifier to act on, but the account id remains and, for a MyCashBack buyer,
  is their phone number. ‹‹COUNSEL CONFIRM: whether that needs a route or a
  documented reason there is none››

Review again on: the production run; counsel's answer on section 41; a change to
the decision's field list; any copy in section 6 found to exist beyond its end
date.

## 8. Change log

| Date | Change | By |
| --- | --- | --- |
| 2026-11-13 | First draft, from the 1 Nov decision, the schema and the script. Engineering has filled the facts; every `‹‹…››` is open. | Engineering, from #2229 |
| 2026-11-13 | Corrected after an independent review of the script. The first draft called `buyerId` "the account id" and said the phone was gone from a stripped row. For a MyCashBack buyer `buyerId` is `tmn.` plus the phone, so it is now an open decision (section 5) with a copy in `conversions.aff_sub1` (section 6). The member claim was also named as the live lookup; it is closed, and the admin claim is the live one. | Engineering, from #2229 |
| 2026-11-13 | Corrected after a second review. A stripped row is found through the head-office MyCashback users directory by any part of the phone, not through the stranded-balance list, which never shows it (section 7). Added the photo files that `pictureProfile` pointed at (section 6), the limits of the stored-field census (section 5) and the lists the spec pins. | Engineering, from #2229 |
| 2026-11-13 | After a third review: the census limits in section 5 now match the runbook, including the new rule that hides a name holding nine or more digits. | Engineering, from #2229 |
| 2026-11-13 | The founder's decisions of 13 Nov recorded: the seven fields are removed from the last class (section 4), "address" is confirmed as three parts, `buyerId` and `conversions.aff_sub1` are to be replaced with a keyed hash in a separate migration (sections 5 and 6), and `buyerToken` stays open. Every other `‹‹…››` is still open. | Engineering, from #2229 |
