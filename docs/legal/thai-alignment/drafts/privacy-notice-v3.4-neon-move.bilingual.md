# Privacy Notice 3.4: the database move (working redline)

**Status:** working draft, NOT live product copy. Nothing here is published.
**Baseline:** Privacy Notice 3.3 (effective 21 October 2026), as the app builds
it in `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`. That text is not
edited here: a published baseline is never changed in place (see
[`README.md`](./README.md)).
**Effective date (item N-00, the notice header):** ‹‹P-5: set at publication››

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

The repo shows two places set up to hold a copy of the whole production database. An archive existed in R2 on 28 Jul 2026 (`knowledge/platform/backups.md:17`, "physical restore proven 2026-07-28"; `scripts/backup/README.md:107`), not verified since. A Depot runner holds a copy during a run; whether any copy stays after the run is P-21, and whether any run has happened is P-26. The repo documents more places that may hold member data. The processor registry in the code (`apps/api/src/legal-documents/data-processor-registry.ts`) lists Involve Asia, Optimise, PostHog, Firebase, Stripe, Salt Edge, RevenueCat, Google Analytics 4, Accesstrade, Meta Messenger, Google AdMob and Google Cloud Storage. It has no Railway, R2, Depot or Neon entry. Notice 3.3 has two Cloudflare R2 rows. Section 10.1 says: "Cloudflare R2 | Object storage, including data-export packages | Export packages". Section 11 says: "Cloudflare R2 | Cloudflare global object storage (APAC edge)". Neither names database backups. 3.3 does not name Depot, and it names Cloudflare nowhere else (the Thai rows are at the same places in `privacyNoticeMarkdown.ts`). So 3.3 does not name these places as
holding the member database. The founder decided on 14 Nov 2026 (#6460, option
A) to correct the notice now so that it names the R2 backups and the Depot
restore drill.

| Copy                                                                         | What the repo shows                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Evidence                                                                                                                                                 |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Nightly MongoDB archive in a private Cloudflare R2 bucket                    | A Railway cron job is configured to run every day at 17:00 UTC. It runs `mongodump --oplog` with no database or collection filter, so the archive holds the whole replica set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `scripts/backup/railway.json:12`, `scripts/backup/mongo-r2-backup.sh:341`, `knowledge/platform/backups.md` ("Offsite layer (R2)")                        |
| Weekly restore test on a Depot runner                                        | A scheduled workflow (Mondays, 05:00 UTC) holds a copy during a run; whether any copy stays after the run is P-21 (not verified), and whether any run has happened is not verified (P-26). A run downloads the latest archive from R2 and restores it into a throwaway MongoDB container on a `depot-ubuntu-24.04-4` runner. It checks the result, shreds the downloaded archive, and runs `docker rm -f` on the container. The container is started with no volume flags and the removal has no `-v`. Whether restored data stays in an anonymous Docker volume depends on the image: not verified. How long Depot keeps a runner is not stated in the repo (P-21). | `.depot/workflows/mongo-restore-drill.yml:9,33,69-74,315-323`                                                                                            |
| Railway's own backups and snapshots                                          | Railway keeps volume snapshots, and the MongoDB service in Railway production runs daily and weekly backup schedules plus manual snapshots. The repo does not state how long Railway keeps them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `knowledge/platform/backups.md:19-22`                                                                                                                    |
| MongoDB Atlas rollback copy                                                  | Documented as the rollback copy after the Railway cutover, on Atlas's own snapshot schedule. The Plan lists "anything left of the Atlas copy" in Stage 5 and the Atlas copy's deletion is #3037, which is open. Not verified whether it still holds member data. See P-12.                                                                                                                                                                                                                                                                                                                                                                                           | `scripts/backup/README.md:19`, `knowledge/platform/backups.md:70`, `docs/RECOVERY.md:13,40`, Plan on #2137 (Stage 5, line 306; the #3037 line, line 145) |
| Two PlanetScale databases from October (`gogocash-prod`, `gogocash-preview`) | The Plan records they were created on 6 and 7 Oct 2026 and that no teardown is recorded (item S0.17). Not verified whether they hold member data. See P-13.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Plan on #2137 (lines 27 and 211)                                                                                                                         |
| Parked Cloud Run rollback                                                    | The Plan lists it as parked, with an API built for MongoDB, to be retired on the founder's signal in Stage 5. Not verified whether it holds member data. See P-14.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Plan on #2137 (line 98); `knowledge/delivery/legacy-gcp.md` (cited by the Plan, not read for this draft)                                                 |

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

| Item                                                                                                | Fact                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Does the draft cover it?              | Open point |
| --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ---------- |
| The dump taken at the oplog position in the freeze, and the loader that fills the new Neon database | Freeze step 6: "Dump at that position. Load into a new, empty Neon database." (Plan, line 226.) The Plan does not say where the dump lives, which host runs the loader, or how long the dump is kept.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | No.                                   | P-15       |
| One forward rehearsal on the archive of 28 Jul 2026, after Gate A                                   | Stage 3: "After Gate A, one forward run on the 28 Jul 2026 archive." The archive rehearsal runs "in a separate throwaway project" (Plan, line 297; line 96 for the forward run). The archive is production data (`knowledge/platform/backups.md`). The Plan does not name the host or the project's region.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | No.                                   | P-16       |
| The final export after Stage 5                                                                      | "Keep one encrypted final export" (Plan, line 98). Period is P-10. Where it is held and by which processor is not stated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Period only (P-10).                   | P-17       |
| Logs                                                                                                | The Plan says only that where the customer web Worker's logs are stored "is set and verified" (line 251). Logs of Neon, Cloudflare, Depot and Railway are not covered anywhere in this draft.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | No.                                   | P-18       |
| Cloudflare as the front door, and the Workers track for the customer web                            | DNS, TLS, firewall and rate rules are "Already there" on Cloudflare (Plan, line 18) and DNS is proxied (`docs/RECOVERY.md:14`), so member traffic already passes through Cloudflare. The Plan moves the customer web to Workers, which "proxies personal data in transit" (line 251). 3.3 names Cloudflare only as R2 for export packages.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | No.                                   | P-19       |
| Neon branches                                                                                       | One project with branches `production` and `preview`. After `production` holds members, the founder alone makes a child branch of it, for a restore. A separate throwaway project holds synthetic data for the restart test and the timed copy (Plan, line 297). What `preview` holds after Gate A is not stated.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Neon as a processor only (N-01).      | P-20       |
| The way back (D4)                                                                                   | "After the switch the way back is a reverse replay (D4), offered inside the first 72 hours" (Plan, line 85). It moves member data from Postgres back to MongoDB. The Plan does not say which host runs it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | No. No row says that data moves back. | P-25       |
| Services already on Cloudflare                                                                      | The Plan lists "R2 media and image transforms, the admin MCP Worker" as already there (Plan, line 18). R2 media: the sources differ. `scripts/backup/README.md:36` says the media bucket holds "brand logos, avatars" and is publicly readable (`R2_PUBLIC_BASE_URL`). `knowledge/delivery/media-buckets.md:11` says only "uploaded catalog media". The code settles it for avatars. A member's profile avatar upload, `uploadProfileAvatar` (`apps/api/src/user/user.service.ts:2048-2075`), calls `storedMediaService.replace(file, MEDIA_FOLDER.PROFILE_AVATARS, ...)`. That calls `upload`, which sends the file to R2 with public access unless the folder is private (`apps/api/src/media/stored-media.service.ts:94-108`). Only `missing-orders` and `withdraw-slips` are private folders (`apps/api/src/media/media-folders.config.ts:55-58`). The R2 service has one bucket name, `R2_BUCKET` (`apps/api/src/media/r2-object-storage.service.ts:58-60,171`). So member avatars are written to the R2 media bucket, and the bucket is publicly readable. A LINE avatar is not uploaded: only LINE's own image URL is kept (`apps/api/src/auth/line-profile-avatar.ts:1-8`). Not verified: that production uses one bucket for every folder, and what the `missing-orders` and `withdraw-slips` folders hold (the names suggest member evidence). Image transforms: not verified. The admin MCP Worker is in the repo: `packages/admin-mcp/wrangler.jsonc` defines the Worker `gogocash-admin-mcp` with a KV namespace bound as `OAUTH_KV`, a custom-domain route on `mcp-admin-preview.gogocash.co`, and `GOGOCASH_API_URL` set to `https://api-preview.gogocash.co`. The config shown is the preview route and the preview API URL. Its entry file `packages/admin-mcp/src/worker.ts` acts as the OAuth server, passing the Access sign-in token to the MCP handler, only when the Access-for-SaaS secrets are set (`hasAccessOAuthConfig`, `worker.ts:74`); otherwise it handles the request without that OAuth layer (`worker.ts:77`). What passes through it, and what the KV store holds, is not verified. A separate private R2 bucket keeps the monthly orders archive (`apps/api/src/withdraw/cronjob/partner-archive-storage.ts:1-3`): what it holds is not verified. | No.                                   | P-19       |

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

## How the proposed text is marked

Every cell and sentence of the proposed text (N-01 to N-08, English and Thai) is
in exactly one of two states. There is no third state.

1. Entirely outside any mark. Every word of it is true today and backed by a
   repo line. It is listed in the table "Proposed text that is true today".
2. Entirely inside one mark that wraps the whole cell or the whole sentence. The
   label lists every open point and decision the text depends on. The inner text
   is the wording as it would be published if those points resolve as planned.
   Where no publishable wording can be written yet, the inner text is a short
   bracketed placeholder such as "[retention wording: N-05]", so it cannot ship.
   What each point waits for is in the open-points table, not in the mark.

If every mark and its content were removed, a row could be left with only its
name. That row is then simply not published.

### Proposed text that is true today

| Cell (English and Thai)                                                                              | Where it appears | Evidence                                                                                                                                                                                              |
| ---------------------------------------------------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Railway MongoDB" (the processor name)                                                               | N-01, N-03       | `docs/RECOVERY.md:13` (database row), `knowledge/platform/backups.md:67-68`                                                                                                                           |
| "Cloudflare R2 (database backups)" (the processor name; Thai "Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)") | N-02, N-03, N-07 | `knowledge/platform/backups.md:17,25` (the offsite R2 layer), `scripts/backup/README.md:48,107` (no public access; the archive in the bucket). `scripts/backup/railway.json:12` is the schedule only. |
| "Depot" (the processor name)                                                                         | N-02, N-03, N-07 | `.depot/workflows/mongo-restore-drill.yml:33` (runs on a Depot runner)                                                                                                                                |

## Open points

Each placeholder below waits for one answer. This is the gate for 3.4. Before 3.4 is published, a search for the placeholder marks in the proposed text of this file must find nothing. The proposed text is the effective-date line at the top (item N-00, the notice header), N-01 to N-03, N-05 and N-08. The N-07 rows have their own gate ("Publish path for the #6460 correction"). This table is swept as well: every point is closed, or confirmed as working-note-only. Marks in the README and in the other drafts are not part of either gate.

| #    | Placeholder                                                                                                                                                                                                                                                                     | Waits for                                                                                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P-1  | The Railway region of the API, the worker and MongoDB                                                                                                                                                                                                                           | The founder's reading of Railway (Stage 0, item S0.1)                                                                                                                                                                                                                                                                    |
| P-2  | Where Neon keeps history and backups, its sub-processor list, the history window, read replicas and snapshots, the region of compute and storage (the Plan states a direction, not a recorded check of the region), and the contracting party's legal name as in the signed DPA | Neon's written answers (Stage 0, item S0.14); the value of the window setting under D1                                                                                                                                                                                                                                   |
| P-3  | The R2 location wording                                                                                                                                                                                                                                                         | The founder's reading of the bucket settings (with S0.1). Plan line 51 supports "location is not guaranteed". "Best-effort" is the #6351 acceptance criterion's wording, and how R2 places data is unsourced (Cloudflare's documents were not checked).                                                                  |
| P-4  | Whether Section 20's 30 days apply to the #6460 correction and to 3.4                                                                                                                                                                                                           | The founder's or counsel's reading, recorded before Gate A. Open. It is in every label of the N-07 rows and in no 3.4 label.                                                                                                                                                                                             |
| P-5  | The effective date, and the date of the database move (every use of that phrase in the proposed text)                                                                                                                                                                           | Publication                                                                                                                                                                                                                                                                                                              |
| P-6  | The region of Depot's runners                                                                                                                                                                                                                                                   | The founder's reading of the Depot settings                                                                                                                                                                                                                                                                              |
| P-7  | The sentence in N-05 that an erasure is applied again after a restore                                                                                                                                                                                                           | The founder's confirmation. It is a new promise to members, so it is his to make. Nothing in the backup scripts, the drill or the backup notes replays an erasure today. The Plan builds the replay in Stage 3. Plan line 300: the drill deletes restored data with its volume, and each restore replays erasures first. |
| P-8  | The Cloudflare product that holds callbacks, the longest hold (the Plan sets "at most 14 days" for a hold not yet built, Plan line 301), the place of processing, whether LINE message content is held, and that the hold is provisional until it is built                      | Stage 3, when the product is built "May be outside Thailand" has no source in the repo or the Plan, and stays inside its mark. P-22 is in the callback labels because a Cloudflare product needs an agreement.                                                                                                           |
| P-9  | The list of notice categories that a full database copy holds (N-01, N-02)                                                                                                                                                                                                      | The founder, against the data model. The draft lists 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7.                                                                                                                                                                                               |
| P-10 | How long each backup set is kept on the publication date, and what remains after the MongoDB service is deleted: MongoDB archives in R2, Railway's own backups and snapshots, the final export after Stage 5                                                                    | The change that sets `BACKUP_RETENTION_DAYS` to 30 in production (a production variable, the founder's go), Railway's stated period, and the founder's decision on the final export                                                                                                                                      |
| P-11 | Whether backups are encrypted, and how                                                                                                                                                                                                                                          | The founder's confirmation. The repo does not show it.                                                                                                                                                                                                                                                                   |
| P-12 | Whether the Atlas rollback copy still exists and holds member data                                                                                                                                                                                                              | A read-only check of Atlas by the founder, and #3037. Working-note-only: no mark in the proposed text, because it decides whether a row is needed.                                                                                                                                                                       |
| P-13 | Whether the two PlanetScale databases still exist and hold member data                                                                                                                                                                                                          | The founder's keep or delete decision (S0.17). Working-note-only: no mark in the proposed text, because it decides whether a row is needed.                                                                                                                                                                              |
| P-14 | Whether the parked Cloud Run rollback holds member data                                                                                                                                                                                                                         | The founder's reading of the parked service; Stage 5. Working-note-only: no mark in the proposed text, because it decides whether a row is needed.                                                                                                                                                                       |
| P-15 | Where the freeze dump lives, which host runs the loader, and how long the dump is kept                                                                                                                                                                                          | Stage 3 design. Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                                                                                                                                  |
| P-16 | The host, project and region of the rehearsal on the 28 Jul 2026 archive, and whether a rehearsal copy of production data is made after Gate A (Neon holds synthetic data only until then)                                                                                      | Stage 3 design and Neon's answers (P-2)                                                                                                                                                                                                                                                                                  |
| P-17 | Where the final export is held and which processor holds it                                                                                                                                                                                                                     | The founder's decision at Stage 5. Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                                                                                                               |
| P-18 | Where logs are stored for each processor (Neon, Cloudflare, Depot, Railway)                                                                                                                                                                                                     | Each vendor's settings, read by the founder. Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                                                                                                     |
| P-19 | Whether the notice names Cloudflare as the front door for member traffic, the Workers track for the customer web, and the other Cloudflare services the Plan lists as already there (R2 media and image transforms, the admin MCP Worker, the private orders archive bucket)    | The founder's reading; Stage 3. Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                                                                                                                  |
| P-20 | Neon's two branches and restore branches: what `preview` holds after Gate A                                                                                                                                                                                                     | The founder, at Gate A. Working-note-only: no mark in the proposed text, because it decides whether a row is needed.                                                                                                                                                                                                     |
| P-21 | How long Depot keeps a runner and the data on its disk, and whether the restored data stays in a Docker volume                                                                                                                                                                  | Depot's documentation or settings, read by the founder Plan line 300 says the drill deletes restored data with its volume; the workflow runs `docker rm -f` without `-v` (`mongo-restore-drill.yml:315-323`).                                                                                                            |
| P-22 | Whether a written agreement exists with Depot and with Cloudflare for R2, so that the rows for them can be published (3.3 Section 10.1 says each processor is bound by one)                                                                                                     | The founder, from the contracts. Not verified here.                                                                                                                                                                                                                                                                      |
| P-23 | What the R2 archives kept past the periods of 3.3 Section 6 and Section 4.8 mean for 3.3                                                                                                                                                                                        | The founder's or counsel's reading. Working-note-only: no mark in the proposed text, because it decides whether or when text is published.                                                                                                                                                                               |
| P-24 | Whether and when nightly PostgreSQL dumps exist, in two Cloudflare accounts                                                                                                                                                                                                     | Gate A, the switch and the Stage 3 backup job (Plan, line 51 for the timing and line 299 for the two accounts)                                                                                                                                                                                                           |
| P-25 | The way back: after the switch, a reverse replay from Postgres to MongoDB, offered inside the first 72 hours (D4). Where that data moves and which host runs the replay.                                                                                                        | The Stage 3 design of the way back (Plan, lines 85 and 132). Working-note-only: no mark in the proposed text, because it will need a row once known.                                                                                                                                                                     |
| P-26 | Whether the nightly MongoDB backup job and the weekly restore drill have run in the last month. The R2 and Depot rows state what they do.                                                                                                                                       | The founder, from Railway and Depot run history, read-only                                                                                                                                                                                                                                                               |

---

## N-01: Section 10.1, the database processor

Today the table has one database row, "Railway MongoDB". From the switch the
primary database is Neon. Between publication and the switch both are true: the
data is still on Railway MongoDB, and Neon holds rehearsal copies.

**EN: replace the "Railway MongoDB" row with these two rows**

| Processor                            | Function                                                                                                                                                                                                                                                                             | Data involved                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| ‹‹P-2, D2: Neon (Databricks, Inc.)›› | ‹‹P-5, P-16, D2: Primary database (PostgreSQL) from the date of the database move, replacing Railway MongoDB. Before that date it holds copies used to rehearse the move.››                                                                                                          | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |
| Railway MongoDB                      | ‹‹P-5, P-10, D4: Primary database until the date of the database move, then kept read-only for a period after the move (30 days in the plan), and deleted only on a separate decision. [wording on the backups, snapshots, archives and final export that remain after that: N-05]›› | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |

**TH: แทนที่แถว "Railway MongoDB" ด้วยสองแถวนี้**

| ผู้ประมวลผล                          | หน้าที่                                                                                                                                                                                                                                                                                | ข้อมูลที่เกี่ยวข้อง                                                               |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ‹‹P-2, D2: Neon (Databricks, Inc.)›› | ‹‹P-5, P-16, D2: ฐานข้อมูลหลัก (PostgreSQL) นับตั้งแต่วันที่ย้ายฐานข้อมูล ใช้แทน Railway MongoDB ก่อนวันดังกล่าวใช้เก็บสำเนาสำหรับซ้อมการย้ายฐานข้อมูล››                                                                                                                               | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |
| Railway MongoDB                      | ‹‹P-5, P-10, D4: ฐานข้อมูลหลักจนถึงวันที่ย้ายฐานข้อมูล หลังจากนั้นเก็บไว้แบบอ่านอย่างเดียวเป็นระยะเวลาหนึ่งหลังการย้าย (30 วันตามแผน) และจะลบก็ต่อเมื่อมีการตัดสินใจแยกต่างหาก [ถ้อยคำเรื่องข้อมูลสำรอง สแนปช็อต ไฟล์เก็บถาวร และไฟล์ส่งออกขั้นสุดท้ายที่ยังคงอยู่หลังจากนั้น: N-05]›› | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |

Why not only "4.1, 4.2": 3.3 says the invite-visit records of 4.8 live in "our
own database" (3.3, Section 4.8), so a full copy holds them too. 3.3's own row
says "4.1, 4.2" and is inherited. The other categories in P-9 are the draft's
reading and are not verified here. Neon's status as a processor acting on our
instructions is the open decision D2. Before Gate A, Neon holds synthetic data
only (P-16).

## N-02: Section 10.1, more rows

The R2 and Depot rows describe backups and a restore drill that the repo shows as configured; whether they have run is P-26. They are for 3.4. The #6460 correction publishes its own rows in N-07. If the correction ships first, the R2 and Depot rows already exist in the published notice, and in 3.4 the rows below replace the N-07 rows. The callback row is new with the move. The existing
"Cloudflare R2" row covers export packages only and stays. Other places that may
hold member data are in "What is true today" and "Copies made during the move";
they are not yet rows here.

**EN: add these rows**

| Processor                                                            | Function                                                                                                                                                                                                                                                                         | Data involved                                                                                                                                            |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (database backups)                                     | ‹‹P-26, P-24, P-5, P-10, P-22: Nightly backups of the database in a private bucket. Today each backup is an archive of the MongoDB database. From the date of the database move there are also nightly PostgreSQL dumps, in two Cloudflare accounts. [retention wording: N-05]›› | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7››                                                                            |
| Depot                                                                | ‹‹P-26, P-21, P-22: Build and test runners. Every week a runner restores the latest backup into a temporary database container to check that it works. It then tries to remove the container and the downloaded backup.››                                                        | ‹‹P-9: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7››                                                                            |
| ‹‹P-8, P-22: Cloudflare (hold for partner and messaging callbacks)›› | ‹‹P-8, P-22: During the database move, holding notifications that partner networks and messaging services send us, for at most 14 days, then delivering them.››                                                                                                                  | ‹‹P-8, P-22: Transaction references and the content of the notification. For Messenger: the sender ID and message body. For LINE: account identifiers.›› |

**TH: เพิ่มแถวเหล่านี้**

| ผู้ประมวลผล                                                                  | หน้าที่                                                                                                                                                                                                                                                                             | ข้อมูลที่เกี่ยวข้อง                                                                                                               |
| ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                                         | ‹‹P-26, P-24, P-5, P-10, P-22: การสำรองฐานข้อมูลรายคืนในที่เก็บข้อมูลส่วนตัว ปัจจุบันข้อมูลสำรองแต่ละครั้งเป็นไฟล์เก็บถาวรของฐานข้อมูล MongoDB นับตั้งแต่วันที่ย้ายฐานข้อมูลจะมีไฟล์สำรอง PostgreSQL รายคืนด้วย ในบัญชี Cloudflare สองบัญชี [ถ้อยคำเรื่องระยะเวลาเก็บรักษา: N-05]›› | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล››                                                 |
| Depot                                                                        | ‹‹P-26, P-21, P-22: เครื่องสำหรับสร้างและทดสอบระบบ ทุกสัปดาห์เครื่องจะกู้คืนข้อมูลสำรองล่าสุดลงในคอนเทนเนอร์ฐานข้อมูลชั่วคราวเพื่อตรวจสอบว่าใช้งานได้ แล้วจึงพยายามลบคอนเทนเนอร์และข้อมูลสำรองที่ดาวน์โหลดมา››                                                                      | ‹‹P-9: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล››                                                 |
| ‹‹P-8, P-22: Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ)›› | ‹‹P-8, P-22: ระหว่างการย้ายฐานข้อมูล พักการแจ้งเตือนที่เครือข่ายพันธมิตรและบริการส่งข้อความส่งมาให้เราไว้ไม่เกิน 14 วัน แล้วจึงส่งต่อ››                                                                                                                                             | ‹‹P-8, P-22: เลขอ้างอิงธุรกรรมและเนื้อหาของการแจ้งเตือน สำหรับ Messenger: รหัสผู้ส่งและเนื้อหาข้อความ สำหรับ LINE: ตัวระบุบัญชี›› |

The notice text carries no citations, so the sources are here: the LINE row says
"Account identifiers" and the Meta / Messenger row says "Customer sender ID,
message body, message timestamps" (3.3, Section 10.1). The callback row follows
the Plan's "Callbacks during the freeze" table on #2137 and its rule that the
hold "stores each callback encrypted for at most 14 days" (Plan, "Rules the
Parts must follow", line 301). Held: affiliate postbacks (Involve, Accesstrade,
Optimise), LINE messaging and Messenger. Held only under conditions: the Salt
Edge bank link and partner events. Not held: Stripe and RevenueCat. The Plan says
Stage 3 rebuilds the list from the route inventory, and the Cloudflare product
that holds the callbacks is not built or chosen, so the row is provisional and
its categories may change (P-8). The earlier draft said "payment notifications";
the Plan does not support that.

## N-03: Section 11, the transfer rows

A region is stated only where it is confirmed. The Plan states Neon in AWS
Singapore (`aws-ap-southeast-1`) as the founder's direction and says Neon fixes
the region of compute and storage (Plan, line 49). Plan line 49 attaches
"checked 14 Nov 2026" to "Postgres 18.7", not to the region, and no recorded
check of the region was found, so the region is inside a mark (P-2). Plan line 51 says "R2 has no Asia-Pacific jurisdiction, so its location is not guaranteed". "Best-effort" is the wording of the #6351 acceptance criterion, not a source on how R2 places data; how R2 places data is unsourced here, because Cloudflare's documents were not checked.

**EN: five rows. Neon and Railway MongoDB replace the existing "Railway MongoDB" row. R2 (database backups), the callback hold and Depot are added.**

| Processor                                                            | Destination country / region                                                                                                                                        |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ‹‹P-2, D2: Neon (Databricks, Inc.)››                                 | ‹‹P-2: Singapore (AWS `ap-southeast-1`). [wording on where history, backups, read replicas and snapshots are kept, and the countries of its sub-processors]››       |
| Railway MongoDB                                                      | ‹‹P-1, P-5, P-10, D4: [the Railway region], until the MongoDB service is deleted on a separate decision, planned for 30 days after the date of the database move.›› |
| Cloudflare R2 (database backups)                                     | ‹‹P-3: [the location Cloudflare states for the bucket]. R2 places data on a best-effort basis, so this is not a guaranteed location.››                              |
| ‹‹P-8, P-22: Cloudflare (hold for partner and messaging callbacks)›› | ‹‹P-8, P-22: Processed on Cloudflare's network, which may be outside Thailand.››                                                                                    |
| Depot                                                                | ‹‹P-6: [the region of the runners]››                                                                                                                                |

**TH: ห้าแถว แถว Neon และแถว Railway MongoDB แทนที่แถว "Railway MongoDB" เดิม ส่วน R2 (ข้อมูลสำรองฐานข้อมูล) การพักการแจ้งเตือน และ Depot เป็นแถวที่เพิ่มเข้ามา**

| ผู้ประมวลผล                                                                  | ประเทศ / ภูมิภาคปลายทาง                                                                                                                          |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| ‹‹P-2, D2: Neon (Databricks, Inc.)››                                         | ‹‹P-2: สิงคโปร์ (AWS `ap-southeast-1`) [ถ้อยคำเรื่องสถานที่เก็บประวัติข้อมูล ข้อมูลสำรอง read replica และสแนปช็อต และประเทศของผู้ประมวลผลช่วง]›› |
| Railway MongoDB                                                              | ‹‹P-1, P-5, P-10, D4: [ภูมิภาคของ Railway] จนกว่าบริการ MongoDB จะถูกลบตามการตัดสินใจแยกต่างหาก ซึ่งตามแผนคือ 30 วันหลังวันที่ย้ายฐานข้อมูล››    |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล)                                         | ‹‹P-3: [สถานที่ที่ Cloudflare ระบุสำหรับ bucket] ทั้งนี้ R2 จัดวางข้อมูลตามความพยายามอย่างดีที่สุด จึงไม่ใช่สถานที่ที่รับประกัน››                |
| ‹‹P-8, P-22: Cloudflare (การพักการแจ้งเตือนจากพันธมิตรและบริการส่งข้อความ)›› | ‹‹P-8, P-22: ประมวลผลบนเครือข่ายของ Cloudflare ซึ่งอาจอยู่นอกประเทศไทย››                                                                         |
| Depot                                                                        | ‹‹P-6: [ภูมิภาคของเครื่องที่ใช้]››                                                                                                               |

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

> ‹‹P-10, P-24, P-5: From the date of the database move, new database backups are kept for 30 days, then deleted.››
> ‹‹P-10, P-5: [wording on the MongoDB backups made before that date, in R2 and the backups and snapshots at Railway, and on the final export after the MongoDB database is removed]››
> ‹‹P-2, D1, P-5: From the date of the database move, the database provider keeps a rolling history of changes for up to 30 days to restore the database after a fault.››
> ‹‹P-11: [wording on whether backups are encrypted, and how]››
> ‹‹P-7: When you ask us to erase your data, the erasure is applied again after any restore from a backup.››

**TH: เพิ่มต่อจากข้อดังกล่าว**

Thai text pending a Thai reader: the 30-day sentence, the P-10 clause and the
P-11 clause have changed in English and the old Thai is withdrawn. Their marks
below hold a bracketed placeholder.

> ‹‹P-10, P-24, P-5: [Thai text pending a Thai reader: the 30-day sentence]››
> ‹‹P-10, P-5: [Thai text pending a Thai reader: the clause on earlier MongoDB backups and the final export]››
> ‹‹P-2, D1, P-5: นับตั้งแต่วันที่ย้ายฐานข้อมูล ผู้ให้บริการฐานข้อมูลเก็บประวัติการเปลี่ยนแปลงแบบต่อเนื่องไว้ไม่เกิน 30 วัน เพื่อใช้กู้คืนฐานข้อมูลเมื่อเกิดข้อขัดข้อง››
> ‹‹P-11: [Thai text pending a Thai reader: the clause on encryption of backups]››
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
country is Singapore for Neon and unconfirmed for Railway (P-1), and the naming of R2 backups and Depot, which the repo shows as configured (P-26), in the #6460 correction) and a materially longer retention period (N-05 and
P-10, where today's archives have no deletion time). Whether the correction is a
new category of recipient, or the correction of an omission, and whether any
retention wording counts as longer, are open. This is P-4: the founder or
counsel records the reading before Gate A. This draft takes no position.

## N-07: the #6460 correction of 3.3

The founder chose option A on #6460: correct the notice now, ahead of 3.4, so
that it names the nightly R2 backup and the Depot restore drill. The correction
publishes the rows below. The rows of N-02 and N-03 are for 3.4 only. Each cell
is wholly inside one mark, and P-4 is in every label because whether the 30
days of notice of Section 20 apply to the correction is open.

The erasure sentence of N-05 (P-7) is not part of the correction: it is not true
today. Neither are the PostgreSQL dump sentence (P-24) and the 30-day sentence
of N-05. Neon and the callback hold are not part of it. The Atlas copy, the
PlanetScale databases and the Cloud Run rollback are not part of it until P-12
to P-14 are answered. Cloudflare as the front door (DNS is proxied today,
`docs/RECOVERY.md:14`) is not part of it until P-19 is answered. Its version
number and effective date are the founder's. Its timing depends on P-4.

**The rows 3.3 already has for R2.** Section 10.1 of 3.3 says: "Cloudflare R2 |
Object storage, including data-export packages | Export packages". That row
stays as it is, and the backups row below is added beside it. Section 11 of 3.3
says: "Cloudflare R2 | Cloudflare global object storage (APAC edge)". The new
Section 11 row below says the location is not guaranteed, so it would sit next
to an "APAC edge" row. N-04 says the existing R2 row takes the P-3 wording. It is
the founder's choice whether the correction edits the existing Section 11 row to
the P-3 wording in the same publish, or leaves it and publishes both rows. In
the second case the published notice has two R2 rows that describe the location
differently.

**Retention in the correction (the founder's choice).** 3.3 Section 12 lists
"Backup and recovery procedures" with no period. The N-05 retention clauses are
about the time after the database move, so they supply no wording for the
correction.

- Option 1: publish the R2 row without a retention sentence. The row states no
  period, as 3.3 Section 12 does today, and the period follows in 3.4. The
  optional clause in the R2 cell is dropped.
- Option 2: wait for a period. The correction publishes the R2 row with a
  retention sentence once P-10 is answered. P-10 waits for a production variable
  change gated by #3038 and the decision on the 28 Jul 2026 archive. The
  optional clause is filled in.
  This draft decides neither.

**EN: add these rows to Section 10.1 of 3.3**

| Processor                        | Function                                                                                                                                                                                                                       | Data involved                                                                      |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| Cloudflare R2 (database backups) | ‹‹P-26, P-22, P-10, P-4: Nightly backups of the database in a private bucket. Each backup is an archive of the MongoDB database. [optional retention clause, the founder's choice: see N-07]››                                 | ‹‹P-9, P-4: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |
| Depot                            | ‹‹P-26, P-21, P-22, P-4: Build and test runners. Every week a runner restores the latest backup into a temporary database container to check that it works. It then tries to remove the container and the downloaded backup.›› | ‹‹P-9, P-4: 4.1, 4.2, 4.8 and the database-stored parts of 4.3, 4.4, 4.5 and 4.7›› |

**EN: add these rows to Section 11 of 3.3**

| Processor                        | Destination country / region                                                                                                                |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (database backups) | ‹‹P-3, P-4: [the location Cloudflare states for the bucket]. R2 places data on a best-effort basis, so this is not a guaranteed location.›› |
| Depot                            | ‹‹P-6, P-4: [the region of the runners]››                                                                                                   |

**TH: เพิ่มแถวเหล่านี้ในข้อ 10.1 ของ 3.3**

| ผู้ประมวลผล                          | หน้าที่                                                                                                                                                                                                             | ข้อมูลที่เกี่ยวข้อง                                                                    |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล) | ‹‹P-26, P-22, P-10, P-4: การสำรองฐานข้อมูลรายคืนในที่เก็บข้อมูลส่วนตัว ข้อมูลสำรองแต่ละครั้งเป็นไฟล์เก็บถาวรของฐานข้อมูล MongoDB [ข้อความเรื่องระยะเวลาเก็บรักษา เป็นทางเลือกของผู้ก่อตั้ง: ดู N-07]››              | ‹‹P-9, P-4: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |
| Depot                                | ‹‹P-26, P-21, P-22, P-4: เครื่องสำหรับสร้างและทดสอบระบบ ทุกสัปดาห์เครื่องจะกู้คืนข้อมูลสำรองล่าสุดลงในคอนเทนเนอร์ฐานข้อมูลชั่วคราวเพื่อตรวจสอบว่าใช้งานได้ แล้วจึงพยายามลบคอนเทนเนอร์และข้อมูลสำรองที่ดาวน์โหลดมา›› | ‹‹P-9, P-4: ข้อ 4.1, 4.2, 4.8 และส่วนของข้อ 4.3, 4.4, 4.5 และ 4.7 ที่เก็บในฐานข้อมูล›› |

**TH: เพิ่มแถวเหล่านี้ในข้อ 11 ของ 3.3**

| ผู้ประมวลผล                          | ประเทศ / ภูมิภาคปลายทาง                                                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare R2 (ข้อมูลสำรองฐานข้อมูล) | ‹‹P-3, P-4: [สถานที่ที่ Cloudflare ระบุสำหรับ bucket] ทั้งนี้ R2 จัดวางข้อมูลตามความพยายามอย่างดีที่สุด จึงไม่ใช่สถานที่ที่รับประกัน›› |
| Depot                                | ‹‹P-6, P-4: [ภูมิภาคของเครื่องที่ใช้]››                                                                                                |

## N-08: Section 4.8, the database host

3.3, Section 4.8, says: "We store it in our own database, hosted by Railway
(Sections 10.1 and 11)". English is at `currentPrivacyNoticeMarkdown.ts:73`
and Thai at `:99`. No other sentence of 3.3 names the database host. From the
switch the database is Neon, so the sentence is wrong from that date.

**EN: replace "hosted by Railway (Sections 10.1 and 11)" with**

> ‹‹P-2, D2, P-5, P-10, D4: hosted by Neon from the date of the database move, and before that date by Railway, which keeps a read-only copy and backups for a time after it (Sections 10.1 and 11)››

**TH: แทนที่ "ซึ่งให้บริการโดย Railway (ข้อ 10.1 และข้อ 11)" ด้วย**

> ‹‹P-2, D2, P-5, P-10, D4: ซึ่งให้บริการโดย Neon นับตั้งแต่วันที่ย้ายฐานข้อมูล และก่อนวันดังกล่าวโดย Railway ซึ่งยังเก็บสำเนาแบบอ่านอย่างเดียวและข้อมูลสำรองไว้ระยะหนึ่งหลังจากนั้น (ข้อ 10.1 และข้อ 11)››

---

## Publish path for 3.4

1. The founder settles P-1 to P-26 and the wording. A native reader checks the
   Thai, including every clause marked "Thai text pending a Thai reader".
2. A second PR fills the placeholders in this file. Every mark is replaced by its
   resolved wording, or its cell is dropped. A row whose marks all drop out is
   left with only its name and is not published. The open-points table is swept
   as well as the marks.
3. Fold N-01 to N-05 and N-08 into complete English and Thai 3.4 drafts in
   Legal Management, verify the SHA-256 receipts, and publish. N-07 is the
   earlier correction of 3.3 and follows the founder's decision on P-4.
4. Add the 3.4 pin beside `PRIVACY_3_3_CONTENT_SHA256` in
   `apps/api/src/legal-documents/legal-baseline-hashes.ts`, and the bundled
   copy in `apps/app/src/legal/`, as was done for 3.3. Update the processor registry in `apps/api/src/legal-documents/data-processor-registry.ts` when a row is published.
5. The repo shows that an archive existed in R2 on 28 Jul 2026, not verified since, and that the Depot drill is scheduled and holds a copy during a run; whether any copy stays after the run is P-21, and whether it has run is P-26. This step is about the new copies only. No
   personal data is copied to Neon, and no real PostgreSQL dump is made or
   restored on a Depot runner, before 3.4 is published and the data processing
   agreement with Neon is signed. Until then Neon holds synthetic data only.
   Decisions D2 (Neon as a processor) and D10 (the legacy rows) are also
   answered before any production copy.
6. Order of work before Gate A: the Stage 3 designs behind P-15 to P-20 and P-25
   are settled and their rows added to the proposed text before Gate A, because
   the Plan requires the notice to name every processor that touches the copy
   before any production copy.

## Publish path for the #6460 correction

The correction does not wait for the 3.4 points. Its gate is its own.

1. Marks the correction needs resolved, from the N-07 labels: P-3 (the R2
   location), P-4 (whether Section 20's 30 days apply), P-6 (the Depot region),
   P-9 (the data categories), P-21 (how long Depot keeps a runner), P-22 (written
   agreements with Depot and Cloudflare for R2) and P-26 (the job and the drill
   have run in the last month). P-10 is needed only if the optional retention
   clause is published (Option 2 in N-07); under Option 1 the clause is dropped.
2. The correction's own sweep: a search for marks inside the N-07 rows only.
   It must find nothing before the correction is published. The points P-1, P-2,
   P-5, P-7, P-8, P-11 to P-20, P-23 to P-25 and decisions D1, D2 and D4 do not
   block it, because no N-07 label carries them.
3. Open questions for the founder, which the repo cannot answer: whether the
   correction is a new version number and what that number is; its effective
   date; and whether members must accept it again (not decided here; the
   re-acceptance gate is `apps/app/src/legal/LegalReacceptanceGate.tsx`).
4. What changes when notice text is published, as 3.3 shows:
   - the bundled copy: `apps/app/src/legal/currentPrivacyNoticeMarkdown.ts`
     builds 3.3 by string replacements over the base text in
     `privacyNoticeMarkdown.ts` (`applyPrivacyNotice33`, line 443; the export at
     line 525);
   - the version, hash and dates in `apps/app/src/legal/bundledLegalDocuments.ts`
     (lines 25-35, where 3.3 and its SHA-256 are listed);
   - the pin `PRIVACY_3_3_CONTENT_SHA256` in
     `apps/api/src/legal-documents/legal-baseline-hashes.ts` (line 13);
   - the processor registry `apps/api/src/legal-documents/data-processor-registry.ts`,
     which has no R2, Depot or Neon entry;
   - the admin step: Legal Management (`apps/admin/src/components/legal/LegalManagement.tsx`)
     and the API route `POST admin/legal-documents/:slug/drafts/:id/publish`
     (`apps/api/src/legal-documents/legal-document-admin.controller.ts`, line 91),
     after complete English and Thai drafts are created and their SHA-256
     receipts verified (`docs/legal/thai-alignment/drafts/README.md`, lines 8 and 43).
5. Neither the 3.4 draft nor this correction publishes anything by itself:
   publishing is the founder's step.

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
- What passes through the admin MCP Worker and what its KV store holds, whether image transforms touch member data, and whether the private orders archive bucket holds member data.
- Which host runs the reverse replay of the way back.
- Whether any local dump or clone of production data exists on an operator's machine: the repo does not show it.
