# #3093 — Merchant-order identity conflict repair

Shopee TH (and Trip.com) approvals were fenced on `adv_sub2`, which for those
networks is a **product name** or **booking type**, not the order id. Conflicts
landed in `quest_conversion_quarantine` with
`reason: merchant_order_identity_conflict` while the conversion row stayed
Pending.

Code fix: per-network order identity in
`apps/api/src/quest-task-engine/merchant-order-claim.ts` (Shopee = second part
of `adv_sub1`; Trip.com = booking id field; skip fence when unknown; Shopee
line items each get their own claim). Conflicts now log and ops-alert.

This runbook repairs rows already quarantined. It does **not** replace the
historical Involve re-read for months outside the nightly window — that is
**#3098**.

## Safety

- Dry-run is the default. `--dry-run` wins over `--apply`.
- Apply requires `--apply --confirm --confirm-target=<hosts>/<db>` matching the
  URI's host/db.
- Do not run apply from a cloud agent against production.
- Report prints hashed provider refs only — no order numbers, product names, or
  member ids.

## 1. Deploy the identity fix

Merge and promote the #3093 PR so new approvals use the corrected fence.

## 2. Dry-run the quarantine repair

From `apps/api`, with a **read-only** Mongo URI:

```sh
read -rs MONGO_URI && export MONGO_URI
npm run repair:merchant-order-quarantine
# or
npm run repair:merchant-order-quarantine -- --dry-run --limit=500
```

Record `planned`, `strategy` breakdown, and `merchantId` counts from the JSON
report. Expected: mostly `shopee_adv_sub1`, a few `trip_booking`.

## 3. Apply (founder/ops only)

With a read-write URI, after dry-run review:

```sh
npm run repair:merchant-order-quarantine -- \
  --apply --confirm --confirm-target=<hosts>/<db> --limit=500
```

Repeat until `planned` is 0. Each successful ingest marks the quarantine row
`resolved`. Idempotent: a second pass on already-credited conversions counts as
`duplicates` and still resolves the quarantine row.

## 4. Re-read partner status for forever-Pending months

Quarantine repair only re-applies payloads already stored on the quarantine
row. Orders whose **Approved** status never reached us (outside the 30-day /
4-month pull windows) need the Involve historical re-read — see **#3098**, or
admin "Refresh from partner" (#2889) / `reconcile:involve-pending-cohorts` with
a larger `--months=` once that work lands.

## 5. Verify

Read-only:

```js
db.quest_conversion_quarantine.countDocuments({
  reason: 'merchant_order_identity_conflict',
  status: 'pending',
})
```

Expect 0 (or only rows that still fail for a real cross-identity conflict).
Spot-check that previously stuck Shopee/Trip conversions moved off Pending.
