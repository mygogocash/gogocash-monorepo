# Issue #339 coupon QA sentinel

`scripts/staging-coupon-qa.sh` is dry-run by default. Its apply path is limited
to the preview API only (`QA_ENV=preview` with exactly
`API_URL=https://api-preview.gogocash.co`) and refuses every database write
unless the target database already contains a matching environment sentinel.
The QA script never creates or changes that sentinel.

`preview` is the only accepted QA environment because it is the only
non-production Railway lane and exactly the environment name that
`GET /offer/deployment-proof` reports. The retired `QA_ENV=dev` and
`QA_ENV=staging` values exit 6 before any network, database, or file work, and
production plus the legacy `*-beta` production aliases are still refused first.

An operator with access to the preview database must provision this document
separately, after independently confirming the selected database. The preview
database is named `test`; a `MONGO_URI` without a database path already
resolves to it. Never point this QA at `/gogocash`.

```javascript
db.environment_sentinels.insertOne({
  _id: "gogocash-issue-339-coupon-qa-v1",
  environment: "preview",
  purpose: "issue-339-coupon-contract-qa",
  write_enabled: true,
  provisioned_at: new Date(),
});
```

A sentinel left over from the retired lanes (`environment: "dev"` or
`"staging"`) no longer matches and the run is refused; an operator must update
it to `"preview"` deliberately. Never provision this sentinel in production. To
disable the QA write path, set `write_enabled` to `false` or remove the
sentinel.

Commit the QA scripts and application change before running apply mode. Apply
mode refuses untracked or locally modified QA scripts, then compares the local
full Git SHA to the public read-only `GET /offer/deployment-proof` response.
Railway must expose its standard `RAILWAY_GIT_COMMIT_SHA` and
`RAILWAY_ENVIRONMENT_NAME` variables to the API process. A missing, short, or
invalid Railway revision/environment fails closed. Generic build variables
such as `COMMIT_SHA`, `GIT_COMMIT_SHA`, `APP_ENV`, or `GOGOCASH_ENV` are not
deployment proof and are ignored.

Create a high-entropy QA evidence signing key (at least 32 bytes) in the
operator's secret store. Do not commit it or print it.

Preview is the shared release lane: the QA fixtures (one approved offer and two
coupons) are briefly visible to everyone using preview, and a push to `main`
redeploys preview mid-run. Pick a quiet window and pause automerge/promote for
the run.

Run once, only after the exact revision is deployed to preview. Load the
secrets without echoing them or writing them into shell history:

```bash
read -rs -p 'QA evidence HMAC key: ' QA_EVIDENCE_HMAC_KEY; echo
read -rs -p 'Preview MONGO_URI: ' MONGO_URI; echo
export QA_EVIDENCE_HMAC_KEY MONGO_URI

MODE=apply QA_ENV=preview API_URL=https://api-preview.gogocash.co \
  CONFIRM_NONPROD_WRITE=issue-339:preview ./scripts/staging-coupon-qa.sh
```

The confirmation is bound to the lane: the retired bare
`CONFIRM_NONPROD_WRITE=issue-339` fails closed. The run requires the preview
deployment proof to report environment `preview` and a revision equal to local
HEAD before it prepares any fixture.

The run writes `evidence/issue-339/preview-evidence.json` (schema
`gogocash.issue339.preview-evidence.v3`, file mode `0600`) only after the public
coupon contract passes and cleanup proves exact absence of the two coupons and
offer. The evidence is HMAC-SHA256 signed, expires after six hours, and binds:

- the exact preview API URL and environment identity;
- the exact local and deployed 40-character Git revision;
- SHA-256 hashes of the QA shell, Mongo helper, and evidence helper;
- public-contract success and exact cleanup counts.

There is no second QA stage. The former dev stage is covered before merge by the
CI unit specs for the shell guards, evidence helper, and fixture identity. The
lifecycle part of `apps/api/src/offer/staging-coupon-qa.mongo.spec.ts`
(prepare, partial failure, ownership drift, exact cleanup) runs only when
`QA_LOCAL_MONGO_URI` points at a loopback Mongo, and CI has none, so run it
locally before the preview apply:

```bash
cd apps/api && QA_LOCAL_MONGO_URI=mongodb://127.0.0.1:27017 \
  npm test -- src/offer/staging-coupon-qa.mongo.spec.ts
```

Evidence from the retired `gogocash.issue339.dev-evidence.v2` schema never
verifies.

Optional receipt check before promoting that exact SHA to production: within the
six-hour lifetime, from a clean checkout of the SHA being promoted and with the
same key loaded as above, run the command below. The receipt stays in the
checkout the apply ran in (`EVIDENCE_DIR` is relative to it), so point
`PREVIEW_EVIDENCE_FILE` at that absolute path; the artifact hashes are still
checked against this clean checkout's helpers.

```bash
REPO_ROOT="$(git rev-parse --show-toplevel)"
PREVIEW_EVIDENCE_FILE="<absolute path to the apply checkout>/evidence/issue-339/preview-evidence.json" \
  EXPECTED_REVISION="$(git rev-parse --verify HEAD)" \
  QA_SCRIPT_PATH="$REPO_ROOT/scripts/staging-coupon-qa.sh" \
  QA_MONGO_HELPER_PATH="$REPO_ROOT/scripts/staging-coupon-qa-mongo.cjs" \
  QA_EVIDENCE_HELPER_PATH="$REPO_ROOT/scripts/staging-coupon-qa-evidence.cjs" \
  node scripts/staging-coupon-qa-evidence.cjs verify
```

It verifies the signature, freshness, preview API/environment identity,
revision, and current helper hashes, and exits non-zero on any mismatch. A
copied `PASS` line, stale evidence, tampered file, different revision, or
different QA helper is rejected. This check never writes to production.

The apply path records all generated IDs before its first fixture insert. Its
EXIT cleanup validates ownership of every existing exact-ID document before it
deletes anything, deletes coupons before their offer, and then verifies absence
using exact IDs. Ownership drift stops cleanup without deleting any fixture.

## Affiliate mint reservation retention and PDPA handling

Affiliate mint reservations protect the external Involve mint from duplicate
calls across API replicas. Provider-unstarted records and safely committed
records receive an `expires_at` value and are eligible for the partial Mongo
TTL index:

- `reserved` expires after 90 days. A safe reclaim renews that absolute expiry,
  and the provider-start transition atomically removes it before any external
  mint request can begin.
- `committed` expires after 90 days, and is marked committed only after the
  exact durable deeplink cache row exists. That cache row follows the existing
  affiliate/customer data lifecycle and remains the no-remint authority after
  the reservation expires.
- `pre_mint_failed` expires after 90 days because authentication failed before
  any provider request began; retrying or deleting that record cannot duplicate
  an external mint.

`provider_started` never receives a TTL, because the provider outcome may be
uncertain. `provider_succeeded` is also retained until its durable result can be
committed into the deeplink cache. These records are retained for manual
reconciliation and operational/financial integrity; an account-deletion flow
must not describe them as immediately hard-deleted.

Use the audit-first, non-production recovery procedure in
[`affiliate-mint-reconciliation.md`](./affiliate-mint-reconciliation.md) for
durable-cache convergence and hosted index verification.

PDPA data exports include an explicit safe projection of the user's reservation
history (merchant/offer, requested destination, state, tracked link, and public
timestamps). They intentionally exclude the deterministic ID, destination
hash, owner/attempt fence tokens, lease expiry, internal failure code, and TTL
date.
