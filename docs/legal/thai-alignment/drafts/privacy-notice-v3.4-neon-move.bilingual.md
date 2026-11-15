# Privacy Notice 3.4: the database move (working redline)

**Status:** working draft, NOT live product copy. Nothing here is published.
**Baseline:** Privacy Notice 3.3 (effective 21 October 2026), as the app builds
it in `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`. That text is not
edited here: a published baseline is never changed in place (see
[`README.md`](./README.md)).
**Effective date:** ‹‹P-5: set at publication››

## Why this draft exists

On 14 Nov 2026 the founder decided to move the database from Railway MongoDB to
Neon Postgres in Singapore (the Plan on #2137). No personal data has moved to
Neon, and none may be copied before this notice names every processor that
touches the copy (Gate A in that Plan). Until the notice is published and the
data processing agreement with Neon is signed, Neon holds synthetic data only.

This file lists the changes to fold into a complete Privacy Notice 3.4. Each
change has its English and its Thai wording. The Thai is a working proposal and
needs a native review. The founder approves the wording and publishes through
Legal Management. No counsel reviews the notice (his decision of 6 Oct 2026).

**Every item is a statement of fact about the systems, not a legal opinion.**
The transfer basis for Singapore, the 30-day rule of Section 20, the status of
Neon as a processor (decision D2), the treatment of the legacy rows (decision
D10) and the retention windows are the founder's or counsel's to settle.

## What is true today (the finding on #6460)

Two places already hold a copy of the whole production database. Notice 3.3
names Cloudflare R2 for "Export packages" only and does not name Depot. So 3.3
is incomplete today, before any part of the Neon move. The founder decided on
14 Nov 2026 (#6460, option A) to correct the notice now so that it names both.

| Copy                                                      | What the repo shows                                                                                                                                                                                                             | Evidence                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Nightly MongoDB archive in a private Cloudflare R2 bucket | A Railway cron job runs every day at 17:00 UTC. It runs `mongodump --oplog` with no database or collection filter, so the archive holds the whole replica set.                                                                  | `scripts/backup/railway.json:12`, `scripts/backup/mongo-r2-backup.sh:341`, `knowledge/platform/backups.md` ("Offsite layer (R2)") |
| Weekly restore test on a Depot runner                     | A scheduled workflow (Mondays, 05:00 UTC) downloads the latest archive from R2, restores it into a throwaway MongoDB on a `depot-ubuntu-24.04-4` runner, checks it, then shreds the archive and removes the throwaway database. | `.depot/workflows/mongo-restore-drill.yml:9,33,315-323`                                                                           |
| Railway's own daily and weekly backups                    | The MongoDB service in Railway production runs daily and weekly backup schedules. The repo does not state how long Railway keeps them.                                                                                          | `knowledge/platform/backups.md:19-22`                                                                                             |

Not verified: whether the nightly job and the weekly drill have run recently.
The evidence above is the repository, not Railway or Depot run history.

## Decisions this draft depends on

| Decision                                                             | State                                                                              | Where it shows in this draft |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------- |
| #6460: correct the notice now (option A)                             | Decided by the founder, 14 Nov 2026                                                | N-02, N-07                   |
| Backup retention: 30 days                                            | Decided as the target, 15 Nov 2026. It is not what the code does today (see N-05). | N-05, P-10                   |
| #6460 and 3.4: do the 30 days of advance notice in Section 20 apply? | Open. The founder's or counsel's reading. This draft does not decide it.           | N-06, P-4                    |
| D2: Neon as a processor, and the Neon DPA                            | Open                                                                               | N-01, Publish path step 5    |
| D10: the 1,410,613 legacy rows                                       | Open                                                                               | Publish path step 5          |
| Neon holds synthetic data only                                       | Standing rule until 3.4 is published and the DPA is signed                         | Publish path step 5          |

## Open points

Each placeholder below waits for one answer. A search for the placeholder marks
in this file must find nothing before 3.4 is published.

| #    | Placeholder                                                                                                                                 | Waits for                                                                                                                                                                           |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-1  | The Railway region of the API, the worker and MongoDB                                                                                       | The founder's reading of Railway (Stage 0, item S0.1)                                                                                                                               |
| P-2  | Where Neon keeps history and backups, and its sub-processor list                                                                            | Neon's written answers (Stage 0, item S0.14)                                                                                                                                        |
| P-3  | The R2 location wording                                                                                                                     | The founder's reading of the bucket settings (with S0.1)                                                                                                                            |
| P-4  | Whether Section 20's 30 days apply to the #6460 correction and to 3.4                                                                       | The founder's or counsel's reading, recorded before Gate A. Open.                                                                                                                   |
| P-5  | The effective date                                                                                                                          | Publication                                                                                                                                                                         |
| P-6  | The region of Depot's runners                                                                                                               | The founder's reading of the Depot settings                                                                                                                                         |
| P-7  | The sentence in N-05 that an erasure is applied again after a restore                                                                       | The founder's confirmation. It is a new promise to members, so it is his to make.                                                                                                   |
| P-8  | The longest time a held callback is kept, and the Cloudflare product that holds it                                                          | Stage 3. The product is not built yet. The Plan is said to set 14 days at most, but the copy of the Plan used for this draft does not show that figure.                             |
| P-9  | The list of notice categories that a full database copy holds (N-01, N-02)                                                                  | The founder, against the data model. The draft lists 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7.                                                          |
| P-10 | How long each backup set is kept on the publication date: MongoDB archives in R2, Railway's own backups, and the final export after Stage 5 | The change that sets `BACKUP_RETENTION_DAYS` to 30 in production (a production variable, the founder's go), Railway's stated period, and the founder's decision on the final export |
| P-11 | Whether backups are encrypted, and how                                                                                                      | The founder's confirmation. The repo does not show it.                                                                                                                              |

---

## N-01: Section 10.1, the database processor

Today the table has one database row, "Railway MongoDB". From the switch the
primary database is Neon. Between publication and the switch both are true: the
data is still on Railway MongoDB, and Neon holds rehearsal copies of synthetic
data.

**EN: replace the "Railway MongoDB" row with these two rows**

| Processor               | Function                                                                                                                                                 | Data involved                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Neon (Databricks, Inc.) | Primary database (PostgreSQL). It replaces Railway MongoDB on the date of the database move. Before that date it holds copies used to rehearse the move. | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |
| Railway MongoDB         | Primary database until the date of the database move, then a read-only copy for up to 30 days, then deleted.                                             | ‹‹P-9: the same categories››                                                  |

**TH: แทนที่แถว "Railway MongoDB" ด้วยสองแถวนี้**

| ผู้ประมวลผล             | หน้าที่                                                                                                                               | ข้อมูลที่เกี่ยวข้อง                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Neon (Databricks, Inc.) | ฐานข้อมูลหลัก (PostgreSQL) ใช้แทน Railway MongoDB นับตั้งแต่วันที่ย้ายฐานข้อมูล ก่อนวันดังกล่าวใช้เก็บสำเนาสำหรับซ้อมการย้ายฐานข้อมูล | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |
| Railway MongoDB         | ฐานข้อมูลหลักจนถึงวันที่ย้ายฐานข้อมูล หลังจากนั้นเป็นสำเนาแบบอ่านอย่างเดียวไม่เกิน 30 วัน แล้วจึงลบ                                   | ‹‹P-9: หมวดข้อมูลเดียวกัน››                                                       |

Why not only "4.1, 4.2": 3.3 says the invite-visit records of 4.8 live in "our
own database" (3.3, Section 4.8), so a full copy holds them too. 3.3's own row
says "4.1, 4.2" and is inherited. The other categories in P-9 are the draft's
reading and are not verified here.

## N-02: Section 10.1, more rows

The first two rows below describe copies that exist today. They apply to the
#6460 correction of 3.3 and to 3.4. The third row is new with the move and is
provisional. The existing "Cloudflare R2" row covers export packages only and
stays.

**EN: add these rows**

| Processor                                             | Function                                                                                                                                                                                                                                    | Data involved                                                                                                                                                                           |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (database backups)                      | Nightly backups of the database in a private bucket. Today each backup is an archive of the MongoDB database. From the database move there are also nightly PostgreSQL dumps, in two Cloudflare accounts. How long they are kept: see N-05. | ‹‹P-9: the same categories as the database››                                                                                                                                            |
| Depot                                                 | Build and test runners. Every week a runner restores the latest backup into a temporary database to check that it works. It then deletes the downloaded backup and the temporary database.                                                  | ‹‹P-9: the same categories as the database››                                                                                                                                            |
| Cloudflare (hold for partner and messaging callbacks) | Provisional, built in Stage 3. During the database move, holding notifications that partner networks and messaging services send us, for a short time, then delivering them. ‹‹P-8: the longest hold, and the Cloudflare product››          | Transaction references and the content of the notification. For LINE and Messenger messages this includes the sender ID and the message body (3.3, Section 10.1, Meta / Messenger row). |

**TH: เพิ่มแถวเหล่านี้**

| ผู้ประมวลผล                                                   | หน้าที่                                                                                                                                                                                                                                 | ข้อมูลที่เกี่ยวข้อง                                                                                                                               |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                          | การสำรองฐานข้อมูลรายคืนในที่เก็บข้อมูลส่วนตัว ปัจจุบันข้อมูลสำรองแต่ละครั้งเป็นไฟล์เก็บถาวรของฐานข้อมูล MongoDB นับตั้งแต่วันที่ย้ายฐานข้อมูลจะมีไฟล์สำรอง PostgreSQL รายคืนด้วย ในบัญชี Cloudflare สองบัญชี ระยะเวลาเก็บรักษา: ดู N-05 | ‹‹P-9: หมวดข้อมูลเดียวกับฐานข้อมูล››                                                                                                              |
| Depot                                                         | เครื่องสำหรับสร้างและทดสอบระบบ ทุกสัปดาห์เครื่องจะกู้คืนข้อมูลสำรองล่าสุดลงในฐานข้อมูลชั่วคราวเพื่อตรวจสอบว่าใช้งานได้ แล้วจึงลบข้อมูลสำรองที่ดาวน์โหลดมาและฐานข้อมูลชั่วคราว                                                           | ‹‹P-9: หมวดข้อมูลเดียวกับฐานข้อมูล››                                                                                                              |
| Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ) | ชั่วคราว สร้างในขั้นตอนที่ 3 ระหว่างการย้ายฐานข้อมูล พักการแจ้งเตือนที่เครือข่ายพันธมิตรและบริการส่งข้อความส่งมาให้เราไว้ชั่วคราว แล้วจึงส่งต่อ ‹‹P-8: ระยะเวลาพักสูงสุด และผลิตภัณฑ์ของ Cloudflare››                                   | เลขอ้างอิงธุรกรรมและเนื้อหาของการแจ้งเตือน สำหรับข้อความ LINE และ Messenger รวมถึงรหัสผู้ส่งและเนื้อหาข้อความ (3.3 ข้อ 10.1 แถว Meta / Messenger) |

The callback row follows the Plan's "Callbacks during the freeze" table on
#2137. Held: affiliate postbacks (Involve, Accesstrade, Optimise), LINE
messaging and Messenger. Held only under conditions: the Salt Edge bank link
and partner events. Not held: Stripe and RevenueCat. The Plan says Stage 3
rebuilds the list from the route inventory, so the row is provisional and its
categories may change. The earlier draft said "payment notifications"; the Plan
does not support that.

## N-03: Section 11, the transfer rows

A region is stated only where it is confirmed. Neon's project is in AWS
Singapore (checked in the Neon console on 14 Nov 2026).

**EN: replace the "Railway MongoDB" row and add four rows**

| Processor                                             | Destination country / region                                                                                                         |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Neon (Databricks, Inc.)                               | Singapore (AWS `ap-southeast-1`). ‹‹P-2: where history and backups are kept, and the countries of its sub-processors››               |
| Railway MongoDB                                       | ‹‹P-1: the Railway region››, until it is deleted, up to 30 days after the database move                                              |
| Cloudflare R2 (database backups)                      | ‹‹P-3: the location Cloudflare states for the bucket. R2 places data on a best-effort basis, so this is not a guaranteed location.›› |
| Cloudflare (hold for partner and messaging callbacks) | Processed on Cloudflare's network, which may be outside Thailand. Provisional, as in N-02.                                           |
| Depot                                                 | ‹‹P-6: the region of the runners››                                                                                                   |

**TH: แทนที่แถว "Railway MongoDB" และเพิ่มสี่แถว**

| ผู้ประมวลผล                                                   | ประเทศ / ภูมิภาคปลายทาง                                                                                                         |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Neon (Databricks, Inc.)                                       | สิงคโปร์ (AWS `ap-southeast-1`) ‹‹P-2: สถานที่เก็บประวัติข้อมูลและข้อมูลสำรอง และประเทศของผู้ประมวลผลช่วง››                     |
| Railway MongoDB                                               | ‹‹P-1: ภูมิภาคของ Railway›› จนกว่าจะถูกลบ ซึ่งไม่เกิน 30 วันหลังวันที่ย้ายฐานข้อมูล                                             |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                          | ‹‹P-3: สถานที่ที่ Cloudflare ระบุสำหรับ bucket ทั้งนี้ R2 จัดวางข้อมูลตามความพยายามอย่างดีที่สุด จึงไม่ใช่สถานที่ที่รับประกัน›› |
| Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ) | ประมวลผลบนเครือข่ายของ Cloudflare ซึ่งอาจอยู่นอกประเทศไทย ชั่วคราว ตามที่ระบุใน N-02                                            |
| Depot                                                         | ‹‹P-6: ภูมิภาคของเครื่องที่ใช้››                                                                                                |

## N-04: Section 11 and Section 10.1, parts of 3.3 to confirm or correct

3.3 states "Singapore" for "Railway MongoDB" and for "Railway", and "Cloudflare
global object storage (APAC edge)" for R2. The repo names no Railway region and
no R2 jurisdiction, so these statements are not confirmed by anything in it.

- If the reading for P-1 is Singapore, the two Railway rows stay.
- If it is another region, both rows are corrected in 3.4, in English and Thai.
- The R2 row takes the wording settled under P-3.

3.3 is also incomplete today, and this is not a region question: it does not
name the nightly R2 backup or the Depot restore drill as places that hold the
member database (see "What is true today" and N-07).

## N-05: Section 12, how long backups and history are kept

3.3 lists "Backup and recovery procedures" with no period. The decided target is
30 days. That is not what the system does today, so the notice must not say
"kept 30 days" as a present fact until the change ships.

What is true today:

- The MongoDB archives in R2 have no deletion time. The prune that would delete
  old archives only runs when `BACKUP_RETENTION_DAYS` is set. When it is unset
  the job logs `BACKUP_RETENTION_DAYS unset — keeping all archives` and deletes
  nothing (`scripts/backup/mongo-r2-backup.sh:510-512,717`). The README says to
  keep it unset (`scripts/backup/README.md:94,99-114`), and holds the 28 Jul
  2026 archive on purpose. Not verified: the value in the production service
  (no production request was made); the README and the cross-review say unset.
- Even when set to 30, the newest 7 archives are never pruned (default
  `BACKUP_RETENTION_MIN_KEEP`, `scripts/backup/mongo-r2-backup.sh:516`), and
  archives named in `BACKUP_RETENTION_KEEP_KEYS` are kept. So "30 days" would
  be a target with these two exceptions, and the notice wording must allow them
  or the exceptions must go.
- Railway's own daily and weekly backups: the repo gives no retention period
  (`knowledge/platform/backups.md:19-22`). Not verified: Railway's period.
- The Depot drill deletes what it downloads at the end of each run, including
  on failure (`.depot/workflows/mongo-restore-drill.yml:315-323`).
- After Stage 5 of the Plan, one final export of MongoDB is kept, with no period
  stated (#2137, Stage 5).

What the Plan decides for the new copies: nightly PostgreSQL dumps kept 30 days,
starting only after Gate A and the switch, and Neon's history window set to 30
days (D1).

Dependency: "kept 30 days" for the MongoDB archives becomes true only when the
change that sets `BACKUP_RETENTION_DAYS` to 30 in production ships. That is a
production variable and the founder's go, and the README gate (the historical
archives fingerprinted under #3038, and the founder's decision on the 28 Jul
2026 archive) comes first. Until then P-10 stays open and the sentence below
keeps its placeholder.

**EN: add after the "Backup and recovery procedures" bullet**

> From the date of the database move, new database backups are kept for 30 days,
> then deleted. ‹‹P-10: how long the MongoDB backups made before that date are
> kept, in R2 and at Railway, and the final export after the MongoDB database is
> removed›› The database provider also keeps a rolling history of changes for up
> to 30 days, used only to restore the database after a fault. ‹‹P-11: whether
> backups are encrypted, and how›› When you ask us to erase your data, the
> erasure is applied again after any restore from a backup.

**TH: เพิ่มต่อจากข้อดังกล่าว**

> Thai text pending a Thai reader: the first sentence, the P-10 clause and the
> P-11 clause have changed in English and the old Thai is withdrawn.
>
> ผู้ให้บริการฐานข้อมูลยังเก็บประวัติการเปลี่ยนแปลงแบบต่อเนื่องไว้ไม่เกิน 30 วัน
> เพื่อใช้กู้คืนฐานข้อมูลเมื่อเกิดข้อขัดข้องเท่านั้น
> เมื่อท่านขอให้เราลบข้อมูลของท่าน เราจะดำเนินการลบซ้ำอีกครั้งหลังการกู้คืนจากข้อมูลสำรองทุกครั้ง

The last sentence is a new promise to members: it is open point P-7, and it stays out of 3.4 unless the founder confirms it.

Both 30-day periods are the Plan's defaults (D1 and the nightly dump rule in the
Plan on #2137). If the founder chooses other values, this text follows them.

## N-06: Section 20, the notice period

Section 20 of 3.3 promises at least 30 days' notice where a change materially
affects rights, "including ... a new category of recipient". Two changes may or
may not be such a change: a new database processor in the same country (3.4),
and naming R2 backups and Depot, which are in use today (the #6460 correction).
Whether the correction is a new category of recipient, or the correction of an
omission, is open. This is P-4: the founder or counsel records the reading
before Gate A. This draft takes no position.

## N-07: the #6460 correction of 3.3

The founder chose option A on #6460: correct the notice now, ahead of 3.4, so
that it names the nightly R2 backup and the Depot restore drill. The rows to use
are the R2 (database backups) and Depot rows of N-02 and N-03, worded for the
state of today, with the retention sentence of N-05 limited to what is true on
that date (P-10). Its version number and effective date are the founder's. Its
timing depends on P-4.

## N-08: Section 4.8, the database host

3.3, Section 4.8, says: "We store it in our own database, hosted by Railway
(Sections 10.1 and 11)". English is at `currentPrivacyNoticeMarkdown.ts:73`
and Thai at `:99`. No other sentence of 3.3 names the database host. From the
switch the database is Neon, so the sentence is wrong from that date.

**EN: replace "hosted by Railway (Sections 10.1 and 11)" with**

> hosted by Neon from the date of the database move and by Railway before that
> date (Sections 10.1 and 11)

**TH: แทนที่ "ซึ่งให้บริการโดย Railway (ข้อ 10.1 และข้อ 11)" ด้วย**

> ซึ่งให้บริการโดย Neon นับตั้งแต่วันที่ย้ายฐานข้อมูล และโดย Railway ก่อนวันดังกล่าว (ข้อ 10.1 และข้อ 11)

---

## Publish path

1. The founder settles P-1 to P-11 and the wording. A native reader checks the
   Thai, including every clause marked "Thai text pending a Thai reader".
2. A second PR fills the placeholders in this file.
3. Fold N-01 to N-05 and N-08 into complete English and Thai 3.4 drafts in
   Legal Management, verify the SHA-256 receipts, and publish. N-07 is the
   earlier correction of 3.3 and follows the founder's decision on P-4.
4. Add the 3.4 pin beside `PRIVACY_3_3_CONTENT_SHA256` in
   `apps/api/src/legal-documents/legal-baseline-hashes.ts`, and the bundled
   copy in `apps/app/src/legal/`, as was done for 3.3.
5. The MongoDB archives in R2 and the Depot restore drill already hold copies of
   the production database today. This step is about the new copies only. No
   personal data is copied to Neon, and no real PostgreSQL dump is made or
   restored on a Depot runner, before 3.4 is published and the data processing
   agreement with Neon is signed. Until then Neon holds synthetic data only.
   Decisions D2 (Neon as a processor) and D10 (the legacy rows) are also
   answered before any production copy.

## Not verified

- Whether the published notice on the public page equals the bundled 3.3.
- Whether the nightly R2 job and the weekly Depot drill have run recently.
- The value of `BACKUP_RETENTION_DAYS` in the production service.
- Railway's retention for its own daily and weekly backups.
- That backups are encrypted, and how (P-11). Cloudflare's own statement on R2
  encryption at rest was not checked.
- What Neon, Cloudflare and Depot do on their side, including where they store
  history, logs and backups.
- The 14-day limit on a held callback: it is not in the copy of the Plan used
  here.
