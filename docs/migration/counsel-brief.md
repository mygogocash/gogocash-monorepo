# Counsel brief: the migration's open PDPA questions (#3034)

The Mongo → PlanetScale Postgres 18 migration ([zero-loss plan](./zero-loss-plan.md),
read through [Amendment A1](./approved-program.md#amendment-a1)) cannot copy
production-derived data into a new processor until the questions below have
answers. On 6 Oct 2026 the founder decided not to consult legal counsel on the
privacy notice: he supplies the G1 privacy-notice facts and publishes the
revision himself. Plan [§2.0](./zero-loss-plan.md#20-executors) still lists
counsel for dispositions of national IDs, legacy credentials and the 1.41M
legacy rows. This page puts every open question in one place, each with the
decision it belongs to, the plan's default, the evidence, what it blocks and
when the answer is needed.

It is a brief, not legal advice, and it holds no values: field paths, counts,
plan sections and issue numbers only. Store names, hostnames, bucket names,
account ids and anything about a person stay in the private risk register.

The agent drafted this page. G1 privacy-notice facts (questions 3 and 4) are
founder-filled, not sent to counsel. Other questions have not been decided.

## Done when

Issue #3034 is done when counsel is named in plan §2.0 (the `<firm>` and
`<date>` placeholders, filled by the founder in a reviewed PR) and every
question below has a recorded answer or a date for one, in the
[answer log](#answer-log).

## Background for counsel

- **The controller** is the one named in §2 of the live Privacy Notice 3.2
  (effective 5 September 2026), rendered by
  [`currentPrivacyNoticeMarkdown.ts`](../../apps/app/src/legal/currentPrivacyNoticeMarkdown.ts).
  Section and row numbers below are that notice's.
- **What moves.** All application data now in MongoDB on Railway (Singapore),
  about 1.3 GB and 1.49M documents for under 1,000 members
  ([plan §1](./zero-loss-plan.md#1-facts-that-shape-the-plan)), is copied into
  PlanetScale Postgres 18 in AWS Singapore. Both stores run side by side until
  MongoDB is decommissioned, and erasure has to reach both
  ([plan §11](./zero-loss-plan.md#11-pdpa-across-two-stores)).
- **New processors and locations.** PlanetScale (the database; its
  sub-processors are UNVERIFIED), Depot (the CI service whose short-lived
  machines restore database backups for verification), and Cloudflare R2
  buckets for new database backups. The live notice names none of the first
  two, and its R2 row covers only data-export packages. G1 publishes that
  update ([plan §2.1](./zero-loss-plan.md#21-gates); draft:
  [processor and transfer addendum](../legal/thai-alignment/drafts/privacy-notice-migration-processors-addendum.bilingual.md)).
- **The founder's checklist** for publishing it is the
  [G1 checklist](./g1-checklist.md).

## Where the dates come from

Plan [§13](./zero-loss-plan.md#13-effort-sequencing-and-cost) step 2 starts
D0 (the first stage that processes production archives beyond the existing
drill) after G2 and the G1 publication, plus 30 days if notice §20 applies:
"mid-December 2026 at the earliest", itself UNVERIFIED. Working back from that:

| Milestone                                   | Earliest date (proposed)            | Why                                                                                                                    |
| ------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Founder fills G1 privacy-notice facts        | 2026-11-06                          | One week to merge the wording into the complete bilingual notice and publish it through Legal Management              |
| G1 published                                | 2026-11-13                          | Starts the 30-day notice period if §20 applies                                                                         |
| D0 may start                                | 2026-12-14                          | G1 + 30 days, and only once G2 has passed                                                                               |
| D0 exit: decisions 3 and 4 recorded         | 2026-12-25                          | D0 is 2 engineer-weeks at P50, at 1.3 per calendar week (plan §13); D0.5 and full-snapshot D2 follow it                |
| G0-a fingerprint run                        | when the founder records D-0        | G0-a needs only [D-0](./zero-loss-plan.md#d-0), a "Now" decision, and its result can start a 72-hour clock (question 8) |

Every date is a proposal the founder confirms or moves. A later G1 moves every
row after it by the same amount.

## Summary

| #   | Question                                                         | Decision or gate                                                                            | Plan default (recommended)                                                                      | Blocks                                | Answer needed by                                   |
| --- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------- | -------------------------------------------------- |
| 1   | The 1.41M legacy `usermycashbacks` identities                    | [Decision 3](./zero-loss-plan.md#decision-3)                                                | Migrate linked rows and rows inside the notice window; purge or hold the rest                   | The D0 exit, D3                       | D0 exit, 2026-12-25 at the earliest                |
| 2   | D0.5 purges: national IDs, MyCashBack credentials, pre-apply dump | [Decision 4](./zero-loss-plan.md#decision-4)                                                | Purge national IDs before migrating; purge or exclude the credentials; dump deleted ≤ 60 d     | D0.5, full-snapshot D2, D3, D4        | D0 exit, 2026-12-25 at the earliest                |
| 3   | G1 wording, and whether notice §20's 30 days apply               | [G1](./zero-loss-plan.md#21-gates)                                                          | Wait 30 days unless the founder records that §20 does not apply                                 | D0, D3, D4 and any production-derived copy | 2026-11-06                                     |
| 4   | The DPA counterparty if PlanetScale is billed through Cloudflare | [A1.6](./approved-program.md#a16-pdpa), [A1.7](./approved-program.md#a17-open-decision-g3) | None: the founder names it (6 Oct 2026)                                                         | G1, the A1.7 route choice, G3         | 2026-11-06, and before the A1.7 route is chosen   |
| 5   | Retention windows against the 90-day promise                     | [§11.1](./zero-loss-plan.md#111-retention-budget), [decision 5](./zero-loss-plan.md#decision-5) | Every copy gone ≤ 60 d after the purge, or the longer window disclosed in G1                | G1                                    | 2026-11-06                                         |
| 6   | Notice gaps (GoGoTrack, uploads, staff, wallets)                 | [§3.1](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4) | The register's proposed decisions; wording rides the G1 revision                     | G1 wording; signing those register rows | 2026-11-06 for wording; D0 exit for the rows   |
| 7   | The 2026-07-28 archive                                           | [Decision 5](./zero-loss-plan.md#decision-5)                                                | Copy it to separately governed storage or delete it, before the 30-day prune is enabled         | G1 (if kept), the 30-day prune        | 2026-11-06 if it is kept; otherwise the G0-a verdict |
| 8   | The G0 action if G0-a shows a change                             | [G0 action](./zero-loss-plan.md#21-gates)                                                   | Open the notice §17 assessment within 72 h, contain, and block D4                               | G0-a dispatch, D4                     | Before the first G0-a dispatch                     |

## Questions

### 1. The 1.41M legacy `usermycashbacks` identities (decision 3)

**Question.** What may happen to the legacy MyCashBack identities in
`usermycashbacks`? Which rows may be copied into PlanetScale, and what happens
to the rest: purge, an archive-only hold, or migration of all of them? What
does "inside the notice window" mean for these rows: for linked rows, row 14's
five years from the last linked-account transaction or dispute closure; for
rows never linked to a GoGoCash account, which window, if any?

**Plan default.** [Decision 3](./zero-loss-plan.md#decision-3): migrate only
rows that are linked or inside the notice window, and purge or hold the rest.
The [G0 action](./zero-loss-plan.md#21-gates) row requires founder and counsel
to record the disposition (migrate, archive-only or delete) before D3.

**Evidence.**

- 1,410,613 documents with no writer in this repository; the count did not
  change from 2026-07-25 to 2026-07-28
  ([plan §1](./zero-loss-plan.md#1-facts-that-shape-the-plan)). G0-a re-checks
  that it is frozen (question 8).
- Money settles only through `users.mycashback_linked_ids` and
  `withdraws.mycashback_id` (plan §1; the current code lines are in
  [errata 5](./zero-loss-plan.md#errata-2026-10-01)).
- #2229: the rows hold contact identities with no retention bound, account
  deletion releases the link but never touches the row, and a person who never
  linked has no route to exercise access (s.30), erasure (s.33) or
  rectification (s.35).
- Notice §10.6 and §6 row 14 cover members who linked before 2 August 2026.
  Nothing in the notice names unlinked legacy identities.
- #2229 also asks whether unlinked rows count toward the section 41 DPO
  threshold; see the
  [section 41 assessment](../legal/thai-alignment/pdpa-section-41-dpo-assessment.md).

**Blocks.** The D0 exit records the `usermycashbacks` disposition
([plan §3](./zero-loss-plan.md#3-stage-d0-census-and-data-contracts-counts-and-shapes-only--2--3-ew)),
and D3 needs it. Copying rows that should already have been deleted into a new
processor is itself the risk #3034 names.

**Answer needed by.** The D0 exit, 2026-12-25 at the earliest. Earlier is
better: if the answer is "delete", the purge runs in MongoDB first and every
later archive is smaller.

### 2. D0.5 purges (decision 4)

**Question.** Three parts:

1. **National IDs.** May the legacy `users.id_card` and `users.passport`
   values be purged before migration (irreversible), and may a field-only
   pre-apply dump of them exist at all? Does `sponsor_accounts.tax_id` (a sole
   proprietor's tax id is their citizen id) stay keep-restricted?
2. **MyCashBack credentials.** Should `usermycashbacks.withdrawalPassword` and
   `usermycashbacks.buyerToken` be purged in MongoDB or excluded from the
   transform? Is live notice §6 row 14 (legacy MyCashBack linked-account
   records, five years) a basis for keeping them for linked members, or do they
   fall outside the "limited linked-account data" of §10.6?
3. **Pre-apply dump.** Where may the dump of purged fields live, and by when
   must it be deleted?

**Plan default.** [Decision 4](./zero-loss-plan.md#decision-4) and
[§3.1](./zero-loss-plan.md#31-stage-d05-sensitive-field-disposition-gate-1--gate-2-before-full-snapshot-d2-d3-and-d4):
purge-before-migrate for the national IDs; purge or exclude the credentials,
decided from the value-free `audit:usermycashbacks-governance --json` buckets;
each pre-apply dump in a named, restricted location with a dated deletion
within 60 days of the purge ([§11.1](./zero-loss-plan.md#111-retention-budget)).

**Evidence.**

- The [disposition register](./disposition-register.md#register) proposes
  purge-before-migrate for `users.id_card`, `users.passport`,
  `usermycashbacks.withdrawalPassword` and `usermycashbacks.buyerToken`, and
  keep-restricted for `sponsor_accounts.tax_id`. All five cite
  `counsel (#3034)` as their basis, and the lint refuses to sign a row on that
  basis.
- The national-ID schema properties were removed but stored values may remain;
  whether the purge already ran in production is UNVERIFIED (register notes).
- `withdrawalPassword` is never written by this code and is excluded from
  every read path; whether it holds plaintext or a hash cannot be determined
  from the repository (#2229). Purging `buyerToken` first needs a schema change
  that makes it optional. Exclusion keeps both values in MongoDB backups for
  their whole window ([register open questions](./disposition-register.md#open-questions)).
- `ops-run` takes a field-only dump before the first write of
  `purge-identity-documents` and refuses to apply while no location is
  configured; the dump records a `delete_by` date, but nothing deletes by it
  yet ([data inventory notes](./data-inventory.md#notes), note 6).

**Blocks.** D0.5, and through it full-snapshot D2, D3 and D4: they use only an
archive newer than the last purge (§3.1 archive rule). The #3036 decision sheet
also proposes that full-snapshot runs refuse unsigned register rows; that is
not built yet.

**Answer needed by.** The D0 exit, 2026-12-25 at the earliest. Plan §13 budgets
"counsel lead time" on top of D0.5's engineering.

### 3. G1 wording and notice §20

**Question.** Is the
[draft addendum](../legal/thai-alignment/drafts/privacy-notice-migration-processors-addendum.bilingual.md)
adequate notice of the new processors (PlanetScale, Depot), the widened R2 row,
the cross-border destinations and the backup windows? Does adding them
"materially affect" members' rights under notice §20 (a new category of
recipient, or a materially longer retention period), so that the update needs
at least 30 days' notice by email or in-app notice before it takes effect?

**Plan default.** [G1](./zero-loss-plan.md#21-gates) evidence: the published
revision (version, SHA-256, date) and the dispatch receipt, and either 30 days
elapsed (if §20 applies) or a founder record saying it does not. Plan §13
assumes the 30 days. Founder-filled (6 Oct 2026: no counsel review of the
privacy notice).

**Evidence.**

- Notice §20 (the 30-day rule and its examples), §10.1 (processor table), §11
  (cross-border table and the s.28/s.29 bases) and §22 (the Thai version
  prevails for residents of Thailand).
- The live notice lists neither PlanetScale nor Depot, and its R2 row covers
  data-export packages only (#3031).
- The weekly restore drill already restores production archives on Depot
  under the standing exception [D-0](./zero-loss-plan.md#d-0), a founder
  decision with no ledger entry yet; the notice does not name Depot today.
- [A1.6](./approved-program.md#a16-pdpa): the notice lists PlanetScale
  (Singapore storage plus its sub-processors) in place of Neon, and the backup
  disclosure uses the PlanetScale point-in-time window.

**Blocks.** D0, D3 and D4, and any production-derived byte reaching
PlanetScale or a new location ([plan §15](./zero-loss-plan.md#15-what-i-will-not-do-without-your-explicit-go)).
A founder record that "§20 does not apply" removes the 30 days from the
critical path.

**Answer needed by.** 2026-11-06 (see [the dates](#where-the-dates-come-from)).

### 4. The DPA counterparty if the database is billed through Cloudflare

**Question.** If the founder creates the database from the Cloudflare dashboard
and pays for it on the Cloudflare invoice, who is the processor, and with whom
is the DPA executed: Cloudflare, PlanetScale or both? Which sub-processor list
then governs, and which transfer safeguard applies?

**Plan default.** None. [A1.6](./approved-program.md#a16-pdpa) says the
founder names the counterparty before G1 is published (6 Oct 2026: no counsel
review of the privacy notice).
[A1.7](./approved-program.md#a17-open-decision-g3) leaves the route to the
founder at G3: Cloudflare-billed (one invoice; the database still sits in a
PlanetScale account) or a direct PlanetScale account (a PlanetScale DPA; two
invoices). The Cloudflare-billed route was chosen on 2026-10-06 13:11 ICT.

**Evidence.** A1.1 ("One dashboard") and A1.6; plan
[errata 10](./zero-loss-plan.md#errata-2026-10-01) (G1 reads "the database
vendor's DPA"); the G3 checklist's precondition that the founder has named the
counterparty ([G3 checklist §0](./g3-checklist.md#0-preconditions)).

**Blocks.** G1 (which DPA is executed and filed), the founder's A1.7 route
choice, and G3.

**Answer needed by.** 2026-11-06. The A1.7 route is already Cloudflare-billed;
the remaining G1 fact is which counterparty the founder names.

### 5. Retention windows against the 90-day promise

**Question.** Notice §6 row 1 promises deletion within 90 days of closure
(subject to rows 3, 4 and 11), and accounts are anonymized at day 30. Do
backups and migration copies have to fit inside that promise, or may they be
disclosed with their own windows? In particular:

1. Railway's native backups and volume snapshots of production MongoDB: full
   copies whose retention is UNVERIFIED and which §11.1 does not list.
2. The MongoDB Atlas rollback copy, kept "until deleted", which erasures made
   since the cutover do not reach.
3. The MongoDB oplog: at least 72 hours, variable, and it holds update deltas
   with values.
4. PlanetScale point-in-time recovery: 2 days by default, up to the 30-day
   production target only under a custom schedule set at G3; deleted-database
   recovery and residual copies are UNVERIFIED.
5. `sync.delete_log` and the erasure ledger, kept for the longest backup window
   plus 7 days and never deleted per user: ids, times and keyed HMACs only,
   kept so that a restore can re-apply erasures (invariant I9). No erasure
   ledger exists yet and no restore runbook replays one, so the addendum
   carries the restore promise and the deletion-records row only as
   placeholder P14.

**Plan default.** [§11.1](./zero-loss-plan.md#111-retention-budget): every copy
lives at most 60 days after the purge unless G1 discloses a longer window, with
the windows in that table; [decision 5](./zero-loss-plan.md#decision-5) sets
`BACKUP_RETENTION_DAYS=30`, the final archive at ≤ 60 d and the lock at
≤ 30 d. Atlas is deleted at G6 step 6
([approved H0 step 2](./approved-program.md#h0-step-2)).

**Evidence.** The [data inventory](./data-inventory.md#inventory) (one row per
store, with each window marked configured, not yet configured, UNVERIFIED or
decision 5), its [notes](./data-inventory.md#notes) 1 and 2 on Railway backups
and Atlas, and [§11.2](./zero-loss-plan.md#112-migration-data-inventory).

**Blocks.** G1: the notice states the windows.

**Answer needed by.** 2026-11-06.

### 6. Notice gaps

**Question.** For each of the following, is there a basis in the live notice,
or must the G1 revision (or a separate notice) add one before the data is
copied into PlanetScale?

1. **GoGoTrack.** Notice §4.4 lists a partner app identifier, a session id and
   a timestamp, and says no screen contents are collected. The detection events
   also hold a URL (`gogosense_detection_events.url`) and notification text
   (`gogosense_detection_events.notification_text`), and screenshot jobs hold
   OCR text and an upload location (`gogosense_screenshot_jobs.extracted_text`,
   `gogosense_screenshot_jobs.upload_url`, 24-hour TTL).
2. **Uploaded spending exports.** `spend_import_jobs.payload` holds a member's
   uploaded spending-app export or transfer slip until it is parsed. It is not
   a data category in notice §4.
3. **Staff data.** Staff login password hashes (`useradmins.password`) and
   admin invite and reset token hashes (`admintokens.tokenHash`,
   `admin_invite_states.activeTokenHash`) are outside the customer notice. Is a
   staff privacy notice needed before they move to a new processor?
4. **Wallets.** `users.address`, `withdraws.address` and the Solana rows rely
   on notice rows 1 and 3; the Solana withdrawal addendum (#3005) is not live.
   `partner_chain_claims.recipient` and `partner_event_receipts.external_user_id`
   can identify a wallet holder with no linked GoGoCash account, which no row
   covers.

**Plan default.** The [register](./disposition-register.md#register)'s proposed
decisions: keep for the GoGoTrack detection fields (after the
`backfill-gototrack-detection-retention` step), keep-restricted for the
screenshot fields and the staff hashes, exclude-from-transform for
`spend_import_jobs.payload` (drained before cutover), purge-before-migrate for
`partner_chain_claims.recipient` and hmac for
`partner_event_receipts.external_user_id`. Any notice wording rides the G1
revision, so one §20 period covers both.

**Evidence.** The register rows and
[open questions](./disposition-register.md#open-questions); the GoGoTrack
corrections already drafted for counsel
([accuracy corrections](../legal/thai-alignment/drafts/privacy-notice-v3.2-accuracy-corrections.bilingual.md),
C-02 and C-03); the
[Solana addendum](../legal/thai-alignment/drafts/privacy-notice-solana-wallet-addendum.bilingual.md).

**Blocks.** The G1 wording, and signing these register rows: each cites
`counsel (#3034)`, so none can be signed until counsel names a basis.

**Answer needed by.** 2026-11-06 for any notice wording; the D0 exit for the
register rows.

### 7. The 2026-07-28 archive (decision 5)

**Question.** A full production archive from 2026-07-28, taken before the oplog
was captured and before any D0.5 purge, is pinned by the local restore proof
and kept forever. May it be kept, and on what basis (for example legal claims,
row 11)? If kept, how is it disclosed, who may read it, and when is it deleted?

**Plan default.** [Decision 5](./zero-loss-plan.md#decision-5) and the §3.1
archive rule: decide its fate before `BACKUP_RETENTION_DAYS` is set; the
[data inventory](./data-inventory.md#inventory) records the choice as copying
it to separately governed storage or deleting it.

**Evidence.** The inventory row for the archive: an R2 object lock on it is
UNVERIFIED, and `docs/RECOVERY.md` calls it immutable. The restore proof that
pins it downloads it to a laptop, which plan
[§2.3](./zero-loss-plan.md#23-where-things-run-control-surfaces) bans for
production-derived data.

**Blocks.** G1 if it is kept past the disclosed windows; the 30-day prune,
which waits for the G0-a verdict and must name the archive if it stays.

**Answer needed by.** 2026-11-06 if the answer is "keep"; otherwise before the
prune is enabled after the G0-a verdict.

### 8. The G0 action if G0-a shows a change

**Question.** G0-a compares value-free fingerprints of `usermycashbacks` across
at least four weekly archives and the newest. If any fingerprint differs,
something outside this repository is writing personal data into production.
Is that a personal data breach to assess under notice §17 and PDPA s.37(4),
with the PDPC notified within 72 hours unless unlikely to result in a risk?
If the writer turns out to be the MyCashBack operator (an independent
controller under notice §10.2), what agreement makes it "a named, contracted
system"?

**Plan default.** The [G0 action](./zero-loss-plan.md#21-gates) row: if
anything changed and the writer is not a named, contracted system, open the
notice §17 incident assessment (72 h), contain it, and G0 blocks D4. A G6 role
for that writer (`ext_mcb_writer`) exists only if G0 finds one.

**Evidence.** G0-a is #3038 (PR #3119, draft); it runs under
[D-0](./zero-loss-plan.md#d-0). G0-b (#3030) names the principals that
authenticate to production MongoDB.

**Blocks.** The G0-a dispatch: its result can start the 72-hour clock, so the
response has to be agreed before the run. D4 is blocked until G0 clears.

**Answer needed by.** Before the founder dispatches G0-a for the first time.

## How answers are recorded

- **Decisions 3, 4 and 5** each become a signed ledger entry
  ([ledger README](./ledger/README.md)) quoting the approval. A purge also
  records its `ops-run` counts.
- **Register rows** are signed in the same change as their ledger entry, with
  `counsel` as the approver for national IDs, the MyCashBack credentials and
  the legacy rows ([signing a row](./disposition-register.md#signing-a-row)).
- **Notice wording** is founder-filled into the
  [addendum draft](../legal/thai-alignment/drafts/privacy-notice-migration-processors-addendum.bilingual.md),
  then into the complete bilingual notice published through Legal Management
  ([G1 checklist](./g1-checklist.md)). Merge of the filled G1 ledger PR is the
  approval (signatures waived 6 Oct 2026 under D5).
- **Founder records** (the §20 outcome, the DPA counterparty) are filed in the
  private evidence store; the ledger cites their key and SHA-256 digest, never
  their content.

## Answer log

| #   | Status | Answered on, or promised by | Where recorded |
| --- | ------ | --------------------------- | -------------- |
| 1   | Open   |                             |                |
| 2   | Open   |                             |                |
| 3   | Open   |                             |                |
| 4   | Open   |                             |                |
| 5   | Open   |                             |                |
| 6   | Open   |                             |                |
| 7   | Open   |                             |                |
| 8   | Open   |                             |                |
