# Re-seed runbook

How to recover from `RESEED_REQUIRED` (plan
[§7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed),
[d4-production-runbook.md §12](./d4-production-runbook.md#12-halt-and-re-seed)).
Automation lives in `apps/sync-bridge/src/reseed/`. This page is the operator
guide; the conformance registry covers the automated proofs
(`ops.reseed-runbooks`, `capture-apply.reseed-after-w1-staging`).

Halting is always allowed. Only resume, flip and a **production** re-seed need
the founder. Never paste connection strings, archive bytes or document values
into chat, tickets or the ledger.

## Which path

| When | Path | Module |
| --- | --- | --- |
| **Before any flip** | Fresh archive → load into a **new** database or branch → stream → exact verify → Hyperdrive switch. Keep the old target until the new one verifies. | `runReseedRunbook` |
| **After the first flip** | Re-seed **only Mongo-owned** `(ns, field_group)`s **in place** through staging tables on the live branch. **Never promote a branch over PG-owned tables.** | `runInPlaceReseed` |

The §7.3 CI drill (start at `Timestamp(1,1)` → exit 3, mark `RESEED_REQUIRED`,
open no stream) is already covered by `capture-apply.start-at-timestamp-1-1`
and `fallback.rs0`.

## Pre-flip (new target)

1. Take a fresh archive (d4-production-runbook section 5).
2. Create a new PlanetScale database or branch (section 6). On a restored
   branch, set role passwords and run `CREATE EXTENSION` again.
3. Load with `migration-loader` into that target.
4. Stream with `sync-bridge` from the archive-derived start (§6.1).
5. Wait for lag 0 and run an exact verify (0 diffs).
6. **Founder:** switch each Hyperdrive config to the new target. Keep the old
   target until the new one has verified. The automation leaves this step
   `PENDING` and never calls Cloudflare or Hyperdrive itself.

Dry-run first. On production, confirm the plan digest the dry-run printed.

```bash
# Dry-run prints the plan and digest; apply needs --confirm-plan-digest on production.
# Wiring: call runReseedRunbook from an ops entrypoint with SqlClient + hooks.
# The Hyperdrive switch stays PENDING unless a test hook is injected.
```

## Post-flip (in-place staging)

After at least one field group is Postgres-owned:

1. Confirm the store is `RESEED_REQUIRED` (`sync-bridge status`).
2. Dry-run `runInPlaceReseed`: it lists every Mongo-owned group and refuses
   any PG-owned group in scope.
3. Apply with the confirmed digest. The planner:
   - creates `sync_reseed` staging tables (`LIKE` live) and copies live rows;
   - runs the fill hook (archive load + stream into staging for Mongo-owned
     groups only);
   - optional exact verify hook;
   - swaps Mongo-owned columns and child tables in one transaction with
     `completeReseed` (store back to `STREAMING`, Route C stale cleared,
     fresh archive bounds);
   - drops the staging schema.
4. PG-owned columns are never written by the swap. Reverse-mirrored PG writes
   during the window stay.

## Verification

- Pre-flip: exact verify reports `diffs=0` before any Hyperdrive switch.
- Post-flip: Mongo and Postgres equal under relation v1 for the document set;
  every PG-owned write during the window is still present; checkpoint is
  `STREAMING` with `route_c_stale_since` null.
- Conformance: `npm run test:rs0 -w @gogocash/sync-bridge` includes
  `reseed-staging.rs0` and `reseed-runbook.rs0`.
- **I9 after re-seed / restore:** run `runErasureReplay` (#3390) with the
  restore point (or `T_rb` wall time). Dry-run first; production apply needs
  the plan digest confirmed. PASS only when `erased_subjects_present=0`.
  Nest records erasures in Mongo `erasure_ledger` during the migration
  window; replay syncs those rows into `sync.erasure_ledger` before apply.

## What #3028's erasure-replay drill needs next

With the replay built (#3390), the #3028 retention drill can:

1. Plant a synthetic erased subject (ledger row + live Postgres user / `raw.docs`).
2. Take or simulate a restore that brings the subject back while the Mongo
   ledger (or a preserved `sync.erasure_ledger`) still holds the entry.
3. Dry-run then apply `runErasureReplay` with the restore point.
4. Assert `erased_subjects_present=0` and keep the value-free ledger draft.
5. Still outstanding on #3028 itself: retention windows, dual-store I5/I5b
   coverage beyond the I9 presence scan, and founder decision 5.

## Out of this runbook

- Live PlanetScale, Railway, Depot, Cloudflare or Hyperdrive calls from an
  agent workspace.
- Clearing `RESEED_REQUIRED` with `clear-halt` (it never does; only a re-seed
  does).
- The D3 typed-table seed from a dump (`capture-apply.dump-under-load-d3`).
