# Partner orders monthly archive (#3110)

Owner decision (2 Oct 2026): orders are never deleted, and a monthly archive
of orders, taps and missing-order claims is kept in our own file storage for
2 years. The archive carries the **member id only**: no names, emails, phone
numbers or addresses, and no raw partner payload.

The script reads one calendar month (UTC) of `conversions`, `tracking_taps`
and `missionorders` and writes one NDJSON row per record. Each row holds only
the allowlisted fields in `apps/api/src/withdraw/cronjob/partner-reread-archive.ts`:
kind, month, record id, member id, status, partner, the date, and for orders
the partner's order id, the shop id, currency, sale amount and payout.

## 1. Dry run (default, writes nothing)

```bash
# Counts only. Use a read-only MONGO_URI.
MONGO_URI='<read-only uri>' npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06
```

If any collection has more than 50,000 rows for the month the script stops
with exit code 3 instead of writing a partial archive.

## 2. Write the file (founder-authorized only)

```bash
MONGO_URI='<read-only uri>' npm --workspace=apps/api run archive:partner-reread-month -- \
  --month=2026-06 --apply --confirm --out=<private folder outside the repo>
```

- Without `--out` the file goes to a private folder under the system temp
  directory (`gogocash-partner-reread-archive/YYYY-MM.ndjson`), never into the
  repository. The file is owner-only (`600`), and an existing file for the
  same month is never overwritten.
- The script runs the restore check below on the file it wrote.
- Nothing is uploaded. Agents never run this against production.

## 3. Restore check

```bash
npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06 --verify=<file>
```

No database is needed. It reads the file back and confirms every line is a
row of that month, of a known kind, with a record id and only allowlisted
fields, then prints the counts per kind. Compare them with the dry-run counts.
A problem line names the line and the field, never the value.

## 4. Store it (automatic once switched on)

With `PARTNER_ARCHIVE_UPLOAD_ENABLED=1` on `gogocash-worker` (the `CRON_ENABLED`
owner), the worker stores the archive itself:

- **When:** daily at 05:15 Asia/Bangkok. Each run stores the previous calendar
  month (UTC), one month per run. Earlier months use the manual steps under
  "If the job is off".
- **Object:** `partner-reread-archive/YYYY-MM.ndjson` in the private archive
  bucket. It holds the same allowlisted rows as the script, with the same limit
  of 50,000 rows per collection. A month over the limit is not stored at all.
- **Upload:** at most 3 attempts, waiting 30 s and then 120 s between them. Each
  storage call gives up after 120 s. A stored month is never overwritten.
- **Read-back check:** after the upload the worker downloads the object and
  checks it: allowlisted fields only, the right month, the same SHA-256 and the
  same counts as the file it built.
- **Daily re-check, while it is the previous month:** each run handles only the
  previous calendar month (UTC). While a month is that month, its stored copy is
  downloaded and checked again each morning and is never rebuilt; a copy that
  fails the check is reported, never overwritten. The 05:15 run on the 1st is
  still the last day of the month before in UTC, so October is first stored at
  05:15 Bangkok on 2 November and checked each morning up to and including
  1 December. From 2 December the job reads November and never reads October
  again; to check an older month, download it and run the restore check
  (section 3).
- **Already stored during the run (412):** the upload is sent with
  `If-None-Match: *`, so storage refuses it with 412 (Precondition Failed) when
  the month was stored after this run looked for it, for example by a second
  worker or by a copy uploaded by hand at that moment. The job then writes
  nothing, checks the stored copy and reports the month as present
  (`partner_archive_present` or `partner_archive_present_unverified`), not as
  uploaded. A 412 is not retried and does not alert by itself; the check of the
  stored copy still can.
- **Alert:** a failed or unconfigured run emails super admins
  (`ops.archive.partner_orders_failed`), at most once a day per month. The worker
  log carries the month, the counts and a reason word only, never a member id, a
  file body, a key or an address. A good morning shows
  `partner_archive_uploaded month=YYYY-MM` (or `partner_archive_present`) and no
  `partner_archive_failed`.
- **Log lines:**
  - `partner_archive_uploaded`: stored, downloaded and checked this run.
  - `partner_archive_present`: already stored; it reads back and matches the
    SHA-256 recorded when the job stored it.
  - `partner_archive_present_unverified`: already stored and its rows pass the
    check, but the copy carries no recorded SHA-256, so the job cannot tell
    whether it changed after it was stored. A copy uploaded by hand ("If the job
    is off") looks like this. It does not alert, and it repeats each morning
    while that month is the previous month. Confirm it once: download it and
    run the restore check (section 3); its counts should match the ones printed
    when that copy was written.
  - `partner_archive_skipped`: switched on, but the settings are missing,
    invalid or name a refused bucket (the line names the settings, never their
    values). It alerts as not configured.
  - `partner_archive_failed`: the run failed with the reason word shown. It
    alerts.
- **A `stored_file_invalid` alert every morning:** the stored copy fails the
  check (a row of another month, an unknown field, a missing record id, or text
  that no longer matches the recorded SHA-256). The job never overwrites a
  stored month, so the alert repeats each morning while that month is the
  previous month. To clear it:
  1. Download the stored object and run the restore check (section 3) on it.
     Each problem names the line and the field, never the value. Keep the
     download private and delete it afterwards.
  2. While the month is still the previous month: the founder deletes the
     object in the Cloudflare dashboard. The next 05:15 run builds the month
     again from the database (as the database holds it that morning), stores
     it, reads it back and logs `partner_archive_uploaded`.
  3. Once the month is older: the job no longer reads it, so the alert stops.
     Delete the object, then store a good copy by hand (sections 2 and 3, then
     "If the job is off").
- **Off or misconfigured:** nothing is read or stored. Missing or invalid
  settings are reported as not configured, and so is an archive bucket whose
  name, ignoring case and surrounding spaces, equals the value of `R2_BUCKET` or
  `MONGO_BACKUP_R2_BUCKET`, or is one of `gogocash-catalog-production`,
  `gogocash-catalog-staging` or `gogocash-mongo-backups`. Those three names are
  refused even when the env settings are unset. The two media names come from
  the shared list in `apps/api/src/media/media-buckets.ts`, which the preview
  isolation check reads too, so a media bucket added there is refused here as
  well.

### Founder setup (names only, values never in chat or on a command line)

1. Cloudflare dashboard, R2: create a new bucket (suggested
   `gogocash-partner-archive`). Keep it private: no public access, no `r2.dev`
   URL, no custom domain.
2. On that bucket, add an object lifecycle rule: delete objects 730 days after
   upload (prefix `partner-reread-archive/`). This is the 2-year rule.
3. Create an R2 API token with Object Read and Write on that one bucket only.
4. Railway dashboard, service `gogocash-worker`, production: add
   `PARTNER_ARCHIVE_R2_ACCOUNT_ID`, `PARTNER_ARCHIVE_R2_ACCESS_KEY_ID`,
   `PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY` and `PARTNER_ARCHIVE_R2_BUCKET` in the
   dashboard's variable fields. Any time: the job ignores them while the switch
   is off. A variable staged with skip-deploys goes live at the next deploy of
   any kind.
5. After the release that adds this job is in production, set
   `PARTNER_ARCHIVE_UPLOAD_ENABLED=1` on `gogocash-worker`.

### If the job is off (manual upload)

1. Upload the file to the private archive bucket as
   `partner-reread-archive/YYYY-MM.ndjson`, with the 730-day lifecycle rule.
2. Download it back once and run the restore check (section 3) on the
   downloaded copy.
3. Delete the local copy.
4. Confirm the database backup service also ran this month. This archive is
   not a database backup.

## Not automated yet

- A `tracking_taps` row with no linked order is deleted 90 days after the tap
  (retention by order status, #3109), so archive each month soon after it
  ends, or its earliest taps are already gone.

## Related

- Nightly re-read and health alert: [involve-conversion-reconciliation-runbook.md](./involve-conversion-reconciliation-runbook.md)
- Kill switches: [knowledge/delivery/kill-switches.md](../knowledge/delivery/kill-switches.md)
