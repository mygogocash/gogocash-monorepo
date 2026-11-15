# Privacy Notice 3.4: the database move (working redline)

**Status:** working draft, NOT live product copy. Nothing here is published.
**Baseline:** Privacy Notice 3.3 (effective 21 October 2026), as the app builds
it in `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`. That text is not
edited here: a published baseline is never changed in place (see
[`README.md`](./README.md)).
**Effective date:** ‹‹P-5: set at publication››

## Why this draft exists

On 14 Nov 2026 the founder decided to move the database from Railway MongoDB to
Neon Postgres in Singapore (the Plan on #2137). The Plan records that no
personal data has moved to Neon and that none may be copied before this notice
names every processor that touches the copy (Gate A in that Plan). The repo
cannot show that no data has moved: that is not verified here. Until the notice
is published and the data processing agreement with Neon is signed, Neon holds
synthetic data only (the standing rule in the Plan).

This file lists the changes to fold into a complete Privacy Notice 3.4. Each
change has its English and its Thai wording. The Thai is a working proposal and
needs a native review. The founder approves the wording and publishes through
Legal Management. No counsel reviews the notice (his decision of 6 Oct 2026).

**Every item is a statement of fact about the systems, not a legal opinion.**
The transfer basis for Singapore, the 30-day rule of Section 20, the status of
Neon as a processor (decision D2), the treatment of the legacy rows (decision
D10), what the retention periods of 3.3 mean for the backups, and the retention
windows are the founder's or counsel's to settle.

## What is true today (the finding on #6460)

The repo shows at least two places that hold a copy of the whole production
database, and documents more places that may. Whether the jobs behind the first
two have actually run is not verified (see below). Notice 3.3 names Cloudflare R2 for
"Export packages" only (3.3 Section 10.1 and Section 11) and does not name
Depot. It names Cloudflare nowhere else. So 3.3 does not name these places as
holding the member database. The founder decided on 14 Nov 2026 (#6460, option
A) to correct the notice now so that it names the R2 backups and the Depot
restore drill.

| Copy                                                                         | What the repo shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Evidence                                                                                                                                                 |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nightly MongoDB archive in a private Cloudflare R2 bucket                    | A Railway cron job runs every day at 17:00 UTC. It runs `mongodump --oplog` with no database or collection filter, so the archive holds the whole replica set.                                                                                                                                                                                                                                                                                                                                                | `scripts/backup/railway.json:12`, `scripts/backup/mongo-r2-backup.sh:341`, `knowledge/platform/backups.md` ("Offsite layer (R2)")                        |
| Weekly restore test on a Depot runner                                        | A scheduled workflow (Mondays, 05:00 UTC) downloads the latest archive from R2 and restores it into a throwaway MongoDB container on a `depot-ubuntu-24.04-4` runner. It checks the result, shreds the downloaded archive, and runs `docker rm -f` on the container. The container is started with no volume flags and the removal has no `-v`. Whether restored data stays in an anonymous Docker volume depends on the image: not verified. How long Depot keeps a runner is not stated in the repo (P-21). | `.depot/workflows/mongo-restore-drill.yml:9,33,69-74,315-323`                                                                                            |
| Railway's own backups and snapshots                                          | Railway keeps volume snapshots, and the MongoDB service in Railway production runs daily and weekly backup schedules plus manual snapshots. The repo does not state how long Railway keeps them.                                                                                                                                                                                                                                                                                                              | `knowledge/platform/backups.md:19-22`                                                                                                                    |
| MongoDB Atlas rollback copy                                                  | Documented as the rollback copy after the Railway cutover, on Atlas's own snapshot schedule. The Plan lists "anything left of the Atlas copy" in Stage 5 and the Atlas copy's deletion is #3037, which is open. Not verified whether it still holds member data. ‹‹P-12››                                                                                                                                                                                                                                     | `scripts/backup/README.md:19`, `knowledge/platform/backups.md:70`, `docs/RECOVERY.md:13,40`, Plan on #2137 (Stage 5, line 306; the #3037 line, line 145) |
| Two PlanetScale databases from October (`gogocash-prod`, `gogocash-preview`) | The Plan records they were created on 6 and 7 Oct 2026 and that no teardown is recorded (item S0.17). Not verified whether they hold member data. ‹‹P-13››                                                                                                                                                                                                                                                                                                                                                    | Plan on #2137 (lines 27 and 211)                                                                                                                         |
| Parked Cloud Run rollback                                                    | The Plan lists it as parked, with an API built for MongoDB, to be retired on the founder's signal in Stage 5. Not verified whether it holds member data. ‹‹P-14››                                                                                                                                                                                                                                                                                                                                             | Plan on #2137 (line 98); `knowledge/delivery/legacy-gcp.md` (cited by the Plan, not read for this draft)                                                 |

The R2 archives may outlive the periods that 3.3 promises. They do if
`BACKUP_RETENTION_DAYS` is unset in production, and its production value is not
verified (N-05). 3.3 Section 6 has a
Retention column and says that where periods overlap the longest applicable
period governs, after which the record is deleted or irreversibly anonymised.
Section 4.8 says an invite-visit record that is not followed by sign-up is
deleted automatically 90 days after the last activity. Archives kept without a prune hold records past those periods. What this means for 3.3 is the
founder's or counsel's reading (P-23). This draft states the fact only.

Not verified: whether the nightly job and the weekly drill have run recently.
The evidence above is the repository, not Railway or Depot run history.

## Copies made during the move

These places also hold member data, or may, during the move itself. The notice
does not yet say whether it covers them. Each fact is from the Plan on #2137
unless another source is given.

| Item                                                                                                | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Does the draft cover it?                                   | Open point |
| --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------- |
| The dump taken at the oplog position in the freeze, and the loader that fills the new Neon database | Freeze step 6: "Dump at that position. Load into a new, empty Neon database." (Plan, line 226.) The Plan does not say where the dump lives, which host runs the loader, or how long the dump is kept.                                                                                                                                                                                                                                                                                                                                                                                                | No.                                                        | P-15       |
| One forward rehearsal on the archive of 28 Jul 2026, after Gate A                                   | Stage 3: "After Gate A, one forward run on the 28 Jul 2026 archive." The archive rehearsal runs "in a separate throwaway project" (Plan, lines 96 and 297). The archive is production data (`knowledge/platform/backups.md`). The Plan does not name the host or the project's region.                                                                                                                                                                                                                                                                                                               | No.                                                        | P-16       |
| The final export after Stage 5                                                                      | "Keep one encrypted final export" (Plan, line 98). Period is P-10. Where it is held and by which processor is not stated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Period only (P-10).                                        | P-17       |
| Logs                                                                                                | The Plan says only that where the customer web Worker's logs are stored "is set and verified" (line 251). Logs of Neon, Cloudflare, Depot and Railway are not covered anywhere in this draft.                                                                                                                                                                                                                                                                                                                                                                                                        | No.                                                        | P-18       |
| Cloudflare as the front door, and the Workers track for the customer web                            | DNS, TLS, firewall and rate rules are "Already there" on Cloudflare (Plan, line 18) and DNS is proxied (`docs/RECOVERY.md:14`), so member traffic already passes through Cloudflare. The Plan moves the customer web to Workers, which "proxies personal data in transit" (line 251). 3.3 names Cloudflare only as R2 for export packages.                                                                                                                                                                                                                                                           | No.                                                        | P-19       |
| Neon branches                                                                                       | One project with branches `production` and `preview`. After `production` holds members, the founder alone makes a child branch of it, for a restore. A separate throwaway project holds synthetic data for the restart test and the timed copy (Plan, line 297). What `preview` holds after Gate A is not stated.                                                                                                                                                                                                                                                                                    | Neon as a processor only (N-01).                           | P-20       |
| The way back (D4)                                                                                   | "After the switch the way back is a reverse replay (D4), offered inside the first 72 hours" (Plan, line 85). It moves member data from Postgres back to MongoDB. The Plan does not say which host runs it.                                                                                                                                                                                                                                                                                                                                                                                           | No. No row says that data moves back.                      | P-25       |
| P-26                                                                                                | Whether the nightly MongoDB backup job and the weekly restore drill have run in the last month (N-02 states what they do as fact)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | The founder, from Railway and Depot run history, read-only |
| Services already on Cloudflare                                                                      | The Plan lists "R2 media and image transforms, the admin MCP Worker" as already there (Plan, line 18). The repo says the media bucket holds uploaded catalog media (`knowledge/delivery/media-buckets.md:11`), which is not member data as far as the repo shows. Image transforms: not verified. No trace of an admin MCP Worker was found in the repo (searched file names and text): whether it holds member data is not verified. A separate private R2 bucket keeps the monthly orders archive (`apps/api/src/withdraw/cronjob/partner-archive-storage.ts:1-3`): what it holds is not verified. | No.                                                        | P-19       |

## Decisions this draft depends on

| Decision                                                             | State                                                                                                                                          | Where it shows in this draft |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| #6460: correct the notice now (option A)                             | Decided by the founder, 14 Nov 2026                                                                                                            | N-02, N-07                   |
| Backup retention: 30 days                                            | Decided as the target, 15 Nov 2026. It is not what the code does today (see N-05).                                                             | N-05, P-10                   |
| #6460 and 3.4: do the 30 days of advance notice in Section 20 apply? | Open. The founder's or counsel's reading. This draft does not decide it.                                                                       | N-06, P-4                    |
| D1: the Neon Scale plan                                              | Recorded by the founder, 15 Nov 2026 (#6306). The history window is a setting of that plan. Its value in the project today is not verified.    | N-05, P-2                    |
| D4: build and rehearse the way back                                  | Recorded by the founder, 15 Nov 2026 (#6306). The 30-day read-only period for MongoDB is the Plan's default, not a separately recorded number. | N-01, N-03, P-10             |
| D2: Neon as a processor, and the Neon DPA                            | Open                                                                                                                                           | N-01, Publish path step 5    |
| D10: the 1,410,613 legacy rows                                       | Open                                                                                                                                           | Publish path step 5          |
| Neon holds synthetic data only                                       | Standing rule until 3.4 is published and the DPA is signed                                                                                     | Publish path step 5          |

## Open points

Each placeholder below waits for one answer. A search for the placeholder marks
in this file must find nothing before 3.4 is published.

| #    | Placeholder                                                                                                                                                                                                                                                                  | Waits for                                                                                                                                                                                                       |
| ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P-1  | The Railway region of the API, the worker and MongoDB                                                                                                                                                                                                                        | The founder's reading of Railway (Stage 0, item S0.1)                                                                                                                                                           |
| P-2  | Where Neon keeps history and backups, its sub-processor list, the history window, and the contracting party's legal name as in the signed DPA                                                                                                                                | Neon's written answers (Stage 0, item S0.14); the value of the window setting under D1                                                                                                                          |
| P-3  | The R2 location wording                                                                                                                                                                                                                                                      | The founder's reading of the bucket settings (with S0.1)                                                                                                                                                        |
| P-4  | Whether Section 20's 30 days apply to the #6460 correction and to 3.4                                                                                                                                                                                                        | The founder's or counsel's reading, recorded before Gate A. Open. Working-note-only: no mark in the proposed text, because it decides whether or when text is published.                                        |
| P-5  | The effective date, and the date of the database move (every use of that phrase in the proposed text)                                                                                                                                                                        | Publication                                                                                                                                                                                                     |
| P-6  | The region of Depot's runners                                                                                                                                                                                                                                                | The founder's reading of the Depot settings                                                                                                                                                                     |
| P-7  | The sentence in N-05 that an erasure is applied again after a restore                                                                                                                                                                                                        | The founder's confirmation. It is a new promise to members, so it is his to make. Nothing in the backup scripts, the drill or the backup notes replays an erasure today. The Plan builds the replay in Stage 3. |
| P-8  | The Cloudflare product that holds callbacks, the longest hold (the Plan sets "at most 14 days" for a hold not yet built, Plan line 301), the place of processing, and whether LINE message content is held                                                                   | Stage 3, when the product is built                                                                                                                                                                              |
| P-9  | The list of notice categories that a full database copy holds (N-01, N-02)                                                                                                                                                                                                   | The founder, against the data model. The draft lists 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7.                                                                                      |
| P-10 | How long each backup set is kept on the publication date, and what remains after the MongoDB service is deleted: MongoDB archives in R2, Railway's own backups, the final export after Stage 5                                                                               | The change that sets `BACKUP_RETENTION_DAYS` to 30 in production (a production variable, the founder's go), Railway's stated period, and the founder's decision on the final export                             |
| P-11 | Whether backups are encrypted, and how                                                                                                                                                                                                                                       | The founder's confirmation. The repo does not show it.                                                                                                                                                          |
| P-12 | Whether the Atlas rollback copy still exists and holds member data                                                                                                                                                                                                           | A read-only check of Atlas by the founder, and #3037                                                                                                                                                            |
| P-13 | Whether the two PlanetScale databases still exist and hold member data                                                                                                                                                                                                       | The founder's keep or delete decision (S0.17)                                                                                                                                                                   |
| P-14 | Whether the parked Cloud Run rollback holds member data                                                                                                                                                                                                                      | The founder's reading of the parked service; Stage 5                                                                                                                                                            |
| P-15 | Where the freeze dump lives, which host runs the loader, and how long the dump is kept                                                                                                                                                                                       | Stage 3 design Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                          |
| P-16 | The host, project and region of the rehearsal on the 28 Jul 2026 archive                                                                                                                                                                                                     | Stage 3 design and Neon's answers (P-2)                                                                                                                                                                         |
| P-17 | Where the final export is held and which processor holds it                                                                                                                                                                                                                  | The founder's decision at Stage 5 Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                       |
| P-18 | Where logs are stored for each processor (Neon, Cloudflare, Depot, Railway)                                                                                                                                                                                                  | Each vendor's settings, read by the founder Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                             |
| P-19 | Whether the notice names Cloudflare as the front door for member traffic, the Workers track for the customer web, and the other Cloudflare services the Plan lists as already there (R2 media and image transforms, the admin MCP Worker, the private orders archive bucket) | The founder's reading; Stage 3 Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                          |
| P-20 | Neon's two branches and restore branches: what `preview` holds after Gate A                                                                                                                                                                                                  | The founder, at Gate A Working-note-only: no mark in the proposed text, because it decides whether a row is needed.                                                                                             |
| P-21 | How long Depot keeps a runner and the data on its disk, and whether the restored data stays in a Docker volume                                                                                                                                                               | Depot's documentation or settings, read by the founder                                                                                                                                                          |
| P-22 | Whether a written agreement exists with Depot and with Cloudflare for R2 (3.3 Section 10.1 says each processor is bound by one)                                                                                                                                              | The founder, from the contracts. Not verified here.                                                                                                                                                             |
| P-23 | What the R2 archives kept past the periods of 3.3 Section 6 and Section 4.8 mean for 3.3                                                                                                                                                                                     | The founder's or counsel's reading Working-note-only: no mark in the proposed text, because it decides whether or when text is published.                                                                       |
| P-24 | Whether and when nightly PostgreSQL dumps exist, in two Cloudflare accounts                                                                                                                                                                                                  | Gate A, the switch and the Stage 3 backup job (Plan, line 51 for the timing and line 299 for the two accounts)                                                                                                  |
| P-25 | The way back: after the switch, a reverse replay from Postgres to MongoDB, offered inside the first 72 hours (D4). Where that data moves and which host runs the replay.                                                                                                     | The Stage 3 design of the way back (Plan, lines 85 and 132) Working-note-only: no mark in the proposed text, because it will need a row once known.                                                             |

---

## N-01: Section 10.1, the database processor

Today the table has one database row, "Railway MongoDB". From the switch the
primary database is Neon. Between publication and the switch both are true: the
data is still on Railway MongoDB, and Neon holds rehearsal copies of synthetic
data.

**EN: replace the "Railway MongoDB" row with these two rows**

| Processor                                                              | Function                                                                                                                                                                                                                                                                                                                                                                                     | Data involved                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Neon ‹‹P-2: contracting party Databricks, Inc., as in the signed DPA›› | Primary database (PostgreSQL) from ‹‹P-5: the date of the database move››. It replaces Railway MongoDB on that date. Before that date it holds copies used to rehearse the move ‹‹P-16: synthetic data only until Gate A; whether a rehearsal copy of production data is made after Gate A, and where››. ‹‹D2: whether Neon is a processor acting on our instructions is an open decision.›› | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |
| Railway MongoDB                                                        | Primary database until ‹‹P-5: the date of the database move››, ‹‹P-10, D4: then a read-only copy for up to 30 days, the Plan's default, before the MongoDB service is deleted.›› ‹‹P-10: the backups, snapshots, archives and final export that remain after that››.                                                                                                                         | ‹‹P-9: the same categories››                                                  |

**TH: แทนที่แถว "Railway MongoDB" ด้วยสองแถวนี้**

| ผู้ประมวลผล                                                            | หน้าที่                                                                                                                                                                                                                                                                                                                                                          | ข้อมูลที่เกี่ยวข้อง                                                               |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Neon ‹‹P-2: contracting party Databricks, Inc., as in the signed DPA›› | ฐานข้อมูลหลัก (PostgreSQL) นับตั้งแต่ ‹‹P-5: วันที่ย้ายฐานข้อมูล›› ใช้แทน Railway MongoDB ก่อนวันดังกล่าวใช้เก็บสำเนาสำหรับซ้อมการย้ายฐานข้อมูล ‹‹P-16: ใช้ข้อมูลสังเคราะห์เท่านั้นจนถึง Gate A และหลังจากนั้นจะทำสำเนาข้อมูลจริงเพื่อซ้อมหรือไม่ และที่ใด›› ‹‹D2: การที่ Neon เป็นผู้ประมวลผลที่ดำเนินการตามคำสั่งของเราหรือไม่ ยังเป็นเรื่องที่รอการตัดสินใจ›› | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |
| Railway MongoDB                                                        | ฐานข้อมูลหลักจนถึง ‹‹P-5: วันที่ย้ายฐานข้อมูล›› ‹‹P-10, D4: หลังจากนั้นเป็นสำเนาแบบอ่านอย่างเดียวไม่เกิน 30 วัน ซึ่งเป็นค่าเริ่มต้นของแผน ก่อนที่บริการ MongoDB จะถูกลบ›› ‹‹P-10: ข้อมูลสำรอง สแนปช็อต ไฟล์เก็บถาวร และไฟล์ส่งออกขั้นสุดท้ายที่ยังคงอยู่หลังจากนั้น››                                                                                            | ‹‹P-9: หมวดข้อมูลเดียวกัน››                                                       |

Why not only "4.1, 4.2": 3.3 says the invite-visit records of 4.8 live in "our
own database" (3.3, Section 4.8), so a full copy holds them too. 3.3's own row
says "4.1, 4.2" and is inherited. The other categories in P-9 are the draft's
reading and are not verified here.

## N-02: Section 10.1, more rows

The first two rows below describe copies that exist today. They apply to the
#6460 correction of 3.3 and to 3.4. The third row is new with the move and is
provisional. The existing "Cloudflare R2" row covers export packages only and
stays. Other places that may hold member data are in "What is true today" and
"Copies made during the move"; they are not yet rows here.

**EN: add these rows**

| Processor                                             | Function                                                                                                                                                                                                                                                                                                                                                                                                 | Data involved                                                                                                                                                                                            |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (database backups)                      | ‹‹P-26: Nightly backups of the database in a private bucket. Today each backup is an archive of the MongoDB database.›› ‹‹P-24, P-5: From the date of the database move there are also nightly PostgreSQL dumps, in two Cloudflare accounts.›› ‹‹P-10: how long they are kept, in the wording of N-05 once decided›› ‹‹P-22: whether a written agreement exists with Cloudflare for R2 is not verified›› | ‹‹P-9: the same categories as the database››                                                                                                                                                             |
| Depot                                                 | Build and test runners. ‹‹P-26: Every week a runner restores the latest backup into a temporary database container to check that it works. It then tries to remove the container and the downloaded backup.›› ‹‹P-21: how long Depot keeps a runner and the data on its disk›› ‹‹P-22: whether a written agreement exists with Depot is not verified››                                                   | ‹‹P-9: the same categories as the database››                                                                                                                                                             |
| Cloudflare (hold for partner and messaging callbacks) | ‹‹P-8: Provisional, built in Stage 3. During the database move, holding notifications that partner networks and messaging services send us, for at most 14 days (a rule for a hold that is not yet built), then delivering them. The Cloudflare product that holds them is not yet chosen.››                                                                                                             | ‹‹P-8: Transaction references and the content of the notification. For Messenger: the sender ID and message body. For LINE: account identifiers. Whether LINE message content is held is not verified.›› |

**TH: เพิ่มแถวเหล่านี้**

| ผู้ประมวลผล                                                   | หน้าที่                                                                                                                                                                                                                                                                                                                                                                                      | ข้อมูลที่เกี่ยวข้อง                                                                                                                                                                |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                          | ‹‹P-26: การสำรองฐานข้อมูลรายคืนในที่เก็บข้อมูลส่วนตัว ปัจจุบันข้อมูลสำรองแต่ละครั้งเป็นไฟล์เก็บถาวรของฐานข้อมูล MongoDB›› ‹‹P-24, P-5: นับตั้งแต่วันที่ย้ายฐานข้อมูลจะมีไฟล์สำรอง PostgreSQL รายคืนด้วย ในบัญชี Cloudflare สองบัญชี›› ‹‹P-10: ระยะเวลาเก็บรักษา ตามถ้อยคำของ N-05 เมื่อมีการตัดสินใจแล้ว›› ‹‹P-22: ยังไม่ได้ตรวจสอบว่ามีข้อตกลงเป็นหนังสือกับ Cloudflare สำหรับ R2 หรือไม่›› | ‹‹P-9: หมวดข้อมูลเดียวกับฐานข้อมูล››                                                                                                                                               |
| Depot                                                         | เครื่องสำหรับสร้างและทดสอบระบบ ‹‹P-26: ทุกสัปดาห์เครื่องจะกู้คืนข้อมูลสำรองล่าสุดลงในคอนเทนเนอร์ฐานข้อมูลชั่วคราวเพื่อตรวจสอบว่าใช้งานได้ แล้วจึงพยายามลบคอนเทนเนอร์และข้อมูลสำรองที่ดาวน์โหลดมา›› ‹‹P-21: ระยะเวลาที่ Depot เก็บเครื่องและข้อมูลบนดิสก์ของเครื่อง›› ‹‹P-22: ยังไม่ได้ตรวจสอบว่ามีข้อตกลงเป็นหนังสือกับ Depot หรือไม่››                                                      | ‹‹P-9: หมวดข้อมูลเดียวกับฐานข้อมูล››                                                                                                                                               |
| Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ) | ‹‹P-8: ชั่วคราว สร้างในขั้นตอนที่ 3 ระหว่างการย้ายฐานข้อมูล พักการแจ้งเตือนที่เครือข่ายพันธมิตรและบริการส่งข้อความส่งมาให้เราไว้ไม่เกิน 14 วัน (กฎสำหรับระบบพักที่ยังไม่ได้สร้าง) แล้วจึงส่งต่อ ผลิตภัณฑ์ของ Cloudflare ที่ใช้พักการแจ้งเตือนยังไม่ได้เลือก››                                                                                                                                | ‹‹P-8: เลขอ้างอิงธุรกรรมและเนื้อหาของการแจ้งเตือน สำหรับ Messenger: รหัสผู้ส่งและเนื้อหาข้อความ สำหรับ LINE: ตัวระบุบัญชี ยังไม่ได้ตรวจสอบว่ามีการพักเนื้อหาข้อความ LINE หรือไม่›› |

The notice text carries no citations, so the sources are here: the LINE row says "Account identifiers" and the Meta / Messenger row says "Customer sender ID, message body, message timestamps" (3.3, Section 10.1). The callback row follows the Plan's "Callbacks during the freeze" table on
#2137 and its rule that the hold "stores each callback encrypted for at most 14
days" (Plan, "Rules the Parts must follow", line 301). Held: affiliate postbacks
(Involve, Accesstrade, Optimise), LINE messaging and Messenger. Held only under
conditions: the Salt Edge bank link and partner events. Not held: Stripe and
RevenueCat. The Plan says Stage 3 rebuilds the list from the route inventory, so
the row is provisional and its categories may change. The earlier draft said
"payment notifications"; the Plan does not support that.

## N-03: Section 11, the transfer rows

A region is stated only where it is confirmed. Neon's project is in AWS
Singapore (checked in the Neon console on 14 Nov 2026). The R2 wording follows
the Plan on #2137 (Backups row: "R2 has no Asia-Pacific jurisdiction, so its
location is not guaranteed") and the Plan on #6351 ("R2 is described as a
best-effort location").

**EN: five rows. Neon (Databricks, Inc.) and Railway MongoDB replace the existing "Railway MongoDB" row. R2 (database backups), the callback hold and Depot are added.**

| Processor                                                              | Destination country / region                                                                                                                                |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon ‹‹P-2: contracting party Databricks, Inc., as in the signed DPA›› | Singapore (AWS `ap-southeast-1`). ‹‹P-2: where history and backups are kept, and the countries of its sub-processors››                                      |
| Railway MongoDB                                                        | ‹‹P-1: the Railway region››, until the MongoDB service is deleted, ‹‹P-10, D4, P-5: up to 30 days after the date of the database move, the Plan's default›› |
| Cloudflare R2 (database backups)                                       | ‹‹P-3: the location Cloudflare states for the bucket. R2 places data on a best-effort basis, so this is not a guaranteed location.››                        |
| Cloudflare (hold for partner and messaging callbacks)                  | ‹‹P-8: Processed on Cloudflare's network, which may be outside Thailand. Provisional.››                                                                     |
| Depot                                                                  | ‹‹P-6: the region of the runners››                                                                                                                          |

**TH: ห้าแถว Neon (Databricks, Inc.) และ Railway MongoDB แทนที่แถว "Railway MongoDB" เดิม ส่วน R2 (ข้อมูลสำรองฐานข้อมูล) การพักการแจ้งเตือน และ Depot เป็นแถวที่เพิ่มเข้ามา**

| ผู้ประมวลผล                                                            | ประเทศ / ภูมิภาคปลายทาง                                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Neon ‹‹P-2: contracting party Databricks, Inc., as in the signed DPA›› | สิงคโปร์ (AWS `ap-southeast-1`) ‹‹P-2: สถานที่เก็บประวัติข้อมูลและข้อมูลสำรอง และประเทศของผู้ประมวลผลช่วง››                                 |
| Railway MongoDB                                                        | ‹‹P-1: ภูมิภาคของ Railway›› จนกว่าบริการ MongoDB จะถูกลบ ‹‹P-10, D4, P-5: ไม่เกิน 30 วันหลังวันที่ย้ายฐานข้อมูล ซึ่งเป็นค่าเริ่มต้นของแผน›› |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                                   | ‹‹P-3: สถานที่ที่ Cloudflare ระบุสำหรับ bucket ทั้งนี้ R2 จัดวางข้อมูลตามความพยายามอย่างดีที่สุด จึงไม่ใช่สถานที่ที่รับประกัน››             |
| Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ)          | ‹‹P-8: ประมวลผลบนเครือข่ายของ Cloudflare ซึ่งอาจอยู่นอกประเทศไทย ชั่วคราว››                                                                 |
| Depot                                                                  | ‹‹P-6: ภูมิภาคของเครื่องที่ใช้››                                                                                                            |

## N-04: Section 11 and Section 10.1, parts of 3.3 to confirm or correct

3.3 states "Singapore" for "Railway MongoDB" and for "Railway", and "Cloudflare
global object storage (APAC edge)" for R2. The repo names no Railway region and
no R2 jurisdiction, so these statements are not confirmed by anything in it.

- If the reading for P-1 is Singapore, the two Railway rows stay.
- If it is another region, both rows are corrected in 3.4, in English and Thai.
- The R2 row takes the wording settled under P-3.

This is separate from a region question: 3.3 does not name the nightly R2
backup or the Depot restore drill as places that hold the member database (see
"What is true today" and N-07).

## N-05: Section 12, how long backups and history are kept

3.3 lists "Backup and recovery procedures" with no period. The decided target is
30 days. That is not what the system does today, so the notice must not say
"kept 30 days" as a present fact until the change ships.

What is true today:

- The MongoDB archives in R2 have no deletion time. The prune that would delete
  old archives only runs when `BACKUP_RETENTION_DAYS` is set. When it is unset
  the job logs a line ending "keeping all archives" and deletes nothing
  (`scripts/backup/mongo-r2-backup.sh:510-512,717`). The README says to keep it
  unset (`scripts/backup/README.md:94,99-114`) until the historical archives are
  fingerprinted (#3038) and decision 5 has settled the 28 Jul 2026 archive. The
  README treats that archive's fate as an open decision. Not verified: the value
  in the production service (no production request was made); the README and the
  cross-review say unset.
- The prune runs only inside the nightly backup job (section 7 of
  `scripts/backup/mongo-r2-backup.sh`). If that job stops, nothing prunes. The
  Plan does not say when the job stops. Stage 5 disposes of the archives, each
  on its own go (Plan, line 306).
- Even when set to 30, the newest 7 archives are never pruned (default of
  `BACKUP_RETENTION_MIN_KEEP`, `scripts/backup/mongo-r2-backup.sh:595`), and
  archives named in `BACKUP_RETENTION_KEEP_KEYS` are kept. So "30 days" would
  be a target with these two exceptions, and the notice wording must allow them
  or the exceptions must go.
- Railway's own backups and snapshots (volume snapshots, daily and weekly backups, manual snapshots; Plan line 306 says "backups and snapshots"): the repo gives no retention period
  (`knowledge/platform/backups.md:19-22`). Not verified: Railway's period.
- The Depot drill shreds the archive it downloads at the end of each run,
  including on failure, and removes the container
  (`.depot/workflows/mongo-restore-drill.yml:315-323`). See P-21 for what stays
  on the runner.
- After Stage 5 of the Plan, one final export of MongoDB is kept, which the Plan calls
  encrypted ("Keep one encrypted final export", Plan, line 98), with no period
  stated.

What the Plan decides for the new copies: nightly PostgreSQL dumps kept 30 days,
starting only after Gate A and the switch (Plan, line 51; the two-account layout is at line 299), and Neon's history
window set to 30 days under D1. D1 is recorded as the Scale plan; the window is
a setting of that plan and its value in the project today is not verified.

Dependency: "kept 30 days" for the MongoDB archives becomes true only when the
change that sets `BACKUP_RETENTION_DAYS` to 30 in production ships. That is a
production variable and the founder's go, and the README gate (#3038 and the
decision on the 28 Jul 2026 archive) comes first. Until then P-10 stays open and
the sentence below keeps its placeholder.

**EN: add after the "Backup and recovery procedures" bullet**

> ‹‹P-10, D1, P-5: From the date of the database move, new database backups are
> kept for 30 days, then deleted.›› ‹‹P-10: how long the MongoDB backups made before that date are
> kept, in R2 and the backups and snapshots at Railway, and the final export after the MongoDB database is
> removed›› ‹‹P-2, D1, P-5: From the date of the database move, the database provider
> keeps a rolling history of changes for up to 30 days to restore the database
> after a fault.›› ‹‹P-11: whether backups are encrypted, and how›› ‹‹P-7: When
> you ask us to erase your data, the erasure is applied again after any restore
> from a backup.››

**TH: เพิ่มต่อจากข้อดังกล่าว**

> Thai text pending a Thai reader: the 30-day sentence, the P-10 clause and the
> P-11 clause have changed in English and the old Thai is withdrawn.
>
> ‹‹P-10, D1: the Thai for the 30-day sentence is not yet written››
> ‹‹P-10: the Thai for the P-10 clause is not yet written››
> ‹‹P-11: the Thai for the P-11 clause is not yet written››

> ‹‹P-2, D1, P-5: นับตั้งแต่วันที่ย้ายฐานข้อมูล ผู้ให้บริการฐานข้อมูลเก็บประวัติการเปลี่ยนแปลงแบบต่อเนื่องไว้ไม่เกิน 30 วัน เพื่อใช้กู้คืนฐานข้อมูลเมื่อเกิดข้อขัดข้อง››
> ‹‹P-7: เมื่อท่านขอให้เราลบข้อมูลของท่าน เราจะดำเนินการลบซ้ำอีกครั้งหลังการกู้คืนจากข้อมูลสำรองทุกครั้ง››

The erasure sentence is false today. Nothing in `scripts/backup/**`, in
`.depot/workflows/mongo-restore-drill.yml` or in `knowledge/platform/backups.md`
replays an erasure after a restore. The Plan builds the replay in Stage 3. The
sentence is a new promise to members: it is open point P-7, it is wrapped in the
placeholder mark so that the search gate catches it, and it stays out of 3.4
unless the founder confirms it.

The history sentence no longer says "used only" to restore after a fault: the
repo does not show what Neon does with the history, so that wording waits for
Neon's written answers (P-2).

Both 30-day periods are the Plan's defaults (D1 and the nightly dump rule in the
Plan on #2137). If the founder chooses other values, this text follows them.

## N-06: Section 20, the notice period

Section 20 of 3.3 promises at least 30 days' notice "where a change materially
affects your rights, including a new purpose, a new legal basis, a materially
longer retention period, or a new category of recipient". Two limbs may bear on
this work: a new category of recipient (a new database processor in 3.4, whose
country is Singapore for Neon and unconfirmed for Railway (P-1), and the naming of R2 backups and Depot, which are in use today
in the #6460 correction) and a materially longer retention period (N-05 and
P-10, where today's archives have no deletion time). Whether the correction is a
new category of recipient, or the correction of an omission, and whether any
retention wording counts as longer, are open. This is P-4: the founder or
counsel records the reading before Gate A. This draft takes no position.

## N-07: the #6460 correction of 3.3

The founder chose option A on #6460: correct the notice now, ahead of 3.4, so
that it names the nightly R2 backup and the Depot restore drill. The rows to use
are the R2 (database backups) and Depot rows of N-02 and N-03, worded for the
state of today, with the retention sentence of N-05 limited to what is true on
that date (P-10). The erasure sentence of N-05 (P-7) is excluded from the
correction: it is not true today. So is the sentence about nightly PostgreSQL
dumps in N-02 (P-24) and the 30-day sentence of N-05 (P-10, D1): neither is true
today. Neon and the callback hold are not part of the
correction. Its version number and effective date are the founder's. Its timing
depends on P-4.

## N-08: Section 4.8, the database host

3.3, Section 4.8, says: "We store it in our own database, hosted by Railway
(Sections 10.1 and 11)". English is at `currentPrivacyNoticeMarkdown.ts:73`
and Thai at `:99`. No other sentence of 3.3 names the database host. From the
switch the database is Neon, so the sentence is wrong from that date.

**EN: replace "hosted by Railway (Sections 10.1 and 11)" with**

> hosted by Neon from ‹‹P-5: the date of the database move›› and by Railway
> before that date (Sections 10.1 and 11) ‹‹P-10, D4: the read-only Railway copy
> kept after the move, and the backups››

**TH: แทนที่ "ซึ่งให้บริการโดย Railway (ข้อ 10.1 และข้อ 11)" ด้วย**

> ซึ่งให้บริการโดย Neon นับตั้งแต่ ‹‹P-5: วันที่ย้ายฐานข้อมูล›› และโดย Railway ก่อนวันดังกล่าว (ข้อ 10.1 และข้อ 11) ‹‹P-10, D4: สำเนาแบบอ่านอย่างเดียวของ Railway ที่เก็บไว้หลังการย้าย และข้อมูลสำรอง››

---

## Publish path

1. The founder settles P-1 to P-26 and the wording. A native reader checks the
   Thai, including every clause marked "Thai text pending a Thai reader".
2. A second PR fills the placeholders in this file. The open-points table is swept as well as the marks: every point is closed, or confirmed as working-note-only, before publication.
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

- That no personal data has moved to Neon (the Plan says so; the repo cannot
  show it).
- Whether the published notice on the public page equals the bundled 3.3. The
  3.3 passages quoted here come from the base text in
  `apps/app/src/legal/privacyNoticeMarkdown.ts` and the 3.3 additions in
  `currentPrivacyNoticeMarkdown.ts`; the rendered 3.3 was verified by the gate
  review, not re-rendered for this round.
- Whether the nightly R2 job and the weekly Depot drill have run recently.
- The value of `BACKUP_RETENTION_DAYS` in the production service.
- Railway's retention for its own daily and weekly backups.
- That backups are encrypted, and how (P-11). Cloudflare's own statement on R2
  encryption at rest was not checked.
- What Neon, Cloudflare and Depot do on their side, including where they store
  history, logs and backups, and how long Depot keeps a runner.
- Whether the Atlas copy, the PlanetScale databases and the Cloud Run rollback
  still exist and hold member data. `knowledge/delivery/legacy-gcp.md` was cited
  by the Plan and not read for this draft.
- Whether the official MongoDB image declares a data volume.
- Whether written agreements exist with Depot and with Cloudflare for R2.
- Whether the admin MCP Worker, image transforms and the private orders archive bucket hold member data.
- Which host runs the reverse replay of the way back.
- Whether any local dump or clone of production data exists on an operator's machine: the repo does not show it.
