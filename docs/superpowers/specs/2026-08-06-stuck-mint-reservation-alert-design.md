# Stuck mint reservation alert and remedy — design

**Date:** 2026-08-06
**Status:** approved, not yet implemented
**Scope:** Spec 4. Independent of Spec 2 (integration manager) and Spec 3 (manual offer binding).

## Problem

When an affiliate mint calls the provider and then dies before recording the result, its reservation is left at `status: 'provider_started'` with an expired lease and no `provider_status_code`. The mint path refuses to retry that identity:

```ts
if (reservation.status === "provider_started" && leaseExpired) {
  throw new ServiceUnavailableException(
    "Affiliate provider attempt is uncertain; automatic remint is disabled",
  );
}
```

That guard is correct. A blind retry could double-record a click and mis-attribute a conversion, so failing closed is the right call.

What is wrong is that the resulting state is **invisible and un-actionable**. The member is permanently blocked from earning cashback on that brand, and nothing tells anyone.

On 2026-08-06 a founder reported one brand not working. Reading production logs surfaced 14 stuck reservations across 7 offers, the oldest from 2026-07-31 — six days of members silently unable to earn, with no alert, no admin view, and no metric. One member was stuck on two brands at once. They were cleared by hand with a `mongosh` script.

The catalogue-level badge shipped in #1510 cannot see this: `mintability.can_mint` was `true` for every one of those offers. The configuration was correct; the failure was per-user runtime state downstream of it.

## Goals

- Ops learns within minutes that members are stuck, not when someone happens to report a symptom.
- A superadmin can clear a stuck reservation from admin, without a database shell.
- The safety reasoning that made clearing safe lives in code, not in an engineer's head.

## Non-goals

- **Automatic self-healing.** Rejected deliberately. The guard's own message reads "automatic remint is disabled"; automating a reversal of a fail-closed money-path decision is a bigger call than this spec should make. A human stays in the loop.
- **Fixing why mints die mid-flight.** See "The root cause is still unknown" below. This spec makes the symptom visible; it does not reduce the rate.
- **The never-running catalogue sync.** Separate problem, noted below because it shapes one decision here.

## What already exists

| Piece             | Location                                                               | Role                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The guard         | `involve.service.ts` — `mintWithDistributedReservation`                | Throws on `provider_started` + expired lease                                                                                  |
| The retry path    | `involve.service.ts` — `provider_rejected` branch                      | Reclaims a `provider_rejected` reservation once its cooldown has elapsed, so a cleared row retries on the member's next click |
| Reservation store | `affiliate_mint_reservations` (`affiliate-mint-reservation.schema.ts`) | Fields include `status`, `lease_expires_at`, `provider_status_code`, `user_id`, `offer_id`, `merchant_id`, `destination_hash` |
| Alert transport   | `OpsAlertService.dispatch({ event, occurrenceId, vars, batchSize })`   | Documented never to throw; returns a status including `failed`                                                                |
| Event registry    | `ops-alert-event.catalog.ts`                                           | Subject and body builders per event key                                                                                       |
| Sweep template    | `offer-pending-review-alert.service.ts`                                | The pattern this mirrors                                                                                                      |
| Scheduler         | `ScheduleModule.forRoot()` in `app.module.ts`; `@Cron` in active use   | In-process cron, plus a break-glass HTTP trigger behind `AuthAdminGuard`                                                      |

## Detection

A new `StuckMintReservationAlertService` under `apps/api/src/ops-alert/`, mirroring `OfferPendingReviewAlertService` closely enough that the two read as siblings.

**Sweep query:**

```ts
{
  status: 'provider_started',
  lease_expires_at: { $lte: new Date(Date.now() - STUCK_RESERVATION_GRACE_MS) },
  ops_alerted_at: { $exists: false },
}
```

**Grace period: 15 minutes past lease expiry.** A mint that died is stuck permanently, so waiting costs the member nothing, while alerting the instant a lease lapses would fire on rows a concurrent request is about to reclaim legitimately.

**Batched, content-addressed.** One alert per distinct set of stuck reservations, `occurrenceId: digestOf(ids)`. An identical retry is `skipped_duplicate`; a genuinely different set is a new occurrence. A timestamp would re-alert every pass; a run counter would suppress real changes.

**Stamp after send, never before.** `ops_alerted_at` is written only once `dispatch` reports success. A crashed run leaves rows unstamped and the next pass picks them up. Announcing a member nobody was told about is the failure mode worth avoiding, matching the template's reasoning exactly.

**Never throws.** A mail failure must not surface as a mint failure or crash a cron tick. An empty sweep returns `noop` with no dispatch and no ledger row — most passes will be empty and must be free.

**Multi-instance is safe by construction.** Several instances running the same tick produce the same id set, so all but the first dispatch are `skipped_duplicate`, and the stamp write is idempotent. No distributed lock is needed, and adding one would be premature.

**Trigger:** `@Cron`, every 10 minutes, plus the existing break-glass HTTP pattern. Deliberately **not** attached to a sync run — `OfferPendingReviewAlertService.sweepAndAlert()` is called from `affiliate-sync.util.ts:45`, and the managed sync has never run in production (`partner_last_synced_at` is absent on all 262 offers), so that alert has almost certainly never fired. Repeating that coupling would ship a dead alert.

**New event:** `ops.affiliate.stuck_mint_reservations`, registered in the catalog. The body names the affected member count, the affected offers, and the batch reference, and says where to act.

## Remedy

A superadmin admin surface listing stuck reservations **with the evidence that makes clearing safe**, and an action to clear them.

For each row it shows `offer_id`, `merchant_id`, `user_id`, how long it has been stuck, `provider_status_code`, and whether a deeplink exists for that `(user_id, offer_id)`.

Clearing sets `status: 'provider_rejected'` and `updated_at`. Nothing else, and no deletes. Because these leases are long expired, the cooldown check passes immediately and the member's next click retries.

**`provider_rejected` rather than `pre_mint_failed`** because it asserts less. `pre_mint_failed` would claim the provider was never reached, which is exactly what cannot be known here. `provider_rejected` marks the attempt unsuccessful without describing what the provider did.

**Two refusals, encoding the checks run by hand during the incident:**

- **`provider_status_code` is present** → the attempt is not uncertain; it recorded a real provider response and must not be swept up.
- **A deeplink exists for that `(user_id, offer_id)`** → the mint actually completed, so a member may hold a live link. Clearing could produce a second one.

When both are absent, no link was ever stored, so no link reached the member, so the member never followed one, so no click and no attribution exists to duplicate. That is the whole safety argument and it belongs in code.

Superadmin only, and it writes an admin-activity audit entry — the manual clearing done during the incident had none, which is precisely the gap worth closing.

## Contract

```ts
type StuckReservationRow = {
  reservation_id: string;
  user_id: string;
  offer_id: number;
  merchant_id: number;
  offer_name: string | null;
  lease_expires_at: string;
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  clearable: boolean; // provider_status_code == null && !has_deeplink
};

// GET  /admin/affiliate/stuck-reservations       → { rows: StuckReservationRow[] }
// POST /admin/affiliate/stuck-reservations/clear → { reservation_ids: string[] }
//   → { cleared: number; refused: Array<{ reservation_id: string; reason: ClearRefusal }> }

type ClearRefusal =
  | "not_stuck" // no longer provider_started, or lease still live
  | "provider_status_code_present"
  | "deeplink_exists"
  | "not_found";
```

Partial success is representable on purpose: clearing a batch where one row has since been reclaimed should clear the rest and report that one, not fail the whole call.

## Schema

One additive field on the reservation schema:

```ts
@Prop({ type: Date, required: false })
ops_alerted_at?: Date;
```

No migration. Absent means "not yet announced", which is what the sweep queries for.

**Verify during implementation:** the collection carries a TTL index (`affiliate_mint_reservation_safe_expiry_v3`, 90-day retention) keyed on `expires_at`. Adding an unrelated optional field must not affect it, but the partial filter expression should be read before assuming so.

## Error handling

The sweep never throws. `dispatch` failures leave rows unstamped for the next pass and log at error level.

The clear endpoint separates two kinds of failure, and the split is the point.

**Request-level faults throw:** a non-superadmin is 403, a malformed body is 400, a database error propagates. These say the call itself was invalid.

**Row-level refusals do not throw.** They return in `refused` with a per-row reason, including `not_found` for an unknown id. The caller asked about several rows and deserves an answer for each; clearing four of five and reporting the fifth is strictly more useful than failing all five because one was reclaimed a second earlier. This is why the contract makes partial success representable rather than treating the batch as atomic.

## Testing

- **Grace boundary:** a reservation whose lease expired 14 minutes ago is not swept; 16 minutes ago is. Pins the constant against accidental change.
- **Stamp ordering:** when `dispatch` reports `failed`, rows are left unstamped and a second sweep re-attempts them. This is the crash-safety property and it is worth an explicit test.
- **Empty sweep is free:** no dispatch call, `noop` status.
- **Dedupe:** two sweeps over an unchanged id set produce one `sent` and one `skipped_duplicate`.
- **Refusals:** a row with a `provider_status_code` and a row with an existing deeplink are both refused, individually, while a clean row in the same batch is cleared.
- **Real Mongo:** the clear writes only `status` and `updated_at`, leaves the document count unchanged, and a cleared row is subsequently reclaimable by the `provider_rejected` branch. Uses the `MONGO_URI ? describe : describe.skip` convention; the e2e tier runs again since #1511.
- **Reproduce the incident shape:** seed 14 rows across 7 offers with `provider_status_code` absent and expired leases, sweep, assert one batched alert naming 14, then clear and assert all become reclaimable.

## Rollout and rollback

Additive throughout: one field, one service, one cron registration, two admin endpoints, one admin screen. No behaviour change to the mint path itself — the guard stays exactly as it is.

Rollback is a revert. Reservations already cleared stay cleared, which is the desired end state anyway.

## The root cause is still unknown

This spec makes stuck reservations visible and clearable. It does not reduce how often they occur, and **14 across 7 offers in six days is a rate, not a freak event.**

Candidates worth their own investigation, in rough order of likelihood:

1. **Deploy restarts killing in-flight requests.** A container replaced mid-mint would leave exactly this state. Cross-referencing `provider_started_at` against deployment timestamps would confirm or eliminate it quickly.
2. **Provider call outliving the lease.** If `PROVIDER_TIMEOUT_MS` exceeds the lease duration, a slow-but-successful mint can be declared uncertain by its own lease.
3. **Involve API latency spikes** leaving requests hung past both.

Once the alert exists, its own volume becomes the measurement for that investigation.

## Follow-ups

- Root-cause investigation above.
- `OfferPendingReviewAlertService` is coupled to a sync that never runs, so it is probably a dead alert. Worth confirming and, if so, moving it to a cron like this one.
