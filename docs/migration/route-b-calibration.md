# Route B calibration spike (#3021)

Local-only measurement for [plan §9](./zero-loss-plan.md#9-route-b-one-shot-cutover-keep-nestjs-re-opens-the-approved-fixed-decision-to-rewrite-onto-workers) and [§13a criterion 2](./zero-loss-plan.md#13a-route-decision-criteria-decided-at-the-d3-exit). It does not connect to PlanetScale, Railway, Depot, or Mongo.

## What shipped

A repository interface behind `DB_BACKEND=mongo|postgres` for:

1. **legal-documents** (tx-sites 22–28): create, next draft, CAS update, publish, cancel scheduled, archive, acceptTerms.
2. **countries** (CRUD-heavy, `timestamps: false`): create, list, unique iso2, seed insert-only.

Postgres writes go through the committed D1 draft plus the spike's live unique indexes (D1 defers code-declared uniques as `[unique-not-live]` while Mongo owns the table). They reproduce §4.2 timestamps, presence (`_null_present`), hydration defaults (`revision` 0, navigation), and immutability (`terms_decisions` append-only trigger).

The mongo adapter is an in-process store with the same unique-index names as Mongoose (`E11000`, draft uniqueness substring). Production Nest still uses Mongoose; the scheduler-ownership boot line still prints `postgres` as `mongo(invalid)` until the flip wires every model.

## How to run

```bash
npm run test -w @gogocash/db -- test/route-b-legal.spec.ts test/route-b-countries.spec.ts test/route-b-estimate.spec.ts
```

`DB_BACKEND=postgres` is exercised on PGlite 0.3.16 (PostgreSQL 17.5). No credentials.

## Measured estimate (§13a)

The counter in `packages/db/src/route-b/estimate.ts` parses Mongoose model calls in the two Nest modules (not prose). Spike budget is the plan's 1–2 ew calibration (P90 = 2 ew, P50 scaled by 60/90). Re-projection multiplies per-site cost by the plan's 1,745 model-call census.

Recorded 2026-10-06 from `packages/db/test/route-b-estimate.spec.ts`: 23 legal + 5 countries = 28 model-call sites. Re-projection (spike P90 = 2 ew, P50 scaled 60/90, × 1,745 census sites): **P50 = 83.1 ew, P90 = 124.6 ew**. Criterion 2 needs P90 ≤ 90 ew before Route B′ can be chosen at the D3 exit ([decision 8](./zero-loss-plan.md#decision-8)). This spike does not make that choice; the measured P90 is above the cap.

## Out of scope

G3, gogocash-prod post-create, ledger signing, C1–C9, live unique confirmation (#3033), Nest production cutover of `DB_BACKEND`.
