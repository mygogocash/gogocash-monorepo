# Mintability visibility — design

**Date:** 2026-08-05
**Status:** approved, not yet implemented
**Scope:** Spec 1 of 2. Spec 2 (integration manager, including route/country control) is a separate design.

## Problem

A brand can render perfectly to customers and fail 100% of its click-outs, with nothing in the admin panel saying so.

The Lazada brand (`_id 6a5ee0caa19f58525d294a2d`) was created through admin's **"Paste tracking URL"** mode, which stores `source: 'manual'`, `sync_mode: 'manual'`, `status: 'approved'`, `disabled: false`. It passes every curation gate, so it lists and renders — but `AffiliateProviderRegistry.providerFor('manual')` returns `null`, so it can never mint a tracking link. Every member click-out returned `Cashback tracking unavailable`.

Diagnosis took a full session because three separate views of that brand disagreed and no surface reconciled them:

- the admin panel showed a correctly-configured Involve Asia integration (partner _display_ fields were populated)
- the customer app showed a live brand with a 1.12% rate
- the mint refused it

PR #1507 made the API's refusal _diagnosable_ (`'Affiliate offer is a manual integration with no partner network to mint from'`). That helps an engineer reading logs. It does nothing for an operator looking at the admin panel, who still sees no reason not to trust the brand.

## Goals

- An operator can tell, without opening a brand, whether its click-outs can succeed.
- When they can't, the badge names the _actionable_ cause, not a generic warning.
- The signal cannot silently disagree with what the mint actually does.

## Non-goals

- Any mutation. No attach, detach, approve, or enable. That is Spec 2.
- Server-side filtering or sorting by mintability. A per-row marker is enough; the existing admin `source` filter covers bulk triage.
- Persisting mintability on the offer document. Denormalized liveness state that drifts from reality is the bug class this spec exists to eliminate.
- The `offer_id === merchant_id` forensic tell. It identifies _how_ a row was created, not whether it can mint. It belongs to Spec 2's candidate matching.

## Approach: ask Mongo, don't reimplement it

The mint gates on a Mongo query. A badge gates on a fetched document. These are different languages, and every design that maintains both invites drift.

Three approaches were rejected:

1. **A JS predicate written alongside the filter.** Produces a third hand-written copy of the liveness rule (the first two already exist and already differ in form — see Prerequisite below). Drifts silently.
2. **Extract the constant plus an equivalence test.** Requires an in-memory Mongo or a filter evaluator; neither `mongodb-memory-server` nor `sift`/`mingo` is available, and adding a dependency carries its own delayed-CI risk. A sampling test also only catches drift in shapes someone thought to sample.
3. **Generate the predicate from the filter constant.** Cannot drift by construction, but permanently owns a mini Mongo-filter evaluator. It handles `$ne` and `$nin` today; the first `$exists` or `$or` added to the liveness rule makes it silently wrong inside a render path. The mint's own source filter already uses `$or`, so this is a realistic future, not a hypothetical.

**Chosen:** for a page of admin offers already fetched, issue one additional query:

```ts
const live = await this.offerModel
  .find({ _id: { $in: pageIds }, ...ACTIVE_OFFER_FILTER })
  .select("_id")
  .lean();
```

Any id in `pageIds` absent from `live` is unmintable. The boolean is produced by the same query engine evaluating the same constant that the mint uses — not equivalent by test, not equivalent by construction, but the same evaluation.

Cost is one primary-key `$in` lookup per admin page (10–50 ids), on admin screens only. Negligible.

### Authority split

| Field      | Source of truth                                      | If it is wrong                                         |
| ---------- | ---------------------------------------------------- | ------------------------------------------------------ |
| `can_mint` | Mongo, via `ACTIVE_OFFER_FILTER` + provider registry | cannot be wrong without the mint also being wrong      |
| `reason`   | JS mapping over the fetched document                 | badge shows the wrong _why_ on a correctly-shown badge |

This asymmetry is the point. A bug in advisory `reason` mislabels a visible warning. A bug in an authoritative predicate _hides_ the warning — the invisible-failure mode that caused this whole investigation.

`can_mint` is the AND of two things: presence in the `live` result, and a non-null `providerFor(offer.source)`. The registry half cannot be expressed as a Mongo filter, so it is evaluated in JS against the same registry instance the mint injects.

## Prerequisite: one liveness constant

The curation rule exists twice today, in two forms that nothing forces to agree:

- `apps/api/src/offer/offer.service.ts:98` — `ACTIVE_OFFER_FILTER` constant
- `apps/api/src/affiliate/affiliate-tracking.service.ts:272` — the same three clauses, inline and hand-written

Promote it to a single exported constant consumed by both. This is a prerequisite, not a nice-to-have: the whole design rests on there being one definition to query against.

## Contract

```ts
type MintabilityReason =
  | "ok"
  | "no_provider_for_source"
  | "disabled"
  | "pending_review"
  | "rejected"
  | "partner_unavailable";

type Mintability = { can_mint: boolean; reason: MintabilityReason };
```

Optional on the response (`mintability?: Mintability`) so the degradation path below has a representable state.

**What `can_mint` does and does not promise.** It means: this offer is live by the catalogue's own liveness rule, and its `source` has a registered provider — so a click-out requesting _this offer's own source_ can reach the provider. It does not promise a given request will succeed. The mint additionally matches the caller's requested `source` against the row, and a caller asking for `involve` will still miss a live `optimise` row. That is a per-request property, not a property of the offer, and is deliberately out of scope.

Attached to each offer in the admin list and detail responses. Admin `types/api.ts` gains the field. Admin already receives full offer documents (`PUBLIC_LIST_EXCLUDED_FIELDS_SELECT` is applied only when `!admin`, `offer.service.ts:828`), so no projection change is needed.

### Reason precedence

Evaluated in this order, first match wins, so the most actionable cause surfaces:

1. `no_provider_for_source` — `providerFor(source)` is null. No operator action on this row can fix it; it needs a managed integration attached.
2. `disabled` — `disabled === true`.
3. `pending_review` / `rejected` — from `status`.
4. `partner_unavailable` — `partner_availability === 'unavailable'`. Last because it is partner-driven and self-healing on the next successful sync.
5. `ok`.

A row can trip several. `no_provider_for_source` ranks first because it is the only one whose remedy is not "flip a flag on this row."

**`status: undefined` is live, not pending.** `{ $nin: ['pending_review', 'rejected'] }` matches documents where the field is absent, and 74 rows in production currently have no `status`. The reason mapping must not treat missing `status` as `pending_review`, or the badge will contradict Mongo on a large slice of the catalogue.

## Components

One `<MintabilityBadge reason={...} />` in admin, rendering nothing when `can_mint` is true. Consumed by three surfaces:

- **Brand edit** — inside the "Info from partner" card, above the partner fields, because that card is what makes an unmintable brand look configured.
- **Brands list** — a column cell, so the affected set is visible without opening rows.
- **Missing conversions** — inline per row. An unmintable brand is a permanent cause of missing conversions, and separating the two saves chasing attribution for a brand that never minted a link.

Copy is inline English, keyed by reason in a single exported map inside the badge component. `apps/admin` has no i18n dependency and no `useTranslations` usage — every existing admin string ("Info from partner", "Brands Management") is a literal, and the `i18n-screen-copy-coverage` / `thai-locale-sweep` tests cover `apps/app`, not admin. Introducing localisation for one badge would be the only translated string in the admin panel; follow the existing convention instead.

## Error handling

`mintabilityFor` is total: every offer maps to some reason, including `ok`. An unrecognized or missing `source` yields `no_provider_for_source` rather than throwing, so a malformed row degrades to a visible warning instead of a 500 on the admin list.

If the supplementary `live` query fails, the admin response must still return. Degrade to omitting `mintability` and let the badge render nothing rather than failing the whole list — a missing badge is recoverable; an unusable Brands screen is not.

## Testing

- **Integration, per reason.** Seed an offer in each state, call the admin list, assert `can_mint` and `reason`. These exercise the real query, which is the point of the approach — a mocked `findOne` would test nothing about Mongo's evaluation. Includes a case matching Lazada's exact shape.
- **`status: undefined` explicitly.** Assert it reports `ok`, not `pending_review`.
- **One test pinning shared-constant use** so nobody re-inlines the clauses into the mint. Reference equality is not available — the mint spreads the constant into a larger filter alongside `offer_id` / `merchant_id` / the source clause, so the query object is necessarily a new object. Assert instead that the `findOne` call matches `expect.objectContaining(ACTIVE_OFFER_FILTER)`, importing the constant rather than restating its clauses. The existing assertion in `affiliate-tracking.service.spec.ts` hard-codes all three clauses inline; rewriting it to reference the constant is what makes a future edit to the constant propagate into this test instead of silently diverging from it.
- **Unit tests for the `reason` mapping**, table-driven, including rows that trip multiple reasons to pin precedence.
- **Render tests** for the badge per reason, plus the `can_mint: true` case rendering nothing.
- No i18n tests apply. Those suites cover `apps/app`; admin copy is inline (see Components).

## Rollout and rollback

Additive: one new response field, one new component, no schema change, no migration, no write path touched. Rollback is a revert; nothing to unwind.

The shared-constant extraction touches the mint's query construction. It is a pure move with no behaviour change, and the `objectContaining` assertion plus the existing 39 affiliate tests cover it. Worth calling out in review as the one part of this PR that touches the money path.

## Follow-ups

- **Spec 2 — integration manager.** Per-brand panel: list integrations, attach a discovered managed candidate, retire the manual row, trigger sync, and manage route/country priorities. This is where an operator fixes Lazada without an engineer.
- Lazada and every other pasted-link brand stay broken until Spec 2 ships, or until someone repairs them via `POST /brand/:id/integrations` directly.
