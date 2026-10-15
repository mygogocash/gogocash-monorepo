# Gated synthetic preview bootstrap

This implementation for a founder-dispatched **native Depot CI** job merged
in [PR #3505](https://github.com/mygogocash/gogocash-monorepo/pull/3505).
Publication does not authorize dispatch or database writes. The committed
`TEMPLATE.json` and `manifest.json` remain deliberately incomplete; see the
[activation packet](ACTIVATION.md), [testing readiness](TEST-READINESS.md) and
the [next provisioning step](PROVISIONING.md).

The target is logical database `gogocash-preview`, branch `main`, physical
PostgreSQL database `postgres`, direct host
`aws-ap-southeast-1-2.pg.psdb.cloud:5432`, branch suffix `k660wozwfvzq`.
`--expect-db test` names the synthetic **Mongo source** database.

## Plan and approval

Run the local, credential-free plan with an explicit source identifier:

```sh
node scripts/migration/preview-bootstrap.mjs --source-sha <40-hex-main-sha>
```

The CLI's default operation reads fixed local sources only. It creates no
children, contacts no provider and reads no credentials. `PLAN` is not an
execution authorization. The workflow additionally checks main ancestry and
hidden code before executing the selected source.

To prepare a future activation, copy the template to the fixed committed path
`docs/migration/preview-bootstrap/manifest.json`. Pin the exact connection,
session and effective identities for three distinct credentials, preview R2
account/bucket, canonical archive key/SHA-256/metadata SHA-256, register hash,
oplog mode, and recovery acknowledgement. No connection URLs or passwords
belong in either file. Direct canonical LOGIN mappings are required; no
implicit `SET ROLE`, role creation or membership changes are implemented.
Provider support for these exact mappings remains an activation prerequisite.

The full SHA-256 plan digest binds the manifest, fixed orchestration, loader,
contracts, SQL, dependency lock and executable helper sources. Source SHA and
ledger files are checked separately, so a new approval does not hash itself.
Any bound source/input change requires a new plan and matching approval.

Apply requires all of the following before provider credentials are read:

- Main-only dispatch by `KunanonJ`, exact main first-parent SHA, current-main
  ledger equality, GitHub-verified commit and strict successful CI for that SHA.
- Founder-merged PASS entries `w-1-synthetic-only-preview-waiver`,
  `w-3-agent-preview-database-credential`, `d4-seed-archive`, and a new
  `preview-bootstrap-authorization`. W-3 includes its actual connector-isolation
  prerequisite; this job cannot manufacture that evidence.
- The last change to each required ledger entry must belong to a main PR
  merged by `KunanonJ`, independently verified through GitHub. Detached
  signatures remain waived under D5. Approver text alone is insufficient.
- The two archive entries bind `data_class: synthetic`, `applies_to: preview`,
  `archive_key`, `archive_sha256`, `archive_meta_sha256`. The seed archive
  additionally records `source_database: test`,
  `archive_producer: mongo-r2-backup`, `dump_scope: full-cluster-oplog`.
  The authorization binds `plan_digest` and the fixed target fingerprint.
- A canonical full-cluster `mongodump --oplog` from the approved synthetic
  source, after `images-on` and every applicable purge/backfill. A raw generated
  offline seed is not this archive and must not be relabelled as one.

No PASS ledger or approved manifest is supplied here. The template's pending
fields refuse apply before GitHub authority lookup or any secret use.

## Secrets and execution

Only after separate authorization, provision workflow-scoped Depot secrets:

| Names | Scope and consumer |
| --- | --- |
| `PREVIEW_BOOTSTRAP_R2_ACCOUNT_ID`, `PREVIEW_BOOTSTRAP_R2_BUCKET`, `PREVIEW_BOOTSTRAP_R2_ACCESS_KEY_ID`, `PREVIEW_BOOTSTRAP_R2_SECRET_ACCESS_KEY` | Read-only access to the exact preview backup bucket, fetch step only |
| `PREVIEW_BOOTSTRAP_OWNER_PASSWORD` | Exact approved owner principal, execution step only |
| `PREVIEW_BOOTSTRAP_LOADER_PASSWORD` | Canonical `etl_loader` identity, execution step only |
| `PREVIEW_BOOTSTRAP_VERIFIER_PASSWORD` | Canonical `verify_ro` identity, execution step only |
| `PREVIEW_BOOTSTRAP_HMAC_KEY` | At least 64 even-length hex characters; temporary mode-0600 file for canonical disposition/verification |

The existing metadata-reader Keychain credential cannot satisfy any phase.
This implementation reads no Keychain items and changes no credentials.
Depot environment/secret scoping is not an approval gate. Credential creation,
permissions, publication, dispatch and SQL execution need their own authority.

Fetch retrieves only the pinned archive and checks its hash. In the runner-local
loader-derived image, canonical `archive-meta/v1` is recomputed from the bytes.
Its exact JSON line plus trailing newline must match the approved metadata hash,
including size, source namespaces, EOF and oplog bounds. The producer's
`<key>.meta.json` optime receipt is a different schema and is neither fetched
nor overwritten. Canonical system databases `admin`, `config`, `local` are
allowed and skipped by the loader; other application databases are refused. Absence of an
oplog namespace is refused, even when both bounds are null. These checks do not
independently prove synthetic origin; merged producer/custody evidence does.

The image is built locally from the same verified source and never pushed.
It runs with a read-only root, no capabilities or published ports, private
temporary storage, and a read-only input mount. Its Mongo process binds only
loopback and disables TTL. Passwords enter by inherited environment names,
never Docker arguments or URLs. Ambient database/debug overrides are refused.

The lifecycle is fixed: actual client TLS/hostname/SNI and pinned PG18 primary
identities; empty-target/closed-window checks; canonical `etl-load-open.sql`;
`etl-load-defaults.sql`; loader load; verifier verify; finally
`etl-load-close.sql`, `roles.sql`, `admin-definer-owner.sql`, closure checks.
All eight canonical gating verification checks must PASS. This does not apply
the S5/public definer functions, attach Hyperdrive or deploy any service.

## Failure and recovery

There is no automatic database retry, drop, reset or partial-load reuse. The
window is considered potentially open **before** open SQL starts because it
can partially commit. Cleanup rolls back aborted transactions and attempts
every canonical closure step. Primary and cleanup failures stay separate;
uncertainty is a failed receipt with `windowMayBeOpen: true`. Timed-out child
groups are terminated and awaited before cleanup begins.

If a runner/container is killed, no in-process cleanup guarantee survives.
The founder must immediately inspect the actual target, apply the canonical
close/regrant/handoff procedure with an authorized owner, and record closure.
Do not rerun the bootstrap over a partial target. Agree recovery/rebuild scope
and a new authorization first. Depot concurrency plus an advisory lock covers
cooperating runs; it does not exclude manual database writers.

Only sanitized phase/status/code receipts are printed. No raw database/tool
errors, archive, HMAC key, password, SQL notices or detailed reports are uploaded.
The disposable runner inputs and temporary files are removed; this is not a
claim of forensic erasure.

`empty-oplog-fallback` adds `--defer-uniques` and reports
`FOLLOW_UP_REQUIRED`, even when load and verify pass. Canonical bridge
`status --wait-past`, deferred `apply-uniques`, and their evidence remain later
gates. A successful nonempty-oplog bootstrap likewise proves only load,
verification and closure. Neither status proves W-3 PASS, new-preview health,
the seven-day fence, W1 cutover or production readiness.

## Local verification

```sh
node --test scripts/migration/test/preview-bootstrap*.test.mjs
npm run test:migration-scripts
node --test scripts/ci-workflows.test.mjs
git diff --check
```

The focused suite tests policy, shell guards, canonical lifecycle and failure
paths using offline fixtures. The [isolated PostgreSQL 18.6/image rehearsal](REHEARSAL.md)
passed on 2026-10-15, including real load/verify and failure cleanup. It used
Unix sockets and synthetic fixtures; provider routing/TLS and full bootstrap
`execute` remain untested. The [pending activation packet](ACTIVATION.md)
preserves every remaining credential, archive, custody and authority gate.
