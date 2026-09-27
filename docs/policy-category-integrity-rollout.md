# Policy category integrity rollout (#349 / #350)

This is the Wave 2B release contract. It has been executed on dev, staging, and
production Atlas (see Execution status). Production apply is gated in
`apps/api/scripts/policy-category-integrity-migration.cjs` (reviewed Atlas
fingerprint + `POLICY_CATEGORY_INTEGRITY_PRODUCTION_AUTHORIZE` sentinel).

## Execution status (as of 2026-07-20)

- The policy/category integrity migration has been applied on **dev**,
  **staging**, and **production Atlas** (`gogocash.4prpd9j.mongodb.net/gogocash`,
  fingerprint `f3a5dff559dda931`): quarantine=0; durable marker
  `key=category-integrity`, `status=ready`, `migration_version=2`.
- Canonical production uses Railway Mongo `rs0`; the historical `api-beta` /
  `admin-beta` names are compatibility aliases, not a separate data plane.
- Production admin BFF must use private Railway upstream
  `API_URL=http://gogocash-api.railway.internal:8080` (not
  `*.up.railway.app` / public `api.gogocash.co`). Browser mode uses
  `NEXT_PUBLIC_API_URL=https://api.gogocash.co`. On Railway the admin
  BFF fails closed if `API_URL` is missing or public-edge
  (`ADMIN_UPSTREAM_*` 503). See
  [`docs/railway-env-matrix.md`](railway-env-matrix.md#gogocash-admin).
- Dev and staging Railway Mongo remain authenticated single-node replica sets
  (`rs0`; MongoDB 8.0.4 on dev, 8.3.4 on staging) with committing transactions.
- Production apply remains fail-closed without the authorize sentinel and the
  reviewed fingerprint; do not broaden that allowlist without a fresh dry-run.

The status above is historical. It predates the retirement of the dev and
staging Railway lanes.

## Hosted QA environment identity (as of 2026-09-27)

Railway runs exactly two environments, `preview` and `production`. The hosted
QA harness (`scripts/policy-category-integrity-qa.sh` and
`scripts/staging-policy-lifecycle-qa.sh`) therefore accepts exactly one
environment name:

- `ENVIRONMENT=preview`. This is the exact value `GET /offer/deployment-proof`
  reports from Railway's `RAILWAY_ENVIRONMENT_NAME`.
- `API_URL=https://api-preview.gogocash.co`, exactly.
- `ADMIN_URL=https://admin-staging.gogocash.co`, exactly. It is a live alias of
  the preview Admin service and its documented `NEXTAUTH_URL` host. The Admin
  proxy's deployment proof, not the hostname, binds it to the preview API and
  the exact SHA.
- `ENVIRONMENT=dev` and `ENVIRONMENT=staging` are retired. Both scripts refuse
  them with exit 64 before any network, database or file work.
  `api-staging.gogocash.co` is dead.
- Every marker, operator confirmation and signed evidence file carries
  `preview`, for example `policy-qa-preview-...` and
  `run-policy-category-integrity-qa:preview:...`. The evidence schema
  `gogocash.policy-category-qa.v2` is unchanged; its `environment` field is
  verified on every read.
- There is one stage. The former dev-then-staging promotion no longer exists
  because there is no second non-production lane. CI unit specs cover what the
  dev stage used to cover before merge.

Two founder decisions still block a full preview run. See
[Known blockers](#known-blockers-founder-decisions-pending).

## Non-negotiable safety contract

- MongoDB must report replica-set or mongos topology with session support.
- The migration dry run is zero-write. Apply is permitted only after a reviewed
  empty quarantine, a verified backup, and all old writer binaries are drained.
- Railway `GET /offer/deployment-proof` must attest the requested environment
  (`preview`) and the exact 40-character `CANDIDATE_SHA` before the QA harness
  makes any hosted mutation.
- The QA checkout, script, and hosted Playwright spec must be tracked, clean,
  and byte-identical to that SHA.
- Every fixture is marker-owned. The harness never selects an existing human
  category, policy, offer, command, cleanup row, or media object.
- Category tombstones are permanent integrity records. Final cleanup must not
  delete them.
- Credentials, Mongo URIs, bearer tokens, and the evidence HMAC key must stay in
  environment variables and must never be copied into evidence.

## 1. Topology, backup, and writer drain

For each environment, record the candidate SHA and run:

```javascript
db.adminCommand({ hello: 1 });
```

`setName` or `msg: "isdbgrid"`, plus `logicalSessionTimeoutMinutes`, is
required. A standalone MongoDB deployment blocks migration and acceptance.
(Status 2026-07-18: dev and staging now run authenticated single-node replica
sets — rs0; MongoDB 8.0.4 dev / 8.3.4 staging — with committing transactions,
so this gate passes on both; it remains a hard gate for any future environment,
including production.)

Take a restorable backup without printing its URI:

```bash
mongodump --uri "$MONGO_URI" \
  --archive="policy-integrity-${ENVIRONMENT}-${CANDIDATE_SHA}.archive" --gzip
```

Restore that archive into an isolated database and run the migration dry run
against the restore. Create a credential-free `BACKUP_EVIDENCE_FILE` containing
at least the candidate SHA, the reviewed Mongo target fingerprint, archive
digest, restore target, restore timestamp, and successful verification result.
The hosted harness checks that the file contains both the SHA and fingerprint.

Apply requires a full maintenance window, not a rolling deploy. Inventory every
service that can write the target database, including API instances, cron jobs,
queue consumers, one-off workers, and both old and candidate deployments. Save
the reviewed inventory and current deployment SHAs before changing scale:

```bash
railway status --environment "$ENVIRONMENT" --json \
  > "railway-${ENVIRONMENT}-before-writer-drain.json"
railway service list --environment "$ENVIRONMENT" --json \
  > "railway-${ENVIRONMENT}-writer-services.json"
```

Do not copy provider variables or Mongo credentials into either file. Block new
API ingress at the routing layer, stop every scheduler/background trigger, and
then scale every writer service to zero in every configured region. Derive the
region IDs from the reviewed status output; do not assume a default region:

```bash
railway scale --environment "$ENVIRONMENT" --service "$WRITER_SERVICE" \
  "$WRITER_REGION=0"
```

Repeat the scale command for every writer service and region. Wait until
Railway reports zero running replicas, the ingress path is blocked or returns
the maintenance response, all background triggers are stopped, and the
load-balancer/application metrics report zero in-flight requests. The candidate
API must also be at zero replicas. Run the migration from a separate operator
shell; `railway run` executes on the operator machine and is not proof of
private-network access.

Create a credential-free JSON evidence file no larger than 64 KiB. It must be a
regular file, not a symlink. It must be recorded during the maintenance window
and is accepted for at most 30 minutes:

```json
{
  "schema": "gogocash-policy-writer-drain-v1",
  "environment": "dev",
  "candidate_sha": "0123456789012345678901234567890123456789",
  "target_fingerprint": "0123456789abcdef",
  "recorded_at": "2026-07-17T12:00:00.000Z",
  "ingress": "blocked",
  "inflight_requests": 0,
  "background_jobs": "stopped",
  "writer_deployments": [
    {
      "service": "gogocash-api",
      "deployment_sha": "0123456789012345678901234567890123456789",
      "replicas": 0,
      "state": "stopped"
    }
  ]
}
```

`writer_deployments` must enumerate every reviewed writer, not merely one
example service. Re-read the file, compare it with Railway state, and bind its
exact bytes to apply:

```bash
export POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE="writer-drain-${ENVIRONMENT}-${CANDIDATE_SHA}.json"
export POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_SHA256="$({ shasum -a 256 "$POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE" || sha256sum "$POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE"; } | awk 'NR == 1 { print $1 }')"
export POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_CONFIRM="drained-all-writers:${ENVIRONMENT}:${CANDIDATE_SHA}:${MONGO_TARGET_FINGERPRINT}:${POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_SHA256}"
```

Do not restore traffic until migration apply succeeds, the candidate API is the
only writer version, and its readiness endpoint proves the published marker.
For the later hosted QA phase, separately record that no old writer returned:

```bash
export WRITER_DRAIN_CONFIRM="drained-old-writers:${ENVIRONMENT}:${CANDIDATE_SHA}:${MONGO_TARGET_FINGERPRINT}"
```

## 2. Mandatory migration dry run and apply

**Precondition for a preview QA run:** the preview database must already
report the ready v2 `category-integrity` marker. The migration script labels
its own target (`dev`, `staging` or `production`) and refuses `preview`, so it
cannot be run against the preview database as written (see the note at the
end of this section).

Run from `apps/api` with Node 26:

```bash
node scripts/policy-category-integrity-migration.cjs
```

Review the sanitized target, explicit database, fingerprint, counts, every
backfill, and `quarantine: []`. Do not apply unexplained quarantine rows.

```bash
export POLICY_CATEGORY_INTEGRITY_APPLY=1
export POLICY_CATEGORY_INTEGRITY_ENVIRONMENT='<migration label: dev, staging or production>' # never "$ENVIRONMENT": the migration refuses preview (note below)
export POLICY_CATEGORY_INTEGRITY_TARGET_FINGERPRINT="$MONGO_TARGET_FINGERPRINT"
export POLICY_CATEGORY_INTEGRITY_CANDIDATE_SHA="$CANDIDATE_SHA"
# Set POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_FILE,
# POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_EVIDENCE_SHA256, and
# POLICY_CATEGORY_INTEGRITY_WRITER_DRAIN_CONFIRM exactly as shown above.
export POLICY_CATEGORY_INTEGRITY_CONFIRM="apply-category-integrity-v2:${ENVIRONMENT}:${CANDIDATE_SHA}:<database>:${MONGO_TARGET_FINGERPRINT}"
node scripts/policy-category-integrity-migration.cjs --apply
```

Apply publishes readiness last. If interrupted, keep writers drained, retain
the failed marker, investigate, rerun dry-run, and resume idempotently.

Note: the migration script's own environment label is separate from the QA
harness. `policy-category-integrity-migration.cjs` still accepts only `dev`,
`staging` or `production`, and this preview identity change does not modify
it. It refuses `preview`. Before a preview QA run, confirm that the preview
database already reports the ready v2 `category-integrity` marker. If it does
not, a preview apply needs a reviewed change to the migration script's
environment gate first.

## 3. Prepare the controlled upstream Involve fixture and removal hook

The deployed API has no marker-only Involve injection endpoint. The harness
therefore refuses to pretend that a manual offer proves the Involve writer.
Before `PHASE=prepare-retire`, create a controlled upstream Involve QA offer
whose numeric ID is `INVOLVE_QA_OFFER_ID` and whose raw `categories` value is
exactly `QA_MARKER`.

The phase explicitly authorizes one normal admin Involve sync:

```bash
export INVOLVE_SYNC_CONFIRM="sync-involve-qa:${ENVIRONMENT}:${QA_MARKER}:${INVOLVE_QA_OFFER_ID}"
```

Provider removal is part of prepare, not an unsigned purge-day assertion.
Supply a reviewed executable regular-file hook (symlinks are refused) tracked
by `CANDIDATE_SHA`. Its digest and operator confirmation are bound to the
environment, SHA, marker, and offer:

```bash
export INVOLVE_REMOVE_HOOK='scripts/<reviewed-involve-remove-hook>.sh'
export INVOLVE_REMOVE_HOOK_SHA256='<lowercase 64-character SHA-256>'
export INVOLVE_REMOVE_CONFIRM="remove-involve-qa:${ENVIRONMENT}:${CANDIDATE_SHA}:${QA_MARKER}:${INVOLVE_QA_OFFER_ID}:${INVOLVE_REMOVE_HOOK_SHA256}"
```

The hook receives those values, `MONGO_TARGET_FINGERPRINT`, and
`QA_EVIDENCE_HMAC_KEY` through its environment. It must remove only the exact
controlled provider fixture, query the provider again, and emit one signed
`gogocash.policy-category-qa.v2` JSON document with phase
`upstream-removal`, `passed: true`, `upstream_removed: true`,
`upstream_absent_verified: true`, the exact offer ID and hook digest, plus the
same environment/SHA/marker/target binding. Missing, dirty, non-executable,
wrong-digest, unsigned, or target-mismatched hooks fail before hosted mutation.

After retirement, the script first proves the fixture arrived through a real
sync and that its raw category survived with `categories_normalized: null`.
It then runs the removal hook immediately, verifies its signed provider-absence
evidence, syncs again, and proves no resurrection. Involve sync only marks a
vanished local row `disabled: true, type: old`; it does not delete it. The exact
local `_id` and disabled document are therefore preserved in signed prepare
evidence for post-grace cleanup.

## 3.1 Required hosted failure-injection control plane

Prepare evidence cannot pass without this proof. The API exposes
`POST`/`DELETE /policy/qa/failure-injection` solely to arm or
disarm one short-lived `after-media-put-before-db-commit` failure. It is denied
by default and in production. Enabling it requires all of:

- Railway environment exactly `preview` and its exact 40-character
  `RAILWAY_GIT_COMMIT_SHA` in the body. `dev` and `staging` runtimes are denied,
  and production is always denied;
- `POLICY_QA_FAILURE_INJECTION_ENABLED=policy-qa-failure-injection-v1`;
- `POLICY_QA_FAILURE_INJECTION_SECRET` containing at least 32 bytes;
- support-or-higher admin authentication;
- a marker-owned request key, `one_shot: true`, and TTL from 1 to 60 seconds;
- a timing-safe SHA-256 HMAC in `x-policy-qa-failure-confirmation`, bound to the
  HTTP action and every body field.

The injectable `PolicyQaFailureInjectionHook.consumeOnce()` deletes a matched
arm before returning `true`, so a throwing caller cannot inject twice. The
aggregate service must consume it immediately after the command-owned media Put
and before beginning the Mongo transaction. Keep the sentinel unset outside an
explicit, signed failure-recovery exercise.

The candidate-tracked `scripts/staging-policy-lifecycle-qa.sh` performs the
exercise. It verifies deployment proof before arming, always sends a signed
DELETE from its exit trap after any arm attempt (including a malformed or
truncated successful arm response), and accepts evidence only after the exact
command is `failed` with the controlled after-Put error, category and policy
counts are zero, the command-owned cleanup and URL registry rows are `deleted`,
unresolved cleanup debt is zero, and a cache-bypassed media probe returns
exactly `404` or `410`.

## 4. Prepare-retire phase

The safe default is always inert:

```bash
./scripts/policy-category-integrity-qa.sh
```

It prints `NO NETWORK; NO WRITES` and creates no temp or evidence directory.

For a real run, use a unique marker such as
`policy-qa-preview-20260927t120000z-alice`. The admin token must be approver-or-
higher because the phase creates and deletes its marker-owned reference offer.
The UI credentials are used only by real Playwright against the real Admin and
API; the spec installs no route mocks.

Preview is the shared release lane, so plan the run:

- The admin-staging, app-staging and preview fronts and the auto-promoted main
  lane all read the preview database. QA fixtures are briefly visible there.
  Writer drain means draining the shared preview lane, so pick a quiet window.
- Pause automerge and preview promotion for the whole run. A main push
  redeploys preview mid-run, which drops the in-memory failure-injection arm.
  Checks then fail closed but can leave `CLEANUP REQUIRED` fixtures.
- The preview database is literally named `test`. `MONGO_URI` must name it
  explicitly (`.../test`). Never use `/gogocash`, which is the near-empty
  split-brain database.
- Setting `POLICY_QA_FAILURE_INJECTION_ENABLED` and
  `POLICY_QA_FAILURE_INJECTION_SECRET` on `gogocash-api-preview` is a live
  configuration change that needs explicit authorization. Unset both again
  after the exercise, and check presence only, never the value.

```bash
export EXECUTE=1
export PHASE=prepare-retire
export ENVIRONMENT=preview
export API_URL=https://api-preview.gogocash.co
export ADMIN_URL=https://admin-staging.gogocash.co
export CANDIDATE_SHA='<40-char deployed SHA>'
export QA_OWNER=alice
export QA_MARKER=policy-qa-preview-20260927t120000z-alice
read -rs -p 'MONGO_URI (explicit preview database URI ending in /test): ' MONGO_URI; echo; export MONGO_URI
export MONGO_TARGET_FINGERPRINT='<reviewed dry-run fingerprint>'
export BACKUP_EVIDENCE_FILE='<verified backup evidence file>'
export WRITER_DRAIN_CONFIRM="drained-old-writers:${ENVIRONMENT}:${CANDIDATE_SHA}:${MONGO_TARGET_FINGERPRINT}"
read -rs -p 'QA_EVIDENCE_HMAC_KEY (secret, at least 32 characters): ' QA_EVIDENCE_HMAC_KEY; echo; export QA_EVIDENCE_HMAC_KEY
read -rs -p 'ADMIN_JWT (approver-or-higher API token): ' ADMIN_JWT; echo; export ADMIN_JWT
export ADMIN_UI_EMAIL='<real preview admin email>'
read -rs -p 'ADMIN_UI_PASSWORD (real preview admin password): ' ADMIN_UI_PASSWORD; echo; export ADMIN_UI_PASSWORD
export INVOLVE_QA_OFFER_ID='<controlled upstream numeric offer id>'
export INVOLVE_SYNC_CONFIRM="sync-involve-qa:${ENVIRONMENT}:${QA_MARKER}:${INVOLVE_QA_OFFER_ID}"
export INVOLVE_REMOVE_HOOK='scripts/<reviewed-involve-remove-hook>.sh'
export INVOLVE_REMOVE_HOOK_SHA256='<reviewed hook SHA-256>'
export INVOLVE_REMOVE_CONFIRM="remove-involve-qa:${ENVIRONMENT}:${CANDIDATE_SHA}:${QA_MARKER}:${INVOLVE_QA_OFFER_ID}:${INVOLVE_REMOVE_HOOK_SHA256}"
read -rs -p 'POLICY_QA_FAILURE_INJECTION_SECRET (same 32-byte-or-longer value configured on the target API): ' POLICY_QA_FAILURE_INJECTION_SECRET; echo; export POLICY_QA_FAILURE_INJECTION_SECRET
export POLICY_QA_FAILURE_CONFIRM="run-policy-failure-injection:${ENVIRONMENT}:${CANDIDATE_SHA}:${QA_MARKER}-failure:${QA_MARKER}-failure-after-put:${MONGO_TARGET_FINGERPRINT}"
export QA_CONFIRM="run-policy-category-integrity-qa:${ENVIRONMENT}:${CANDIDATE_SHA}:${QA_MARKER}:${MONGO_TARGET_FINGERPRINT}"
./scripts/policy-category-integrity-qa.sh
```

The phase proves, in order:

1. Railway deployment proof equals the requested environment and SHA.
2. Aggregate capability reports replica-set or mongos.
3. A separately marker-owned one-shot aggregate fails after media Put and before
   database commit; signed evidence proves exact clean compensation, zero owner
   data, media `404`/`410`, and zero unresolved cleanup debt.
4. A marker-owned aggregate persists category, terms, banner text, icon, and a
   real one-pixel Default banner; the media URL is readable.
5. Repeating the exact multipart body and request key returns the identical
   aggregate response.
6. Aggregate rename retains the original alias.
7. A marker-owned offer referencing only that retained alias causes exact
   `409 POLICY_CATEGORY_REFERENCED` counts: direct 0, normalized 1, unique 1.
8. After exact-ID offer deletion, real Admin UI Playwright proves Save/reload,
   unsaved Close, section Cancel, persisted Clear and Default banner
   persistence through same-origin `/api/backend/policy/aggregate`. It then
   performs Delete content and Retire through their exact same-origin lifecycle
   proxies, asserting URL, method, request JSON and authoritative response.
   Browser traffic to the direct API origin is forbidden.
9. Both exact UI lifecycle commands replay identically through the API; Delete
   content preserves the icon and schedules media cleanup.
10. Retire succeeds only at zero references and active category/policy selectors
    exclude the result.
11. The controlled upstream Involve fixture preserves raw data without category
    resurrection; the signed hook removes it upstream immediately, a second
    sync proves absence, and the exact disabled local fixture is retained only
    for the signed post-grace cleanup.
12. The cleanup journal reaches `deleted`, the Default banner URL is gone, all
    commands are committed, no unexpected marker offers/policy remain, and only
    the retired category, the exact signed disabled Involve row, and permanent
    tombstones remain.

Media absence requires an exact cache-bypassed `404` or `410`. A timeout,
connection failure, `403`, or `5xx` is not accepted as deletion evidence.

Replacement cleanup is deliberately fail-safe. Only an R2 asset carrying an
exact command owner key, attempt token, object key, content hash, and a matching
committed lifecycle command is eligible for automatic physical deletion. A
string-only legacy URL is never deleted from a reference scan: it remains
`pending` with `reconciliation_required: true`, even when Category, Offer, and
Brand currently show no reference. Record these retained rows as storage debt
and reconcile ownership manually; never clear the flag merely to make a
rollout green. The marker-owned Default banner used by this harness is
command-owned, so its cleanup must still reach `deleted`. An
`ambiguous-upload` row has the same manual-reconciliation contract: it records
a fresh URL retained because the primary read or transaction commit outcome
could not prove that compensation was safe.

The signed output is
`evidence/policy-category-integrity/<marker>-prepare-retire.json`. Preserve it;
it is required for post-retention purge.

## 5. Production-promote receipt

There is no second non-production lane to promote through. The signed preview
prepare-retire evidence is the receipt for the human production-promote review
of that exact `CANDIDATE_SHA`. The harness never writes to production, and
production acceptance is not part of this script.

## 6. Separately authorized post-30-day purge

Purge cannot be performed by the prepare phase. Wait until the recorded
`purge_after` (the 30-day retention boundary) and take a fresh verified backup.
The controlled upstream fixture was already removed and signed during prepare.
Use a superadmin token:

```bash
export EXECUTE=1
export PHASE=purge
export ENVIRONMENT=preview
export API_URL=https://api-preview.gogocash.co
export ADMIN_URL=https://admin-staging.gogocash.co
export CANDIDATE_SHA='<same accepted SHA>'
export QA_OWNER=alice
export QA_MARKER='<exact marker from prepare-retire>'
read -rs -p 'MONGO_URI (same explicit database URI): ' MONGO_URI; echo; export MONGO_URI
export MONGO_TARGET_FINGERPRINT='<same target fingerprint>'
export BACKUP_EVIDENCE_FILE='<fresh verified backup evidence file>'
export WRITER_DRAIN_CONFIRM="drained-old-writers:${ENVIRONMENT}:${CANDIDATE_SHA}:${MONGO_TARGET_FINGERPRINT}"
read -rs -p 'QA_EVIDENCE_HMAC_KEY (same evidence key): ' QA_EVIDENCE_HMAC_KEY; echo; export QA_EVIDENCE_HMAC_KEY
export PREPARE_EVIDENCE_FILE='<signed prepare-retire evidence>'
read -rs -p 'SUPERADMIN_JWT (superadmin API token): ' SUPERADMIN_JWT; echo; export SUPERADMIN_JWT
export INVOLVE_QA_OFFER_ID='<same upstream fixture id>'
export QA_CONFIRM="purge-policy-category-integrity-qa:${ENVIRONMENT}:${CANDIDATE_SHA}:${QA_MARKER}:${MONGO_TARGET_FINGERPRINT}"
./scripts/policy-category-integrity-qa.sh
```

The phase verifies both the prepare signature, its required embedded after-Put
failure proof, and its embedded signed upstream removal evidence. It checks
`purge_after`, runs a real Involve sync, and refuses if the provider fixture
returned. Because sync only disables, it re-verifies and explicitly deletes the
exact signed local fixture `_id`, proves both that ID and the source/offer/marker
identity are absent, and atomically writes a signed local-cleanup checkpoint.
A rerun accepts only that exact valid checkpoint, or the verified already-absent
row identity from signed prepare evidence when a process stopped between delete
and checkpoint rename. Only then does it purge
through the superadmin API, wait for committed media cleanup, verify media
absence, and remove exact category-owned command/cleanup QA journals. Final
Mongo audit requires category, policy, offers, media, command, and cleanup rows
to be absent while original and renamed aliases remain inactive permanent
tombstones. It writes separately signed purge evidence.

Purge is currently blocked on preview; see
[Known blockers](#known-blockers-founder-decisions-pending).

## Known blockers (founder decisions pending)

Both items below stay fail-closed. The harness has no bypass for either, and
neither may be worked around by editing a gate, reusing evidence from another
SHA, or forcing a Railway deployment.

1. **The 30-day purge requires same-SHA binding, but preview auto-promotes.**
   `PHASE=purge` requires three things to be equal: the deployed Railway
   revision, `CANDIDATE_SHA` (which must also equal local `HEAD` with
   byte-identical tracked QA artifacts), and the signed prepare evidence's
   `candidate_sha`. Purge can only run once `purge_after` has passed, at least
   30 days after prepare. Every main push auto-promotes preview, so the
   deployed revision will almost certainly have moved by then.
   - What the operator sees: purge refuses with
     `deployed revision does not match CANDIDATE_SHA`. If `CANDIDATE_SHA` is
     moved to the new SHA, it refuses with
     `PREPARE_EVIDENCE_FILE signature or ownership is invalid` instead.
   - What stays behind: the retired marker category, its permanent tombstones
     and the exact disabled Involve fixture. Retired categories are excluded
     from active selectors.
   - Options for the founder decision:
     - hold preview at the prepare SHA for 30 days, which is not realistic; or
     - redesign purge to bind the prepare evidence SHA, the current deployed
       SHA and equal hashes of the tracked QA artifacts. That is a contract
       change and is not part of the preview identity port.
2. **Cloudflare Access blocks the Playwright Admin UI phase.** The Admin custom
   domains sit behind Cloudflare Access. Browser sign-in at
   `${ADMIN_URL}/signin` gets the Access login redirect instead of the Admin
   sign-in page.
   - When it fails: step 8 of prepare-retire. This is after the after-Put
     failure proof, the marker-owned category create and the retained-alias
     rename have already run.
   - What stays behind: the exit trap deletes a pending reference offer and
     prints `CLEANUP REQUIRED: marker=... category_id=...` for the unretired
     category. Clean it up with Rollback step 3.
   - Until a founder decision lands, do not start a preview prepare-retire
     run. The candidate fix is a Cloudflare Access service token
     (`CF_ACCESS_CLIENT_ID` / `CF_ACCESS_CLIENT_SECRET`, the names
     `scripts/railway-acceptance.sh` uses) with these limits:
     - scoped to the Admin origin only;
     - never set as global Playwright `extraHTTPHeaders`;
     - passed through the environment, never argv, and never printed or
       recorded in evidence.

## Rollback

If migration, deploy, UI, API, Involve, or audit acceptance fails:

1. Drain writers immediately; do not continue promotion.
2. Preserve failed responses, signed evidence, marker IDs, cleanup rows, and the
   migration state. Never print secrets while collecting evidence.
3. If the prepare phase created a category but did not retire it, use the exact
   printed marker/category ID to remove marker offers, delete content, and
   retire. Do not purge early or delete tombstones.
4. If prepare fails after retirement, its exit trap preserves the exact local
   Involve fixture and prints `RESUME REQUIRED`; do not delete that row outside
   the signed, post-retention purge checkpoint flow.
5. If no data/index mutation occurred, correct the issue and resume the
   idempotent operation.
6. Before the first data/index mutation, a failed maintenance attempt may be
   abandoned only after proving the target is unchanged. Old writers may return
   only in that proven pre-mutation state.
7. After any data, index, or marker mutation, rollback is forward-only. Keep all
   writers drained and either repair/resume the idempotent v2 migration on the
   same target, or restore the verified pre-apply archive into an isolated
   replacement target, fully migrate that replacement through v2, and verify
   it before switching the candidate-only writers to it.
8. Never point old code at a mutated or replacement target, remove the v2
   marker to force readiness, or restore a standalone/legacy target in place.
   Re-enable ingress only after the candidate is ready and every writer
   deployment is again inventoried.

Never drop normalized identity indexes, source tombstones, or non-QA journals
ad hoc. Those are integrity records, not disposable fixtures.
