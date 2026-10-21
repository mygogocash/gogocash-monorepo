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

## 4. Store it (human step, not automated yet)

1. Upload the file to the private ops archive location in our own storage
   (for example `partner-reread-archive/YYYY-MM.ndjson`), with a 730-day
   lifecycle rule.
2. Download it back once and run the restore check on the downloaded copy.
3. Delete the local copy.
4. Confirm the database backup service also ran this month. This archive is
   not a database backup.

## Not automated yet

- No scheduled monthly job and no upload: both need the owner to choose the
  storage bucket and its access first.
- A `tracking_taps` row with no linked order is deleted 90 days after the tap
  (retention by order status, #3109), so archive each month soon after it
  ends, or its earliest taps are already gone.

## Related

- Nightly re-read and health alert: [involve-conversion-reconciliation-runbook.md](./involve-conversion-reconciliation-runbook.md)
- Kill switches: [knowledge/delivery/kill-switches.md](../knowledge/delivery/kill-switches.md)
