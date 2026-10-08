# Founder runbook, 2026-10-08 (#3009)

The founder's live steps after the delegated decisions in
[ledger/entries/2026-10-08-founder-delegated-decisions.md](./ledger/entries/2026-10-08-founder-delegated-decisions.md)
(decided by Grok Bot on founder delegation 2026-10-08, pending founder
merge). Steps are ordered and grouped by ticket. No agent runs any of them:
every command here touches a live system, so the founder runs it on their
own machine.

Every `pscale`, `atlas`, `gcloud` and `depot` command is UNVERIFIED in this
repo. Run its `--help` first, and write the exact command you ran into the
ledger entry.

## 0. Rules for every step

- **Leak rule** (d4p-preview-checklist §1). A command that prints a
  credential writes it to a protected file, never to the screen:
  `( umask 077; set +x; <command> > "$HOME/.d4p-credential.tmp" )`. Move
  the value into the password manager, then
  `rm -f "$HOME/.d4p-credential.tmp"`.
- **Never** put a password in argv, an `export`, a conninfo string, a chat,
  an issue or a commit. Let `psql` prompt.
- **Evidence** goes to a mode-700 directory, then to the private evidence
  bucket. Git, issues and the ledger get counts, digests and evidence keys
  only.
- **Never** paste a host, a connection string, a user-name suffix or an id
  anywhere.

Shell placeholders (fill in your own shell; none are secrets):

```sh
set +x
export EVID="$HOME/.gogocash-evidence/2026-10-08"
( umask 077; mkdir -p "$EVID" ) && chmod 700 "$EVID"
export DEPOT_ORG='<depot org>'
export OPS_SVC='ops-run-preview'        # confirm the name in Railway (d4p checklist §10)
export PS_ORG='<planetscale org>'
export ATLAS_PROJECT_ID='<atlas project id>'   # step 9 only
export ATLAS_CLUSTER='<atlas cluster name>'    # step 9 only
# Postgres, preview: host, user and dbname from the Console Connect page. No password here.
printf 'preview host: '; read -r PV_HOST
printf 'preview user (exact): '; read -r PV_USER
printf 'preview dbname: '; read -r PV_DB
export PGCONN="host=$PV_HOST port=5432 dbname=$PV_DB user=$PV_USER sslmode=verify-full sslrootcert=system"
unset PV_HOST PV_USER PV_DB
```

## Today, in order

| # | Ticket | Step | Needs first | Wall clock |
| - | ------ | ---- | ----------- | ---------- |
| 1 | K-D4 | Disconnect agent connectors; record the remaining names | nothing | 15 min |
| 2 | ledger | Review and merge the decisions PR (your merge is the approval) | 1 | 20 min |
| 3 | #3014 | Re-apply sync-schema + roles.sql, then preview `roles:diff` (checklist §7–§8); before any load | 1 | 20 min |
| 4 | #3026 | `pg_trgm` on preview | 1 | 5 min |
| 5 | #3033 | Preview index baseline (before any re-seed) | nothing | 15 min |
| 6 | #3044 | Index diff and parity on the baseline | 5 | 20 min |
| 7 | #3038/#3045 | Restore-drill dispatches with the G0-a fingerprint | 2 (D-0 merged) | 3–5 h of runs, 30 min hands-on |
| 8 | #3030 | G0-b auth census, 7 UTC days | 2 | 45 min if retention ≥ 7 d; else 10 min/day for 7 days |
| 9 | #3037 | Atlas: access logs, delete, remove the variable | 7 (a fresh drill PASS) | 1–1.5 h |
| 10 | #3015 | Preview G6 role split | ops-run-preview image and service | 2–3 h |
| 11 | #3013 | Preview G5 retention, then the weekly record | 10 and the G4 run id | 45 min, then 72 h before a weekly PASS |
| — | #3024 | Production G3 | G2 PASS and K-D4 | 2–3 h |

Dependencies that must hold:

- **#3044 after #3033.** No baseline, no diff.
- **#3037: delete only after a fresh restore-drill PASS** (≤ 7 days old,
  taken before the deletion). Never before.
- **#3045 S9 after D-0 and #3038.** The production `server_version` comes
  from a drill run under D-0.
- **#3046 closes on D-0.** No live step.
- **G3 PASS only after K-D4** and the conditions in the decisions entry.

## 1. K-D4: agent and MCP connector scope (15 min)

1. In every agent product you use, disconnect the PlanetScale, Railway and
   MongoDB connectors. Also disconnect any Cloudflare connector that can
   read or edit Hyperdrive configs or R2.
2. Turn off agent local-exec on this machine for every step below that
   holds a credential or a `pscale` session.
3. Open a fresh agent session and list its connector names. Record the
   names only, with the time in ICT.

Ledger: add one line to the body of the decisions entry before you merge
it, or open a follow-up entry `k-d4-connector-scope` (TEMPLATE.md,
`environment: production`, `plan_digest: none`, `run_id: dashboard`,
`post_counts: connectors_remaining=<n>`, `result: PASS`).

## 2. #3014: preview re-sync, then `roles:diff` (20 min)

Preview credential rotation waived by founder 2026-10-08. Connect (psql
prompts for the password) from the repository root at `main`. Agent
local-exec stays off while the credential is open (step 1).

**Order (decisions entry, K-D4):** re-sync the schemas and the role
manifest first, then `roles:diff`, and only after a PASS may any load run.
#3398 added the 16th manifest role `erasure_orchestrator`; a preview
database created before that merge will FAIL `roles:diff` until the re-sync
below. Do not confuse the Mongo G6 lock digest in
[`g6-plan.lock.json`](./g6-plan.lock.json) (`35621f87297e1dd4`) with a
`roles:diff` output — that digest is the Mongo G6 role-plan digest only.

```sh
psql "$PGCONN" -X -At -c 'SHOW server_version;'          # want 18.6
# Re-sync after #3398 (erasure_orchestrator) and any sync-schema change.
# sync-schema first (creates/updates sync.* objects the manifest grants on),
# then roles.sql. Existence-guarded GRANTs attach when the objects exist.
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -f apps/sync-bridge/src/state/sync-schema.sql
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -f packages/db/roles/roles.sql
( umask 077; set +x
  npm run --silent roles:diff -w @gogocash/db -- --print-query > "$EVID/d4p-role-snapshot.sql"
  psql "$PGCONN" -X -At -f "$EVID/d4p-role-snapshot.sql" > "$EVID/d4p-role-snapshot.json"
  npm run --silent roles:diff -w @gogocash/db -- --snapshot "$EVID/d4p-role-snapshot.json"
  npm run --silent roles:diff -w @gogocash/db -- --snapshot "$EVID/d4p-role-snapshot.json" --json > "$EVID/d4p-role-diff.json"
); echo "exit $?"
shasum -a 256 "$EVID/d4p-role-snapshot.json" "$EVID/d4p-role-diff.json"
```

- **PASS:** exit 0. Capture the text output (role, membership and privilege
  names and counts only; deferred privileges for absent objects are
  accepted) and the two SHA-256 lines. Expect 16 manifest roles, including
  `erasure_orchestrator`.
- **FAIL:** stop. Do not drop a provider role. Send the agent only the
  value-free names under `extra_roles`, `extra_memberships`,
  `missing_roles`, `missing_privileges` and `extra_privileges`, for an
  allowlist or manifest PR.
- **K-D4 condition 2** is this PASS: no role beyond the manifest and the
  allowlist. **Before any load** (decisions entry): this PASS must hold.

Also check K-D4 condition 3, names only: open the `gogocash-preview`
branches and service tokens in the Console, and confirm that every one is
yours.

Ledger: edit `entries/2026-10-07-d4p-create-preview-database.md`.

- `post_counts: roles_diff=PASS missing=0 extra=0 attribute_drift=0 membership_drift=0 privilege_drift=0 snapshot_sha256=<64-hex>`
- `result: PASS`
- In the body: the evidence keys, "re-applied sync-schema.sql then roles.sql
  before roles:diff", "Preview credential rotation waived by founder
  2026-10-08", and "agent local-exec off". Leave other founder fields that
  are still `PENDING-FOUNDER` untouched until this PASS.

## 3. #3026: `pg_trgm` on preview (5 min)

```sh
psql "$PGCONN" -X -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS pg_trgm;'
psql "$PGCONN" -X -At -c "SELECT extname || ' ' || extversion FROM pg_extension WHERE extname = 'pg_trgm';"
```

Capture the `pg_trgm <version>` line. Record it in the body of the same
`d4p-create-preview-database` entry. Undo: `DROP EXTENSION pg_trgm;`
(before the load only).

## 4. #3033: preview index baseline (15 min)

Run it before the synthetic re-seed (checklist §11). If the re-seed has
already run, stop: the baseline would describe the seed, not the live
preview indexes. Tell the agent instead.

```bash
railway ssh --environment preview --service gogocash-api-preview -- \
  'node -r ./scripts/register-swc-runtime.cjs scripts/export-mongo-index-baseline.ts --json --no-multikey-probe 2>/dev/null' \
  > "$EVID/mongo-index-baseline.preview.json" && jq empty "$EVID/mongo-index-baseline.preview.json"
shasum -a 256 "$EVID/mongo-index-baseline.preview.json"
jq '.baselineVersion' "$EVID/mongo-index-baseline.preview.json"     # want 2
```

- **Capture:** the SHA-256, `baselineVersion`, and the number of
  collections and indexes from the exporter's summary (counts only).
- **Store:** upload the file to the private evidence bucket under
  `index-baseline/preview/2026-10-08/`. Never commit it (decided).
- **Ledger:** `entries/2026-10-08-index-baseline-preview.md` from
  TEMPLATE.md.
  - `step_id: index-baseline-preview`, `environment: preview`,
    `plan_digest: none`
  - `post_counts: collections=<n> indexes=<n> sha256=<64-hex>`
  - `run_id: dashboard`, `result: PASS`
  - In the body: the evidence key.

## 5. #3044: diff and parity against the baseline (20 min; after step 4)

The outputs go outside the repository.

```bash
npm run diff:index-baseline -w gogocash-api -- --baseline "$EVID/mongo-index-baseline.preview.json" --out "$EVID/index-diff.preview.json"
```

Then run the D1 parity script in
[d1-index-parity.md](./d1-index-parity.md), from `packages/db`, with
`BASELINE="$EVID/mongo-index-baseline.preview.json"`. Look up
`uniq_live_mycashback_claim_contact` (D1 question 5): is it present in the
baseline or not? Send the agent only the value-free failure rows
(collection, index, class) and that one answer.

## 6. #3038 / #3045 / #3046: D-0 drill dispatches (3–5 h of runs, 30 min hands-on)

Run these only after the decisions PR (D-0) is merged.

1. Confirm in the last `mongo-backup` run log that `BACKUP_RETENTION_DAYS`
   is unset ("keeping all archives"). Do not set it.
2. Read the archive key names from the Cloudflare dashboard. Pick at least
   4 weekly archives, each at least 7 days apart, all after 2026-07-28 and
   each with a `.sha256` sidecar. Never download an archive.
3. Dispatch one run at a time and wait for each to finish. Avoid Mondays
   05:00–06:00 UTC (12:00–13:00 ICT).

```bash
# UNVERIFIED in this repo: read `depot ci dispatch --help` first.
# Newest archive first (no key). This run also counts as the fresh restore PASS for #3037.
depot ci dispatch --org "$DEPOT_ORG" --repo mygogocash/gogocash-monorepo \
  --workflow mongo-restore-drill.yml --ref main \
  --input g0a_fingerprint=true -o json
# Then each historical archive, one at a time.
depot ci dispatch --org "$DEPOT_ORG" --repo mygogocash/gogocash-monorepo \
  --workflow mongo-restore-drill.yml --ref main \
  --input archive_key=mongo/railway-<UTC stamp>.archive.gz \
  --input g0a_fingerprint=true -o json
```

- **Capture, per run:** the run id; the `G0-a fingerprint` summary line;
  and the `Archive server_version`, `oplog first_ts` and `oplog last_ts`
  summary lines. Download the `g0a-fingerprint-<run id>` and
  `archive-meta-<run id>` artifacts into `$EVID`. Then compare them:

  ```bash
  npm run archive:g0a -w @gogocash/data-model -- compare "$EVID"/g0a-*.json
  ```

  Use only drill artifacts here; never mix in an archive-side line.
- **Ledger:** `entries/<date>-g0a-usermycashbacks-frozen.md`
  (TEMPLATE.md, `environment: production`, `plan_digest: none`).
  - `run_id`: the run ids, comma-separated.
  - `post_counts: archives=<n> verdict=frozen|differs`
  - The body holds the g0a-fingerprint.md comparison table.
  - `result: PASS` only when the verdict is `frozen`. If anything differs,
    follow the plan §2.1 G0 path (D4 is blocked).
- **#3045 S9:** post the newest run's `server_version` on #3045 (a version
  number only). The agent then pins it in the capture-probes matrix.

## 7. #3030: G0-b auth census (7 UTC days)

The laptop-pipe exception is decided in the decisions entry. Follow
[g0b-auth-census.md](./g0b-auth-census.md) sections 1–5 exactly. Never add
`tee` or save the raw lines.

1. Resolve `SERVICE` (section 1). Check `railway deployment list` for a
   redeploy inside the window.
2. Collect and check the first day, then loop:
   - **If log retention is 7 days or more:** today, collect the 7 complete
     UTC days 2026-10-01 to 2026-10-07 with the section 2 loop.
   - **If it is shorter:** each day, collect the UTC day that just ended
     (07:00 ICT or later), for 7 days. The last day is collected on
     2026-10-15.
3. Merge and summarise (section 3), keeping the `--summary` output local:

   ```sh
   node scripts/migration/mongo-auth-census.mjs --merge g0b-2026-10-*.pairs.json > g0b.pairs.json
   node scripts/migration/mongo-auth-census.mjs --summary g0b.pairs.json
   shasum -a 256 g0b.pairs.json
   ```

4. Upload the pairs file, then delete the local copies (section 4).

Ledger: `entries/<date>-g0b-auth-census.md`, from section 5.

- `approval_quote` cites the decisions entry's G0-b line.
- `post_counts: days=7 lines=<n> principals=<n> failed_only_users=<n> app_names=<n> pairs=<n> sha256=<64-hex>`
- `run_id`: the MongoDB service's deployment id.
- Open one follow-up issue per unknown principal or appName, identified by
  the evidence key and row number only.

## 8. #3037: delete the legacy Atlas copy (1–1.5 h; after a fresh drill PASS)

Precondition: a restore-drill PASS no older than 7 days, taken before the
deletion. That is the step 7 newest-archive run, or the Monday 2026-10-05
scheduled run, which is valid until 2026-10-12 12:00 ICT. Record its run id
first. The agent never deletes anything here.

```bash
# UNVERIFIED: Atlas CLI and gcloud flags; read --help first. Names and counts only.
atlas auth login
atlas clusters list --projectId "$ATLAS_PROJECT_ID" -o json | jq '.results | length'      # expect 1
( umask 077; atlas accessLogs list --clusterName "$ATLAS_CLUSTER" --projectId "$ATLAS_PROJECT_ID" -o json > "$EVID/atlas-access-logs.json" )
shasum -a 256 "$EVID/atlas-access-logs.json"          # upload to the evidence bucket before the delete
atlas clusters delete "$ATLAS_CLUSTER" --projectId "$ATLAS_PROJECT_ID"   # answer the prompt; keep no snapshots
atlas clusters list --projectId "$ATLAS_PROJECT_ID" -o json | jq '.results | length'      # want 0
atlas backups snapshots list "$ATLAS_CLUSTER" --projectId "$ATLAS_PROJECT_ID" -o json | jq '.results | length'   # want 0 or "not found"
```

Then remove the variable `ATLAS_ROLLBACK_URI` (the name
`scripts/selective-sync-beta-db.sh` reads) from every service. Check names
only; never print a value.

```bash
# Repeat for every service in production and preview. Prints true or false only.
railway variables --service <service> --environment production --json | jq 'has("ATLAS_ROLLBACK_URI")'
railway variable delete ATLAS_ROLLBACK_URI --service <service> --environment production   # redeploys the service
# The parked Cloud Run service (UNVERIFIED flags):
gcloud run services describe <service> --region <region> --format=json \
  | jq '[.spec.template.spec.containers[].env[]?.name] | index("ATLAS_ROLLBACK_URI")'   # want null afterwards
gcloud run services update <service> --region <region> --remove-env-vars ATLAS_ROLLBACK_URI
```

A variable change redeploys the Railway service, so do it in a quiet
window.

Ledger: `entries/<date>-h0-delete-atlas-rollback-copy.md` (TEMPLATE.md,
`environment: production`, `plan_digest: none`, `run_id: dashboard`).

- `pre_counts: atlas_clusters=1 services_with_variable=<n>`
- `post_counts: atlas_clusters=0 services_with_variable=0 drill_run=<run id>`
- In the body: the access-log evidence key and SHA-256.

Afterwards, ask the agent to update `docs/RECOVERY.md` and to retire
`scripts/selective-sync-beta-db.sh`.

## 9. #3015: preview G6 role split (2–3 h)

Needs the ops-run image published and `ops-run-preview` created
(d4p-preview-checklist §10). Follow
[g6-identities.md](./g6-identities.md), founder steps 1–7, on preview. The
database is `test`.

```bash
node scripts/migration/g6-roles.mjs --database test > "$EVID/g6-plan.preview.json"
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run g6-roles-create --environment preview'
railway ssh --environment preview --service "$OPS_SVC" -- \
  'ops-run g6-roles-create --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run g6-roles-create --environment preview'   # want 0 to create, 0 to update
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run g6-roles-drift --environment preview'   # break-glass until viewRole lands; exit 0
```

- **Grants census** (founder step 5): pipe `{usersInfo, rolesInfo}`
  straight into
  `node scripts/migration/mongo-auth-census.mjs --grants --exempt <break-glass user>@admin > "$EVID/g6-grants.preview.json"`,
  then run `--grants-summary`. The mongosh credential source inside the
  container is UNVERIFIED; never use a password in argv.
- **Probe** (founder step 6), once per role. Set the URI through
  `read -rs G6_PROBE_URI` and unset it afterwards:
  `node scripts/migration/g6-negative-probe.mjs --plan "$EVID/g6-plan.preview.json" --role <role>`.
- **`sync_barrier`** (decided): first record the D4-P before-images
  `preimage-storage` baseline (run runbook section 3 step 1), then create it
  in `test`, with pre- and post-images, as break-glass, before
  `images-coverage`. If any regular collection already has images, stop and
  resolve the missing baseline evidence; do not disable images to recreate it.
- **Ledger,** one entry per step with counts and digests:
  - `g6-roles-create` with its `plan_digest`;
  - the grants census (users, roles, violations and the SHA-256);
  - each probe (targets, denied, allowed and errors).

## 10. #3013 (#3014 owns preview): G5 retention on preview (45 min, then 72 h)

Needs `OPS_RUN_G4_SOURCE=github` and `OPS_RUN_G4_GITHUB_RUN_ID` (a
scheduled drill PASS ≤ 7 days old) set on `ops-run-preview`. Each `--apply`
exits 4 otherwise.

```bash
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run oplog-window --environment preview'
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run oplog-retention --environment preview'
railway ssh --environment preview --service "$OPS_SVC" -- \
  'ops-run oplog-retention --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
railway ssh --environment preview --service "$OPS_SVC" -- 'ops-run oplog-window --environment preview --post-apply'   # exit 0
```

- **Capture:** the `plan_digest`, the `counts` line and the printed ledger
  draft.
- **Ledger:** `oplog-retention` (`environment: preview`, the digest, and
  `run_id` = the ops-run service's deployment id).
- **Start-command flag:** stage `--oplogMinRetentionHours 72` for
  mongo-preview's next restart (g5-runbook §2).
- **72 h later:** run `ops-run oplog-window --environment preview` at peak.
  This is the first `g5-oplog-window-weekly` entry; repeat weekly.

## 11. #3024: production G3 (after G2 PASS and K-D4)

Follow [gogocash-prod-post-create.md](./gogocash-prod-post-create.md)
(`node scripts/migration/g3-prod-post-create.mjs checks`, `c6`, `c6b`,
`apply-roles`, `roles-diff`, each with `--out "$EVID/<name>.txt"`). Then
take the `pscale` JSON evidence it lists (UNVERIFIED). Re-point Hyperdrive
to a least-privilege role before `pscale role reset-default`. Fill
[templates/g3-create-prod-database.md](./ledger/templates/g3-create-prod-database.md).
Under the decisions entry, `postgres` owns the schemas.

## 12. Live checks with no founder step today

| Ticket | State | Next live step |
| ------ | ----- | -------------- |
| #3019 | Decision 10 is not decided; it needs the spike | Replay one production day in migration-loader after G1, G2 and G3; record disk and backup growth and apply p99 |
| #3017 S4/S5 | Repo harness ready; live Console restore is founder-only | [d4p-run-runbook §7.5](./d4p-run-runbook.md#75-s4s5-planetscale-pitr-onto-a-throwaway-branch-gate-2): PITR onto a throwaway branch, never `gogocash-preview` primary |
| #3014 preview pg restore drill | Workflow on main; secrets not wired | Founder dispatch of `pg-restore-drill-preview.yml` from `main` only after a preview dump exists; never schedule |
| #3020 | Repo work | The 1 h kill-and-resume runs on local rs0 (synthetic); no live step |
| #3027 | Blocked by plan decisions 3 and 4 (purge choices) and #3029 | Dump location and retention are now decided (7 d preview, 30 d production) |
| #3029 | Blocked by G1, G2 and decision 1 | Dispatch `migration-census.yml` only after those PASS |
| #3032 | Merging it redeploys the production backup cron | Your approval and one manual execution with `BACKUP_SIDECAR=1` (scripts/backup README step 6) |

D4-P run start (when the 7-day preview mirror begins): ledger `d4-seed-archive`
→ `d4-seed-load` → `d4-stream-open`, then finish with
`d4-exit-status.mjs --env preview` and `d4p-exit`
([runbook §4 / §12](./d4p-run-runbook.md#run-start-how-the-7-day-run-is-recorded);
[ledger README](./ledger/README.md#d4-p-run-start-and-exit)).

## Ledger checklist

Copy [TEMPLATE.md](./ledger/TEMPLATE.md). Every field sits on one line.

- `step_id` is lowercase kebab case.
- No email, host, connection string, 24-hex id or user-name suffix.
- `approval_quote` is the exact words, and your merge is the approval.
- Run `node scripts/check-migration-ledger.mjs` before you push. It must
  exit 0.
- PR bodies use `Refs #N` only.
