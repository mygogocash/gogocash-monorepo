# Preview testing readiness

Prepared on 2026-10-15 against main `f784bb2175626e031ff861950f75dc58a7880738`.
This is a local preparation and acceptance sheet, not an execution approval.

Update: the founder subsequently allowed the exposed live-service connectors
for the session's health verification. Read-only inspection now proceeds under
that direct instruction; disconnection is not a prerequisite for this audit.
See the [live health receipt](HEALTH-2026-10-15.md). This does not turn W-3 into
PASS or authorize privileged activation, data replacement or deployment.

Local S5 routing guards now pin the preview host, physical database and exact
branch independently of the caller's fingerprint. Verification: 103 S5 tests
passed; the full migration suite passed 777 tests with 2 skipped. Knip,
markdown/migration links, hidden-code and whitespace checks passed. Independent
review found no remaining blockers after correcting the wrong-origin test to
isolate that guard. These follow-up changes are local and unpublished.

## Current public preview

Unauthenticated checks at 14:56:58 UTC returned HTTP 200 from both
`https://api-preview.gogocash.co/health/ready` and
`https://cf-test-api.gogocash.co/health/ready`, with `status: ok`, `mongo: up`.
The customer frontend returned HTTP 200; both admin sign-in hosts redirected
to Cloudflare Access. Initial API liveness timeouts cleared on a bounded retry.

The customer manifest serves commit `b36c33015396` and points to the preview
API. Gateway proof reports revision `d58dd8861aa0`. These are older than the
preparation source. Main's CI and DevSecOps gates passed, and automatic
promotion advanced the preview branch to `f784bb2175626e031ff861950f75dc58a7880738`;
branch promotion alone does not prove Worker deployment.

The founder can inspect the current customer [preview](https://preview.gogocash.co/)
and [admin preview](https://admin-preview.gogocash.co/signin) now, using preview
accounts and Cloudflare Access. These surfaces do not prove the new W1 path.

## First interactive W1 outcome

A private preview path must show a verified deployment identity, read approved
synthetic data through the intended Postgres API Worker and enforce admin
sign-in and role refusals. Writes and unported operations stay on Nest until
their own reviewed ownership changes. The seven-day cutover exit remains a
later gate; it is not evidence that can be supplied by a frontend smoke test.

## Ordered execution prerequisites

| Stage | Concrete input and completion signal | Execution boundary |
| --- | --- | --- |
| 1. Operating model | The current read-only audit uses the founder's new session exception. Formal W-3/bootstrap acceptance still needs a reviewed record of the approved connector/credential model and actual prerequisites. | [K-D4 baseline](../ledger/entries/2026-10-08-founder-delegated-decisions.md#k-d4-agent-and-mcp-connector-scope-plan-16-decision-2-amendment-a1); the new instruction supersedes disconnection for this health audit, and no consumed diagnostic approval is reused. |
| 2. Principals | Prove three distinct owner, canonical `etl_loader`, and `verify_ro` direct LOGIN mappings; establish required baseline schemas/roles. Keep the metadata reader unchanged. | Privileged credentials and live grants need their own named approval and secure managed-store setup. |
| 3. Synthetic source | Complete the approved [Option A backup and re-seed](../d4p-preview-checklist.md#11-decision-preview-data-provenance), verify backup and index parity, then record actual images-on and applicable purge/backfill times. | Preview data replacement is destructive. Existing data has unproven provenance and cannot be downloaded to the laptop. |
| 4. Producer archive | Produce canonical full-cluster `mongodump --oplog` from the approved source, into preview-only storage. Pin key, archive hash, canonical metadata hash, provenance and oplog mode. | A raw offline seed cannot substitute for this producer archive. Read/write storage scopes and backup dispatch require exact authority. |
| 5. Bootstrap | Complete the manifest, acknowledge recovery, recompute its digest and obtain matching founder-merged archive/authorization records. Run the exact approved main source through Depot. | [Activation packet](ACTIVATION.md); no retry, reset or partial-target reuse. PASS proves load/verify/closure only. |
| 6. W1 data plane | Prove bridge schema/freshness, approved S5 definers/role handoff, role diff, exact branch-qualified Hyperdrives with caching off, and session configuration. | [S5 runbook](../w1-s5-runbook.md). Rotation remains founder-operated. Offline origin matching does not prove TLS or server/grant identity. |
| 7. Private test route | Record Worker identity, telemetry settings and rollback proof; deploy the reviewed private/canary route and eligible GET ownership. | [Preview delivery](../../cloudflare-migration/preview-runbook.md) and [gateway S6](../../../infra/cloudflare/gateway/README.md#owner-routing-migration-p2-w1). Public routing currently defaults entirely to Nest. |

The credential-free bootstrap plan currently reports eleven blockers:
owner/loader/verifier mappings; storage account/bucket; archive key/hash,
metadata hash and provenance; oplog mode; recovery acknowledgement. No matching
producer receipt was found in the inspected ledger or GitHub issues #3014 and
#3009. Fill only proven fields; keep approvals separate from preparation.

## Acceptance before founder handoff

1. Record exact frontend, gateway and API Worker identities for the test URLs.
2. Confirm readiness against the intended synthetic data plane and a closed
   loader privilege window; retain sanitized receipts only.
3. Complete Cloudflare Access and admin sign-in using a preview account;
   verify refusal for an unauthenticated caller and each restricted role.
4. Confirm an eligible read reaches the intended Worker and returns the seeded
   fixture through Postgres. A green Nest response alone does not satisfy this.
5. Open customer shops/login and admin dashboard/brands; confirm the verified
   APIs, empty/error states and session expiry behavior. Avoid money actions.
6. Provide the founder the exact tested URLs, test account's secure access path,
   known limitations and rollback operator. Record remaining cutover gates.

Credential values, raw database rows and original preview backups do not belong
in this sheet, Git, chat or screenshots. This preparation grants no production
access, new recurring service or production deployment.
