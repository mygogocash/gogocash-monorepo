# Preview bootstrap activation packet

**PENDING — deliberately non-executable.** Prepared locally on 2026-10-15. This packet supplies no credential, permission, PASS ledger entry, publication or live-execution authority. The [isolated PostgreSQL18/image rehearsal](REHEARSAL.md) passed; provider routing/TLS and full bootstrap execution remain untested.

## Prepared

`manifest.json` copies `TEMPLATE.json` with only the current register hash filled:

- Register: `docs/migration/disposition-register.json`.
- SHA-256: `01c6ba38998f391165d7103dfb148e18945175934f4de2af878535fbf819e81e`.
- Fixed target: logical `gogocash-preview/main`; physical `postgres`; direct `aws-ap-southeast-1-2.pg.psdb.cloud:5432`; branch suffix `k660wozwfvzq`; fingerprint `9449821c14a17f7a`.
- Canonical direct LOGIN execution identities: `etl_loader`, `verify_ro`. Owner and actual connection/session mappings remain unproven.

Every unproven principal, archive, storage and oplog field remains `PENDING`; recovery acknowledgement is `false`. No password, connection URL or HMAC value belongs here. Any incomplete plan digest is preparation evidence only.

## Missing receipts

| Gate | Required evidence / current state |
| --- | --- |
| Isolated rehearsal | PASS: PostgreSQL18.6, real pg/psql, synthetic load/verify, ownership closure and both injected failures. [Receipt](rehearsal-2026-10-15.json). Unix sockets only; provider routing/TLS untested. |
| W-3 | Actual isolation/custody/lifecycle prerequisites and founder-merged PASS. Existing local W-1 says PASS; W-3 says PENDING-FOUNDER. This packet asserts no merge provenance. |
| Principal mappings | Three distinct approved direct LOGIN credentials; provider support and exact owner/loader/verifier connection, session and effective identities. PENDING. Metadata-reader identity is forbidden. |
| Synthetic source | Approved preview source with `test` as its only application database; preview images-on receipt and applicable purge/backfill times. No matching local images-on or seed-archive entry. |
| Archive/storage | Canonical `mongo-r2-backup` full-cluster `mongodump --oplog`; preview-only account/bucket; final key, archive/hash, canonical archive-meta/v1 hash and oplog mode. PENDING. |
| Recovery | Named owner reviews stop/close/regrant/handoff and killed-run/partial-target recovery. Not acknowledged; no automatic retry, reset or drop. |
| Authorization/delivery | Matching founder-merged bootstrap charter, explicit publication/dispatch authority, exact main first-parent source, verified commit, strict CI and current-main ledger equality. Local implementation only. |

A raw generated offline seed must not be relabelled as the producer archive. The archive must postdate images-on and every applicable purge/backfill. It must contain the `test` source and canonical empty-database `oplog` namespace; system databases `admin`, `config`, `local` are allowed and skipped. The producer's optime sidecar is a different schema from canonical `archive-meta/v1`.

## Proposed ledger fields — no PASS entries supplied

Use the existing base fields: `step_id`, `environment`, `plan_digest`, `operator`, `approver`, `approval_quote`, `approved_at`, `pre_counts`, `post_counts`, `run_id`, `result`. Record actual quotes, times and receipts only when available; proposed rows are not approvals.

| Record | Additional binding |
| --- | --- |
| Preview `images-on` | Actual completed operation's `applied_at` and source/recovery receipts. |
| W-3 acceptance | Actual prerequisites; `data_class: synthetic`, `applies_to: preview`. Metadata verification alone cannot change the draft to PASS. |
| `d4-seed-archive` | `data_class: synthetic`, `applies_to: preview`, `source_database: test`, `archive_producer: mongo-r2-backup`, `dump_scope: full-cluster-oplog`, exact `archive_key`, `archive_sha256`, `archive_meta_sha256`. |
| `preview-bootstrap-authorization` | Same archive/data-class/scope bindings; completed `plan_digest`; `target_fingerprint: 9449821c14a17f7a`. |

Reuse the existing exact W-1 record rather than duplicating it. D5 signatures remain waived. The job independently verifies founder merger `KunanonJ` and main PR/commit provenance; approver text alone is insufficient. W1/W3 family failure or real-data evidence blocks the original PASS.

## Next sequence

1. Review the isolated rehearsal receipt; keep live preview untouched.
2. Obtain remaining names-only mappings and producer evidence through separately authorized actions. Fill only proven fields; credential setup uses the workflow-scoped names in [README](README.md#secrets-and-execution).
3. Owner reviews recovery before acknowledgement. Freeze inputs/sources, recompute the plan and draft matching authorization; record exact main SHA separately.
4. Obtain founder-merged records and explicit publication/dispatch authority before execution.

Credential-free plan only:

```sh
node scripts/migration/preview-bootstrap.mjs --manifest docs/migration/preview-bootstrap/manifest.json --source-sha <40-hex-source-sha>
```

Empty-oplog mode requires later deferred-unique/bridge evidence. Bootstrap completion proves only load, verification and closure; it does not prove S5, Hyperdrive, deployment, preview health, seven-day fencing or production readiness.
