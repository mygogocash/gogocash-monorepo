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
| **Before any flip** | Fresh archive → load into a **new** database or branch → stream → exact verify → Hyperdrive switch. Keep the old target until the new one verifies. | `runReseedRunbook` / `bin/reseed.ts` |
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

### Ops entrypoint (`bin/reseed.ts`)

Dry-run first. On production, confirm the plan digest the dry-run printed.
`SYNC_BRIDGE_FLIP_PG_URL` is the **new** target only. The old-target
fingerprint is a 16-hex value from a prior dry-run or inventory — never a URL.

```bash
cd apps/sync-bridge

# Dry-run: prints steps, plan_digest, hyperdrive_pending=yes. Exit 0.
# Never writes. Never echoes the connection string.
SYNC_BRIDGE_FLIP_PG_URL="$SYNC_BRIDGE_FLIP_PG_URL" \
  node bin/reseed.ts \
  --environment preview \
  --operator ops.preview \
  --archive-key archives/<label>-<UTC-stamp>.archive.gz \
  --old-target-fingerprint <16hex-old-target>

# Production apply needs the digest from that dry-run. This bin leaves
# load/stream/verify hooks unset, so apply refuses with hooks-missing until a
# drill wires them (see test/reseed-cli.test.ts). Operators still run
# migration-loader + sync-bridge + exact verify by hand for a live re-seed;
# the CLI owns the plan digest and the Hyperdrive PENDING gate.
SYNC_BRIDGE_FLIP_PG_URL="$SYNC_BRIDGE_FLIP_PG_URL" \
  node bin/reseed.ts \
  --environment production \
  --operator ops.prod \
  --archive-key archives/<label>-<UTC-stamp>.archive.gz \
  --old-target-fingerprint <16hex-old-target> \
  --apply --confirm-plan-digest <plan_digest>
```

Expected dry-run lines (value-free):

```
reseed: reseed plan on preview
reseed: step 1 TODO (ops): fresh archive (section 5); archives/...
reseed: step 2 TODO (migration-loader): load into a new database or branch (section 6)
reseed: step 3 TODO (sync-bridge): stream per §6.1 (sections 7 and 8)
reseed: step 4 TODO (sync-bridge): lag 0 and exact verify
reseed: step 5 PENDING (founder): switch each Hyperdrive config; keep the old target until verified; founder: switch Hyperdrive; keep old target
reseed: plan_digest: <16 hex>
reseed: result: dry-run
reseed: hyperdrive_pending: yes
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
- Unit: `node --test test/reseed-cli.test.ts` (arg parsing, digest gate, exit
  codes) and `node --test test/reseed.test.ts`.

## I9 erasure-replay drill (preview restore)

Runnable drill for invariant I9 after a preview restore (#3390, #3028). Uses
`sync-bridge erasure-replay` (`apps/sync-bridge/bin/erasure-replay.ts` /
`runErasureReplay`). Never paste connection strings, HMAC values, user ids or
document values into chat, tickets or the ledger.

### Preconditions

- Preview Postgres restored (or a synthetic resurrect) while Mongo
  `erasure_ledger` (or `sync.erasure_ledger`) still holds at least one entry
  newer than the restore point / `T_rb` wall time.
- `SYNC_BRIDGE_FLIP_PG_URL` points at that preview target.
- Optional `SYNC_BRIDGE_MONGO_URI` for the dual-store half of the scan and for
  syncing Mongo ledger rows into Postgres before apply.

### Commands

```bash
cd apps/sync-bridge

# 1) Dry-run: prints plan + plan_digest + scan. Exit 4 when unclean
#    (erased_subjects_present>0) — that is the expected pre-apply signal on a
#    restore that resurrected an erased subject. Exit 0 only when the scan is
#    already clean.
SYNC_BRIDGE_FLIP_PG_URL="$SYNC_BRIDGE_FLIP_PG_URL" \
  SYNC_BRIDGE_MONGO_URI="$SYNC_BRIDGE_MONGO_URI" \
  node bin/erasure-replay.ts \
  --environment preview \
  --operator ops.preview \
  --restore-point 2026-10-01T00:00:00.000Z
# --t-rb <ISO8601> is an alias for --restore-point (same wall-time semantics).

# 2) Apply with the digest from step 1. Exit 0 only when the post-apply scan
#    reports erased_subjects_present=0. Prints a value-free ledger draft.
SYNC_BRIDGE_FLIP_PG_URL="$SYNC_BRIDGE_FLIP_PG_URL" \
  SYNC_BRIDGE_MONGO_URI="$SYNC_BRIDGE_MONGO_URI" \
  node bin/erasure-replay.ts \
  --environment preview \
  --operator ops.preview \
  --restore-point 2026-10-01T00:00:00.000Z \
  --apply --confirm-plan-digest <plan_digest>

# 3) Re-scan (dry-run): must exit 0 with erased_subjects_present=0.
SYNC_BRIDGE_FLIP_PG_URL="$SYNC_BRIDGE_FLIP_PG_URL" \
  SYNC_BRIDGE_MONGO_URI="$SYNC_BRIDGE_MONGO_URI" \
  node bin/erasure-replay.ts \
  --environment preview \
  --operator ops.preview \
  --restore-point 2026-10-01T00:00:00.000Z
```

### Expected PASS output (step 2)

```
erasure-replay: erasure-replay plan on preview
erasure-replay: step 1 DONE (sync-bridge): load erasure-ledger entries newer than the restore point; entries=<n>
erasure-replay: step 2 DONE (erasure_orchestrator): apply each entry to Postgres (anonymise typed users; clear raw.docs); applied=<n>
erasure-replay: step 3 DONE (sync-bridge): dual-store presence scan; PASS when erased_subjects_present = 0; erased_subjects_present=0
erasure-replay: plan_digest: <16 hex>
erasure-replay: result: applied
erasure-replay: applied: <n>
erasure-replay: scan: erased_subjects_present=0 scanned=<n> postgres_present=0 mongo_present=0
erasure-replay: ledger draft:
---
step_id: erasure-ledger-replay
environment: preview
plan_digest: <16 hex>
...
result: PASS
---
```

Exit codes: `0` clean dry-run / applied / already-applied; `2` usage; `3`
digest gate; `4` refusal or unclean scan (`scan-not-zero`); `5` connect
failure.

### Evidence / ledger entry

1. Save the printed ledger draft under `docs/migration/ledger/` with the
   founder-filled approval fields (`approver`, `approval_quote`,
   `approved_at`, `run_id`).
2. Record in the migration ledger (or the preview restore ticket) only:
   - `step_id: erasure-ledger-replay`
   - `environment: preview`
   - `plan_digest`
   - `pre_counts` / `post_counts` lines from the draft
   - `result: PASS`
   - the dry-run exit `4` (unclean) then apply exit `0` as the drill sequence
3. Automated proof of the same contracts (no live preview required):

```bash
cd apps/sync-bridge
node --test test/erasure-cli.test.ts test/erasure-replay.test.ts
```

### Still outstanding on #3028

Retention windows, dual-store I5/I5b coverage beyond the I9 presence scan, and
founder decision 5. This drill covers the I9 replay path only.

## Out of this runbook

- Live PlanetScale, Railway, Depot, Cloudflare or Hyperdrive calls from an
  agent workspace.
- Clearing `RESEED_REQUIRED` with `clear-halt` (it never does; only a re-seed
  does).
- The D3 typed-table seed from a dump (`capture-apply.dump-under-load-d3`).
