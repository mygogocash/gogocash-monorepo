# Privacy Notice 3.3.1: the backups and the restore test (working redline)

**Status:** working draft, NOT live product copy. Nothing here is published, and this file changes nothing by itself. Publishing is a production step, taken only on the founder's go (see "Publish path").
**Ticket:** #6460 (Linear GGC-2122), "the live privacy notice 3.3 does not name the nightly R2 backup or the Depot restore test".
**Baseline:** Privacy Notice 3.3, effective 21 October 2026. It is not edited here: a published baseline is never changed in place (see [`README.md`](./README.md)).
**Effective date (notice header):** ‹‹P-1: set at publication››

## What this is

A redline against 3.3 that changes only what 3.3 gets wrong today, in three places:

1. The notice names Cloudflare R2 for "Export packages" only. It does not say that a nightly archive of the production database is kept there.
2. The notice does not name Depot, which runs a weekly test that restores a backup.
3. The notice names Google Cloud Storage / Google Drive for receipt images and brand assets, but not for member profile avatars, whose originals are also copied there where the archive is enabled.

Each change quotes the 3.3 passage, then gives the proposed English and Thai. Every item is a statement of fact about the systems, not a legal opinion. The English and the Thai say the same thing. The Thai is a working proposal and needs a native review.

Out of scope: the Neon move (that is 3.4, `privacy-notice-v3.4-neon-move.bilingual.md`), any code, any setting, and any published text. If 3.3.1 is published first, the R2 backup row and the Depot row below are the rows that 3.4 replaces (3.4, N-02 and N-03); 3.4 must not add a second row. 3.3.1 supersedes the 3.4 draft's N-07, "the #6460 correction of 3.3": N-07 is not edited here, and if 3.3.1 is the correction that ships, N-07 is not used.

## Source of 3.3 used

3.3 is not stored as one file. The app builds it in code, and the sources are:

- English and Thai text, base: `apps/app/src/legal/privacyNoticeMarkdown.ts`. The file is two lines; line 2 holds the whole base text (sections 1 to 22, English then Thai). The R2 row, the Section 6 overlap paragraph, the Section 12 list and Section 20 come from here.
- English and Thai text, the 3.1 to 3.3 changes applied on top: `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts` (`applyPrivacyNotice33(applyPrivacyNotice32(buildCurrentPrivacyNoticeMarkdown()))`, last lines of the file). The Google Drive row is `PROCESSOR_ROWS_EN` line 110 and `PROCESSOR_ROWS_TH` line 117 of that file.
- The 3.3 passages quoted below were checked against the output of that code (the text the app renders), so they are the live words, English and Thai. The hash of that text is pinned in `apps/api/src/legal-documents/legal-baseline-hashes.ts`; no file in this change touches it.

## Decisions this draft rests on

Quoted from the comments on #6460:

| Decision                                                                                        | Quote                                                                                                                                                                                              | State                                          |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| notice-3.3: A, correct the notice now (14 Nov 2026, about 23:45 ICT)                            | "Fronk was shown the open questions with one recommendation each, and answered, in his words: 'yes follow your recommendation'." / "A, correct the notice now, before the 3.4 of the Neon move."   | Decided                                        |
| Backup retention: 30 days (15 Nov 2026)                                                         | "asked for the backup retention period, Fronk chose '30 days (Recommended)'."                                                                                                                      | Decided as the target; not yet set (see below) |
| Section 20: do the 30 days of advance notice apply to naming the two backup uses?               | "Still open, and his or counsel's" (15 Nov 2026). The Plan of 17 Nov 2026: "Still his or counsel's, with no recommendation from the planner."                                                      | Open. This draft does not decide it.           |
| archive-0728: what happens to `mongo/railway-2026-07-28T044029Z.archive.gz` (Plan, 17 Nov 2026) | The Plan recommends A and asks for the reply "archive-0728: A", "B" or "C". A: the first prune deletes it with the rest. B: keep it until the Neon archive rehearsal (#6436) has run, and name it. | Open. Variants A and B are written below.      |

Option C of the Plan (leave retention unset) is not written as a variant: it goes against the 30 days he chose, and a notice cannot say 30 days under it.

## What is still open

| #    | Open point                                                                                                                                                                                                                                                                                                                                                                                       | Waits for                                                    |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| P-1  | The effective date of 3.3.1                                                                                                                                                                                                                                                                                                                                                                      | Publication                                                  |
| P-2  | archive-0728, variant A or B (the one marked sentence in Change 1)                                                                                                                                                                                                                                                                                                                               | The founder's reply                                          |
| P-3  | Whether Section 20's 30 days of advance notice apply to this correction                                                                                                                                                                                                                                                                                                                          | The founder's or counsel's reading, recorded                 |
| P-4  | Whether `BACKUP_RETENTION_DAYS=30` is set in production. The README says to leave it unset (`scripts/backup/README.md:94,99-114`). The "30 days" sentence is true only once it is set (Plan, Part 6).                                                                                                                                                                                            | A production step on the founder's go, before publishing     |
| P-5  | Whether the nightly job and the weekly drill have run recently                                                                                                                                                                                                                                                                                                                                   | Run histories of Railway and Depot, read only (Plan, Part 3) |
| P-6  | Whether a written agreement exists with Cloudflare (R2) and with Depot, since 3.3 Section 10.1 says each processor is bound by one                                                                                                                                                                                                                                                               | The founder, from the contracts                              |
| P-7  | The country of the Depot runners, and so whether a Section 11 row is needed                                                                                                                                                                                                                                                                                                                      | The founder's reading of the Depot settings                  |
| P-8  | Wording of "receipt images" in the Google row (see "Found while reading, not changed")                                                                                                                                                                                                                                                                                                           | The founder                                                  |
| P-9  | The category list in the "Data involved" column of the backup row and the Depot row. It is "4.1, 4.2", the same as 3.3's "Railway MongoDB, Primary database" row. The whole-database dump (E-4) may hold more categories than that; the 3.4 draft proposes "4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7". If the longer list is right, 3.3's own row is incomplete too. | The founder                                                  |
| P-10 | Whether the backup bucket has public access disabled: a metadata-only read of the bucket's public-access setting (no contents).                                                                                                                                                                                                                                                                  | The founder or the gate machine                              |
| P-11 | Whether the Google Drive archive is configured in production. Without it, no avatar original is copied and the Google row's added words would be wrong.                                                                                                                                                                                                                                          | The founder or the gate machine, variable names only         |
| P-12 | Whether data restored into the Depot container stays in a Docker volume after the run, and how long Depot keeps the runner's disk (E-15).                                                                                                                                                                                                                                                        | Depot's documentation or settings, read by the founder       |
| P-13 | Only under B: remove the 28 Jul 2026 key from `BACKUP_RETENTION_KEEP_KEYS` after #6436 has run, and take the exception out of the notice.                                                                                                                                                                                                                                                        | The owner of #6436, after it has run                         |
| P-14 | For the native Thai reviewer, left as written: "production" is left in English in the backup row; "ที่เก็บข้อมูลที่ตั้งค่าไว้เป็นแบบไม่เปิดสาธารณะ" ("a store set up as not public") is new wording, replacing "ที่เก็บข้อมูลส่วนตัว", which could read as "personal storage"; "หลักฐานคำสั่งซื้อที่ไม่ถูกบันทึก (missing order)" has no term in 3.3; "ภาพโปรไฟล์ของสมาชิก" is new wording.      | A native Thai reviewer                                       |

## Change 1: add a row for the nightly backup (Section 10.1)

**3.3 passage (Section 10.1, both languages), the only row that names Cloudflare R2:**

> | Cloudflare R2 | Object storage, including data-export packages | Export packages |
>
> | Cloudflare R2 | จัดเก็บอ็อบเจ็กต์ รวมถึงแพ็กเกจส่งออกข้อมูล | แพ็กเกจส่งออกข้อมูล |

That row stays as it is. It is correct for export packages and gets nothing wrong. What 3.3 gets wrong is that no row says a copy of the whole production database is kept in R2 every night.

**EN: add this row after the "Cloudflare R2" row.**

| Processor                        | Function                                                                                                                                                                                                                                                                                                                                                                                           | Data involved    |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Cloudflare R2 (database backups) | Nightly backup of the production database to a bucket set up as private. Each backup is an archive of the whole MongoDB database. ‹‹P-2: variant A or B below›› A record deleted from the live database can remain in a backup until that backup is deleted. ‹‹P-4, P-10: the retention sentence is true only once retention is set, and "set up as private" is the runbook's setup, not a check›› | 4.1, 4.2 ‹‹P-9›› |

**The marked sentence, variant A (the Plan's recommendation; the founder picks one):**

‹‹P-2, variant A: Backups more than 30 days old are deleted at the next successful nightly backup. The 7 most recent backups are always kept.››

**The marked sentence, variant B:**

‹‹P-2, variant B: One backup, made on 28 July 2026, is kept beyond 30 days, until a test that restores it has been run. Other backups more than 30 days old are deleted at the next successful nightly backup. The 7 most recent backups are always kept.››

**TH: เพิ่มแถวนี้ต่อจากแถว "Cloudflare R2"**

| ผู้ประมวลผล                          | หน้าที่                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | ข้อมูลที่เกี่ยวข้อง  |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล) | การสำรองฐานข้อมูล production รายคืนไปยังที่เก็บข้อมูลที่ตั้งค่าไว้เป็นแบบไม่เปิดสาธารณะ ข้อมูลสำรองแต่ละครั้งเป็นไฟล์เก็บถาวรของฐานข้อมูล MongoDB ทั้งหมด ‹‹P-2: ตัวเลือก A หรือ B ด้านล่าง›› ข้อมูลที่ถูกลบออกจากฐานข้อมูลที่ใช้งานอยู่อาจยังคงอยู่ในข้อมูลสำรองจนกว่าข้อมูลสำรองนั้นจะถูกลบ ‹‹P-4, P-10: ประโยคเรื่องระยะเวลาเก็บรักษาเป็นจริงต่อเมื่อมีการตั้งค่าการลบข้อมูลสำรองแล้ว และ "ตั้งค่าไว้เป็นแบบไม่เปิดสาธารณะ" เป็นการตั้งค่าตามคู่มือ ไม่ใช่ผลการตรวจสอบ›› | ข้อ 4.1, 4.2 ‹‹P-9›› |

**ประโยคที่ทำเครื่องหมายไว้ ตัวเลือก A (คำแนะนำของแผน ผู้ก่อตั้งเลือกหนึ่งข้อ):**

‹‹P-2, ตัวเลือก A: ข้อมูลสำรองที่มีอายุเกิน 30 วันจะถูกลบเมื่อการสำรองข้อมูลรายคืนครั้งถัดไปสำเร็จ โดยจะเก็บข้อมูลสำรองล่าสุด 7 ฉบับไว้เสมอ››

**ตัวเลือก B:**

‹‹P-2, ตัวเลือก B: ข้อมูลสำรองหนึ่งฉบับที่จัดทำเมื่อวันที่ 28 กรกฎาคม 2569 จะถูกเก็บไว้เกิน 30 วัน จนกว่าจะมีการทดสอบกู้คืนจากข้อมูลสำรองนั้นเสร็จสิ้น ส่วนข้อมูลสำรองฉบับอื่นที่มีอายุเกิน 30 วันจะถูกลบเมื่อการสำรองข้อมูลรายคืนครั้งถัดไปสำเร็จ โดยจะเก็บข้อมูลสำรองล่าสุด 7 ฉบับไว้เสมอ››

**Evidence for Change 1** (all on `origin/main`):

| #   | Fact                                                                                                                                                                                                                                                                                                                                                               | Source                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| E-1 | The job is a Railway cron service that runs every day at 17:00 UTC and does not restart on failure.                                                                                                                                                                                                                                                                | `scripts/backup/railway.json:9-12` (`cronSchedule` `0 17 * * *`, `restartPolicyType` `NEVER`); `knowledge/platform/backups.md:37`                     |
| E-2 | The runbook sets the archive up to go to a new, private R2 bucket with no public access, separate from the public media bucket. This is a setup runbook, not a check of the bucket.                                                                                                                                                                                | `scripts/backup/README.md:30-49`; `knowledge/platform/backups.md:32-36,74-75`                                                                         |
| E-3 | The Railway job is the only producer of these archives.                                                                                                                                                                                                                                                                                                            | `knowledge/platform/backups.md:38-39`                                                                                                                 |
| E-4 | The dump is `mongodump --gzip --archive --oplog` with no database or collection filter, so it is the whole replica set.                                                                                                                                                                                                                                            | `scripts/backup/mongo-r2-backup.sh:341`                                                                                                               |
| E-5 | Retention is a setting. While `BACKUP_RETENTION_DAYS` is unset the job deletes nothing and logs "keeping all archives". When set, each run deletes final archives whose key stamp is older than that many days, after a good upload. The newest 7 archives (`BACKUP_RETENTION_MIN_KEEP`, default 7) and any key in `BACKUP_RETENTION_KEEP_KEYS` are never deleted. | `scripts/backup/mongo-r2-backup.sh:25-36,714-717`; `scripts/backup/README.md:94-96,99-123`                                                            |
| E-6 | The archive of 28 Jul 2026 is `mongo/railway-2026-07-28T044029Z.archive.gz`. It is the key the README says the first prune would delete unless it is named in `BACKUP_RETENTION_KEEP_KEYS`.                                                                                                                                                                        | `scripts/backup/README.md:106-111`; `knowledge/platform/backups.md:44-50`                                                                             |
| E-7 | Nothing here proves a record is deleted from a backup when it is deleted from the live database. A backup is a whole-database dump taken before the deletion, so the record stays in it until the backup is pruned (a consequence of E-4 and E-5).                                                                                                                 | `scripts/backup/mongo-r2-backup.sh:341`                                                                                                               |
| E-8 | 3.3 Section 6 says that where retention periods overlap the longest applicable period governs, after which the record is deleted or irreversibly anonymised.                                                                                                                                                                                                       | 3.3 Section 6 (`privacyNoticeMarkdown.ts:2`). What that means for the backups is the founder's or counsel's reading. This draft states the fact only. |

Two things about the "30 days" that the founder should know before choosing wording. They are facts, not reasons for or against:

- The prune runs only after a successful nightly upload (`scripts/backup/README.md:116`; `mongo-r2-backup.sh:714`). If the job stops, for any length of time, nothing is deleted and archives older than 30 days stay. The newest 7 archives are kept whatever their age (`mongo-r2-backup.sh:31-32,678-681`; `scripts/backup/README.md:122-123`). Only `railway-*` final archives are pruned (`mongo-r2-backup.sh:513`; `scripts/backup/README.md:118-126`). The marked sentences say this instead of "without exception".
- The 30 days is counted from the stamp in the archive's key, not from the time of the prune run (`scripts/backup/README.md:118-121`).

## Change 2: add a row for the weekly restore test (Section 10.1)

**3.3 passage:** none. Depot is not named anywhere in 3.3. The list in Section 10.1 and the Section 12 bullet "Backup and recovery procedures" ("ขั้นตอนการสำรองและกู้คืนข้อมูล") do not say that a backup is restored on a third party's runner every week.

**EN: add this row.**

| Processor | Function                                                                                                                                                                                                                                                                | Data involved    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Depot     | Build and test runners. Every week a runner restores the latest backup (in a manual run, any backup that is named) into a temporary database container to check that it works. It then tries to remove the container and the downloaded backup. ‹‹P-5, P-6, P-7, P-12›› | 4.1, 4.2 ‹‹P-9›› |

**TH: เพิ่มแถวนี้**

| ผู้ประมวลผล | หน้าที่                                                                                                                                                                                                                                                              | ข้อมูลที่เกี่ยวข้อง  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Depot       | เครื่องสำหรับสร้างและทดสอบระบบ ทุกสัปดาห์เครื่องจะกู้คืนข้อมูลสำรองล่าสุด (ในการรันด้วยมือ คือข้อมูลสำรองฉบับใดก็ได้ที่ระบุ) ลงในคอนเทนเนอร์ฐานข้อมูลชั่วคราวเพื่อตรวจสอบว่าใช้งานได้ แล้วจึงพยายามลบคอนเทนเนอร์และข้อมูลสำรองที่ดาวน์โหลดมา ‹‹P-5, P-6, P-7, P-12›› | ข้อ 4.1, 4.2 ‹‹P-9›› |

The wording is the same as the Depot row in 3.4 (N-02), so that 3.4 can replace it without a second row.

**Evidence for Change 2:**

| #    | Fact                                                                                                                                                                                                                                                        | Source                                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| E-9  | The workflow runs every Monday at 05:00 UTC, and by hand with an optional `archive_key`.                                                                                                                                                                    | `.depot/workflows/mongo-restore-drill.yml:7-15`                                                                           |
| E-10 | It runs on a Depot runner, `depot-ubuntu-24.04-4`.                                                                                                                                                                                                          | `.depot/workflows/mongo-restore-drill.yml:33`                                                                             |
| E-11 | It has read-only access to R2 and is stated never to reach production MongoDB.                                                                                                                                                                              | `.depot/workflows/mongo-restore-drill.yml:3-5`                                                                            |
| E-12 | A scheduled run picks the newest `railway-*.archive.gz` in R2; a manual run may name an exact key.                                                                                                                                                          | `.depot/workflows/mongo-restore-drill.yml:10-15,115-131` (a manual run may name any exact `railway-*` key, lines 117-121) |
| E-13 | It downloads the archive and its checksum to `/tmp` on the runner.                                                                                                                                                                                          | `.depot/workflows/mongo-restore-drill.yml:169-172`                                                                        |
| E-14 | It restores into a throwaway MongoDB container (`mongo:8.3.7`) bound to 127.0.0.1.                                                                                                                                                                          | `.depot/workflows/mongo-restore-drill.yml:53-74,203-209`                                                                  |
| E-15 | At the end of every run (`if: always()`, step "Remove downloaded PII archive") it shreds the downloaded archive, deletes the checksum and restore log, and runs `docker rm -f` on the container with `\|\| true`, so removing the container is best effort. | `.depot/workflows/mongo-restore-drill.yml:315-324`                                                                        |

Hence "tries to remove the container and the downloaded backup": the shred of the archive is unconditional once the file exists (line 318-320); the container removal ignores a failure (line 323). Not verified: whether data restored into the container stays in a Docker volume after `docker rm -f` (no `-v` at line 323), and how long Depot keeps the runner's disk. This is P-12; 3.4 carries the same point (P-21 there).

## Change 3: avatars in the Google archive row (Section 10.1)

**3.3 passage (Section 10.1; `currentPrivacyNoticeMarkdown.ts:110` English, `:117` Thai):**

> | Google Cloud Storage / Google Drive | Secure original media archive | Uploaded receipt images, brand assets, file metadata |
>
> | Google Cloud Storage / Google Drive | การจัดเก็บสำรองไฟล์สื่อต้นฉบับอย่างปลอดภัย | รูปภาพใบเสร็จที่อัปโหลด, ภาพเครื่องหมายการค้า, ข้อมูลเมตาของไฟล์ |

**EN: replace the two cells "Function" and "Data involved" of that row. The first cell stays.**

| Processor                           | Function                                                                                                                                                                                                          | Data involved                                                                              |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Google Cloud Storage / Google Drive | Secure original media archive: where enabled, a copy of the original of images uploaded through the app's media service, other than withdrawal slips and missing-order evidence, including member profile avatars | Uploaded receipt images, brand assets, member profile avatars, file metadata ‹‹P-8, P-11›› |

**TH: แทนที่สองช่อง "หน้าที่" และ "ข้อมูลที่เกี่ยวข้อง" ของแถวนั้น ช่องแรกคงเดิม**

| ผู้ประมวลผล                         | หน้าที่                                                                                                                                                                                                            | ข้อมูลที่เกี่ยวข้อง                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Google Cloud Storage / Google Drive | การจัดเก็บสำรองไฟล์สื่อต้นฉบับอย่างปลอดภัย: ในกรณีที่เปิดใช้งาน สำเนาต้นฉบับของภาพที่อัปโหลดผ่านบริการสื่อของแอป ยกเว้นสลิปการถอนเงินและหลักฐานคำสั่งซื้อที่ไม่ถูกบันทึก (missing order) รวมถึงภาพโปรไฟล์ของสมาชิก | รูปภาพใบเสร็จที่อัปโหลด, ภาพเครื่องหมายการค้า, ภาพโปรไฟล์ของสมาชิก, ข้อมูลเมตาของไฟล์ ‹‹P-8, P-11›› |

**Evidence for Change 3:**

| #    | Fact                                                                                                                                                                                                                 | Source                                                                                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| E-16 | After an upload is stored, `upload` calls `originalArchive.archiveOriginal` with the original file. `replace` calls `upload`.                                                                                        | `apps/api/src/media/stored-media.service.ts:94-118` (call at 109-116), `:321-326`                                                 |
| E-17 | `archiveOriginal` skips the two private folders and anything that is not an image; for the rest it uploads the original to Google Drive and records the mapping in the database. It is best effort and never throws. | `apps/api/src/media/media-original-archive.service.ts:10-19` (rule), `:30-49` (upload at 48)                                      |
| E-18 | The two private folders are `missing-orders` and `withdraw-slips`; `profile-avatars` is not among them.                                                                                                              | `apps/api/src/media/media-folders.config.ts:54-58`, `:15-17`                                                                      |
| E-19 | A member's profile avatar is uploaded with `storedMediaService.replace(file, MEDIA_FOLDER.PROFILE_AVATARS, ...)`, so its original reaches the Google Drive archive.                                                  | `apps/api/src/user/user.service.ts:2067-2086` (the ticket cites 2048-2075; on `origin/main` the function now sits at these lines) |

## Found while reading, not changed

- **"Uploaded receipt images" in the Google row (P-8).** The code skips the `missing-orders` and `withdraw-slips` folders (E-17, E-18), and the code's own comment calls them private evidence and "user financial records" (`media-original-archive.service.ts:15-17`). Outside the Drive module, the only Drive upload is `media-original-archive.service.ts:48`. `stored-media.service.ts` never uploads to Drive: it deletes (`:350`) and streams (`:483`) legacy Drive files. The Drive module has a superadmin-only `POST google-drive/upload` (`google-drive.controller.ts:41-56`). The tasks and withdraw modules only list the service as a provider. So the repo does not show receipt images reaching Drive. This draft keeps 3.3's words and flags the point, because older uploads may exist that the repo does not show.
- **Command-owned uploads are not archived.** `putCommandOwned` has no call to `archiveOriginal`; the only call is at `stored-media.service.ts:111`, in `upload`. `putCommandOwned` (`stored-media.service.ts:194-212`) is used by `policy-media-write.service.ts:189`, `quest-media-write.service.ts:357` and `policy-aggregate.service.ts:850`. So the archive covers uploads through `upload` and `replace`, which includes avatars, and the proposed wording says "images uploaded through the app's media service, other than" the two private folders, not "public folder": the repo does not show which folders are publicly readable (`r2-object-storage.service.ts:46-50`: public access is bucket-scoped; see also the 15 Nov 2026 correction on #6460). Whether that matters for brand assets is not checked.
- **The archive is made only when configured.** The Drive copy is best effort and skipped when Drive is not set up (`media-original-archive.service.ts:30-35`). Whether it is configured in production is not verified (P-11).
- **Section 4 does not list profile images** among the data categories. That is a different gap and is not changed here.

## Not included, and why

- Railway's own volume snapshots and daily and weekly backups (`knowledge/platform/backups.md:15-16,19-23`) and the MongoDB Atlas rollback copy (`knowledge/platform/backups.md:70-72`; `scripts/backup/README.md:19`). The repo documents them, but whether they still hold member data, and for how long, is not verified. The Plan on #6460 says to name them only if Part 3 confirms them.
- Section 11 (transfers). The 3.3 R2 row says "Cloudflare global object storage (APAC edge)", and there is no Depot row. Where the backup bucket and the Depot runners sit is not recorded in the repo. 3.4 deals with the R2 wording (N-04).
- The location of the media bucket in production and whether avatars or evidence sit in a public bucket (comments of 15 Nov 2026 on #6460: "not known from the repo").
- The processor list in the code (`apps/api/src/legal-documents/data-processor-registry.ts`) has no R2 or Depot entry (3.4 draft, "What is true today"). This draft does not change code.
- Section 20. Whether its 30 days of advance notice apply to naming the two backup uses is the founder's or counsel's question (P-3). 3.3's Section 20 says that where a change materially affects your rights (it lists a new purpose, a new legal basis, a materially longer retention period and a new category of recipient) the notice is given "at least 30 days" before the change takes effect. This draft does not read it against these changes. It gives no legal advice.
- Section 6 and the Section 6 overlap paragraph. What the 30 days of backups mean against the retention periods of 3.3 is the founder's or counsel's reading (E-8).

## Header changes for 3.3.1

| Field (EN)                                               | Field (TH)                                            | Proposed                                                                                                          |
| -------------------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `**Version:** 3.3`                                       | `**เวอร์ชัน:** 3.3`                                   | 3.3.1                                                                                                             |
| `**Effective Date:**`, `**Last Updated:**` (21 Oct 2026) | `**วันที่มีผลบังคับใช้:**` (21 ตุลาคม 2569)           | ‹‹P-1: set at publication››                                                                                       |
| `**Supersedes:** Privacy Notice 3.2 (...)`               | `**ใช้แทน:** ประกาศความเป็นส่วนตัว ฉบับที่ 3.2 (...)` | Privacy Notice 3.3 (Effective 21 October 2026) / ประกาศความเป็นส่วนตัว ฉบับที่ 3.3 (มีผลบังคับใช้ 21 ตุลาคม 2569) |

If 3.3.1 is published before 3.4, the Supersedes line of 3.4 names 3.3.1, not 3.3.

## Publish path (all steps are the founder's go; none is taken by this file)

1. The founder replies to archive-0728 (A or B) and records whether Section 20's 30 days apply (P-3).
2. `BACKUP_RETENTION_DAYS=30` is set on the backup service, and `BACKUP_RETENTION_KEEP_KEYS` only on B (Plan, Part 6). The next night's prune line is read. Until then the "30 days" sentence is not true (P-4).
3. The run histories of the nightly job and the weekly drill are read, counts and dates only (P-5).
4. The wording is approved. Before publishing, a search of this file's proposed text for the marks `‹‹` must find only what the founder chose to keep as notes.
5. The app's bundled text and its hash pin must carry the same bytes as what is published: `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts` builds the bundled notice, and `apps/api/src/legal-documents/legal-baseline-hashes.ts:6-14` pins 3.3 with the comment "Publish the same bytes via Legal Management". Changing them is a code change outside this draft, with its own review.
6. Legal Management publishes the complete 3.3.1, English and Thai, with SHA-256 receipts. That is a production step.
