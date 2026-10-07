# Partner re-read monthly archive (#3110)

Redacted monthly snapshot of orders, taps, and missing-order claims for the
status-based re-read policy (#3127 C2). **Member id only** — no names, emails,
or phone numbers. Keep archives **2 years**.

## Default: dry-run (no prod, no R2)

```bash
# Counts only (still needs a read MONGO_URI):
MONGO_URI='<uri>' npm --workspace=apps/api run archive:partner-reread-month -- --month=2026-06

# Same, explicit dry-run:
MONGO_URI='<uri>' npm --workspace=apps/api run archive:partner-reread-month:dry -- --month=2026-06
```

Dry-run prints counts and does **not** write a file or upload to R2.

## Local apply (founder-authorized; still no R2)

Writes `apps/api/tmp/partner-reread-archive/YYYY-MM.ndjson` (gitignored) with
redacted rows only:

```bash
MONGO_URI='<uri>' npm --workspace=apps/api run archive:partner-reread-month -- \
  --month=2026-06 --apply --confirm
```

Do **not** run against production from an agent VM without founder yes.

## R2 upload (future / founder ops)

Full R2 upload is intentionally **not** wired in the first slice (large
payloads; needs bucket + retention lifecycle). When enabling:

1. Confirm dry-run counts for the month.
2. Write local NDJSON with `--apply --confirm`.
3. Upload to the ops archive prefix on the catalog/media R2 account
   (e.g. `partner-reread-archive/YYYY-MM.ndjson`), private, lifecycle 730 days.
4. Spot-check restore: download one month, confirm member ids resolve and no
   PII fields are present.
5. Confirm database backups still run (separate from this archive — see
   `knowledge/platform/backups.md`).

## Related

- Nightly status-based re-read: `docs/involve-conversion-reconciliation-runbook.md`
- Kill switch: `INVOLVE_RECONCILIATION_ENABLED=false`
- Health alert: `ops.conversion.partner_reread_unhealthy` (2 failed runs or 24 h of 0 rows)
