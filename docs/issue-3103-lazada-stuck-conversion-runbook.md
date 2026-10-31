# Issue #3103: Lazada stuck conversions (re-sync and claim-attach)

Runbook for the five Lazada Talent TH conversions that Involve approved or paid
while GoGoCash still showed them as pending, processing or held.

Related: epic #3273, production re-sync #3116, stale lookback #3098 (PR #3693),
FX pending deferral #3097 (PR #3701).

## Cohort

| Involve conversion | GoGoCash symptom (2 Oct 2026)   | Action                                     | State                              |
| ------------------ | ------------------------------- | ------------------------------------------ | ---------------------------------- |
| `687946395`        | pending (member tagged)         | Re-sync from Involve                       | Done in production (#3116)         |
| `687946394`        | pending (member tagged)         | Re-sync from Involve                       | Done in production (#3116)         |
| `678004800`        | processing, payout 0            | Re-sync from Involve                       | Done in production (#3116)         |
| `678004322`        | processing, payout 0            | Re-sync from Involve                       | Done in production (#3116)         |
| `787184292`        | held `unattributed_manual_link` | Claim-attach to `69633368bff67c7fc8e5c7c2` | Founder-approved step after deploy |

Owner decision (2 Oct 2026): credit the untagged order through the member's
missing-order claim (order `1118418530280252`).

## Why the fifth row needs claim-attach

The order arrived in the 27 Jul to 8 Aug burst with no member tag, so ingest
held it as `unattributed_manual_link`. `POST /admin/release-quarantined-conversion`
refuses that reason (`wrong_flag_reason`): it releases holds whose member is
already on the row. Claim-attach is the reviewed path that gives the row its
member.

## How claim-attach works

It is one of the admin money operations (#2889), next to the held-conversion
release and keep.

- HQ approver with `conversion:manage`. Country admins are refused, as for
  every money operation.
- Preview first (`POST /admin/money-operations/claim-attach/preview`). It
  writes nothing and returns `summary` (`before`, `after`, the order evidence)
  and a `preview_token` that belongs to the admin who made it and lasts 15
  minutes. A refusal comes back as `summary.refusal` with no token.
- Confirm (`POST /admin/money-operations/claim-attach`) with the same
  `conversion_id`, `user_id` and `order_id`, plus `reason` (10 to 500
  characters), `confirm: true`, the `preview_token` and a fresh
  `idempotency_key`. If the row or member changed since the preview, the
  answer is 409 `PREVIEW_STALE` and nothing is written. Only one attach per
  conversion runs at a time.
- The attach goes through the conversion lifecycle (the same path as the
  quarantine release). It sets `user_id` and `attribution_source: member_claim`
  once; both are write-once, so the row can never be attached to a second
  member. `aff_sub1` is left as Involve sent it.
- Refusals finish as `operation_status: "refused"` with `attached: false` and
  a `reason`, for example `already_has_member`, `already_attached_other_user`,
  `already_paid`, `not_quarantined`, `wrong_flag_reason`, `fx_pending`,
  `original_status_not_releasable`, `integrity_hold`, `user_disabled`.
- The claim fence (#3108 slice 3) runs at preview and again at apply, before
  any write. It refuses five ways: `no_order_number` (the row names no order
  number), `order_number_not_on_order` (the typed number is not one of the
  order's numbers), `claims_unreadable` (the missing-order claims could not be
  read, or there are more than 5,000 of them; this fails closed),
  `claims_conflict` (two or more members claimed the order) and
  `claimed_by_other_member` (another member claimed it). A rejected claim never
  counts. An attach with no claim at all stays allowed (#3095 step 2b). A
  preview refusal comes back as `summary.refusal` with no token; an apply
  refusal is audited as `conversion.claim_attach_refused`, with the claim ids.
- The audit row `conversion.claim_attach` records the actor, before, after,
  reason, order and idempotency key (`conversion.claim_attach_refused` for a
  refusal). The conversion's `raw` carries a copy (`claim_attached_*`,
  `claim_attach_*`).
- Later Involve re-reads (nightly reconciliation, admin Re-sync, postbacks)
  that still carry no member tag, or that member's own tag, keep the row
  credited. A partner status change such as a reversal still applies.

## Production step for `787184292` (founder-approved, after deploy)

Do not write `user_id` or `conversion_status` directly in Mongo; that bypasses
the lifecycle, the merchant-order fence and the audit.

1. Preview:

   ```http
   POST /admin/money-operations/claim-attach/preview
   Authorization: Bearer <HQ approver with conversion:manage>
   Content-Type: application/json

   {
     "conversion_id": "787184292",
     "user_id": "69633368bff67c7fc8e5c7c2",
     "order_id": "1118418530280252"
   }
   ```

   Expect `summary.attachable` true, `summary.before.conversion_status`
   `quarantined`, `summary.after.conversion_status` `approved` (or `pending`),
   and the amount in `summary.evidence` matching the member's claim. Any
   refusal: stop and report it on #3103.

2. Confirm within 15 minutes, as the same admin:

   ```http
   POST /admin/money-operations/claim-attach
   Authorization: Bearer <same approver>
   Content-Type: application/json

   {
     "conversion_id": "787184292",
     "user_id": "69633368bff67c7fc8e5c7c2",
     "order_id": "1118418530280252",
     "reason": "Owner decision 2 Oct 2026 (#3103): credit via the member's missing-order claim",
     "confirm": true,
     "preview_token": "<from step 1>",
     "idempotency_key": "<new random id, 16 to 128 of A-Z a-z 0-9 _ ->"
   }
   ```

   Expect `attached: true` and `operation_status: "completed"`. A retry with
   the same idempotency key answers `replayed: true` and writes nothing.

3. Check: Admin Platform Activity shows one `conversion.claim_attach` row, and
   the member's wallet shows the conversion as Confirmed (or Pending if Involve
   still says pending). If it is pending, one admin Re-sync of `787184292` is
   safe: the claim-attach survives it.

4. Comment the result on #3103 and close it.
