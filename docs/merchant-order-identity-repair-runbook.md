# Merchant-order identity repair runbook (#3093)

Shopee TH and Trip.com approvals were held on Pending because the
merchant-order fence read `adv_sub2` as the order number. For Shopee TH that
field is the product name; for Trip.com it is the booking type
(`FlightInternate`, `HotelInternate`, `Activity`, `Bundle`). Two customers who
bought the same product looked like one order, and only the first approval was
paid. Each blocked update went to `quest_conversion_quarantine` with
`reason: 'merchant_order_identity_conflict'`, with no log and no alert.

## What the code fix does

`apps/api/src/quest-task-engine/merchant-order-claim.ts` now finds the real
order per network:

- **Shopee:** the order is the second part of `adv_sub1`
  (`checkout_id | order_id`). Each order line gets its own claim (order plus
  the conversion's own id), so lines of one order never block each other.
- **Trip.com:** the booking is the first `adv_sub1` to `adv_sub5` value that is
  a booking id, never the booking type. One claim per booking.
- **Others:** `adv_sub2`, as before, when it reads as an order number. The
  claim id is unchanged, so every existing claim still fences.

When no real order number is known, the fence is skipped instead of claiming a
product name. A true repeat (the same order line, or the same booking, under a
second provider identity or a manual entry) is still refused.

Every refusal now writes a log line
`merchant_order_identity_conflict source=… provider_conversion_id=… merchant_id=… strategy=…`
and sends the ops email `ops.conversion.merchant_order_identity_conflict`
(super admins and admins, at most one per shop per Bangkok day). The email
needs `OPS_ALERT_EMAIL` on every service that ingests conversions.

## Invariants

- Money moves only through the partner re-read, which reads the partner's
  current status through the lifecycle with forward-only statuses.
- The repair script never re-ingests a parked payload. A parked payload is an
  old snapshot; promoting it as authoritative could pay an order the partner
  has since rejected.
- The repair script writes only `status: 'resolved'` on quarantine rows whose
  conversion the partner has since settled. Nothing else.

## Steps

Production steps need founder approval. Agents never run them.

1. **Read-only count (production).** With a read-only URI:

   ```js
   db.quest_conversion_quarantine.countDocuments({
     reason: "merchant_order_identity_conflict",
     status: "pending",
   });
   ```

   Record the number. The ticket expects about 715 Shopee TH and 7 Trip.com.

2. **Confirm the Trip.com booking field (read-only).** Open the 7 stuck
   Trip.com conversions and note which `adv_sub` field holds the booking id.
   If it is not in `adv_sub1` to `adv_sub5`, stop: the Trip.com rule needs a
   change before deploy.

3. **Deploy** the fix to staging, then production.

4. **Partner re-read.** Follow
   [involve-conversion-reconciliation-runbook.md](./involve-conversion-reconciliation-runbook.md):
   dry-run, staging apply, then production apply for January to August 2026:

   ```bash
   npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --dry-run --from=2026-01 --to=2026-08
   MONGO_URI='<uri>' npm --workspace=apps/api run reconcile:involve-pending-cohorts -- --apply --confirm --from=2026-01 --to=2026-08
   ```

   This is the step that pays the stuck customers.

5. **Repair dry-run.** From `apps/api`, with a read-only URI:

   ```bash
   read -rs MONGO_URI && export MONGO_URI
   npm run repair:merchant-order-quarantine
   ```

   The JSON receipt shows `byAction`, `byStrategy` and every `review` row.

   - `resolve`: the partner has since approved or rejected the conversion.
     Apply marks the row resolved.
   - `needs_partner_reread`: still Pending, or never stored. Re-run step 4 for
     its month, then this step.
   - `needs_review`: the fixed fence still sees another conversion on the same
     order, or the row cannot be read. A person checks both conversions on the
     partner side; nothing is automatic.

6. **Staging apply**, then check the receipt:

   ```bash
   npm run repair:merchant-order-quarantine -- --apply --confirm --confirm-target=<hosts>/<db>
   ```

   `--dry-run` always wins. A second apply reports `resolved: 0`.

7. **Production apply** with founder approval, same command against the
   production target.

8. **Verify.** Re-run the count from step 1: only `needs_review` rows should be
   left. Spot-check the conversions from the ticket (648991058, 742855124,
   755367943, 763456643, Trip.com 782778421) are now approved or rejected,
   and that no member was credited twice.

## Programmes that report one conversion per order line (27 Oct 2026)

A read-only production count on 27 Oct 2026 found 1,835 pending
`merchant_order_identity_conflict` rows. 1,527 are the Shopee TH rows this
runbook was written for, and 1,526 of their conversions are now approved. The
next largest group was new: 279 Lotus's TH rows, 173 of them still Pending or
Processing, all parked on 26 Oct.

Lotus's TH reports one conversion per order line. `adv_sub2` is the order
number (a 30-character token), `adv_sub3` is the product, and one grocery
order can have 21 lines. The whole-order claim let the first line through and
parked every other line. HomePro TH, Supersports TH and Big C (TH) use the
same format, and Shein SEA reports lines under a 16-digit order number.

These programmes now get one claim per order line (the order number plus the
conversion's own id), as Shopee does (strategy `adv_sub2_line`). The same line
arriving under a second provider identity is still refused. Every other
programme keeps the whole-order claim. Add a programme to
`LINE_ITEM_OFFER_PATTERNS` in `merchant-order-claim.ts` only after a read-only
check shows that its `adv_sub2` groups are one member's lines with different
products.

After the fix deploys, the 03:30 (Bangkok) partner re-read, which includes
every Pending conversion, reads the parked lines again, and the partner's
approval applies. Then run steps 5 to 8 above for the bookkeeping. Production
steps still need founder approval.

## Merchant-order claim audit

`npm run migrate:merchant-order-claims` (dry-run) now expects one claim per
Shopee order line, so it reports missing claims and `ready: false` until its
own reviewed apply. That only gates manual conversion intake
(`CONVERSION_MERCHANT_ORDER_CLAIMS_READY`); ingestion writes claims as it goes.
