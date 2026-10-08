---
step_id: founder-delegated-decisions
environment: production
plan_digest: none
operator: grok-bot (founder delegation)
approver: founder (KunanonJ)
approval_quote: "decide for me and do it for me"
approved_at: PENDING-FOUNDER
pre_counts: none
post_counts: none
run_id: dashboard
result: PENDING-FOUNDER
---

**Status: decided by Grok Bot on founder delegation 2026-10-08, pending
founder merge.** On 2026-10-08 the founder delegated the open pure-choice
decisions of epic #3009 ("decide for me and do it for me"). Each line below
takes the safest option the committed docs allow: zero loss, least
privilege, reversible. Merging this pull request is the approval (D5
waived), and `approved_at` is the merge time. Until then every line is a
proposal. Nothing here was run against a live system. Every live step is
the founder's, in
[founder-runbook-2026-10-08.md](../../founder-runbook-2026-10-08.md).

Scope: production and preview, unless a line says "preview only". Nothing
here relaxes G1, G2, W-1 or the plan §15 rules.

## D-0 (plan §16; #3036, #3038, #3045, #3046)

- **D-0:** keep the weekly Depot restore drill on its current basis, and
  add only value-free outputs before G1. This is the plan's recommended
  option. "Value-free" means the plan §14.1 output contract: namespace,
  path, BSON types, counts, timestamps and per-run HMAC ids. Document
  values never appear.
- **#3038:** the dispatch-only G0-a fingerprint (`g0a_fingerprint=true`)
  and the drill's `<key>.meta.json` evidence (`server_version`, oplog
  `first_ts` and `last_ts`) are D-0 outputs. The founder dispatches them
  per g0a-fingerprint.md. `BACKUP_RETENTION_DAYS` stays unset until the
  G0-a verdict is in the ledger.
- **#3046:** `archive-meta/v1` keeps printing namespace names next to its
  counts, sizes and timestamps. No code change.
  - Plan §14.1 allows namespaces, and collection names are code-defined
    identifiers, not values.
  - The CLI runs only where archives are already processed, and the drill
    cuts its line down to `server_version` plus the oplog timestamps before
    anything is uploaded.
  - Read the Done-when "counts and timestamps only, never values" as "never
    a document value, field name, index or collection option".
  - This is reversible: if the founder later wants narrower output, a
    `--counts-only` mode is a follow-up.
- **#3045 S9:** the production `server_version` comes from the drill
  summary or its `archive-meta-<run id>` artifact. It is never read over a
  production connection.

## D1 founder questions (#3155, #3026)

1. **Immutable props (325): reject.** A changed value raises an error for
   every role that is not exempt. The mirror and load roles (`bridge_rw`,
   `etl_loader`) stay exempt, so Postgres is never stricter than Mongo
   while Mongo owns a table (I6). Silently keeping the old value would hide
   a stray writer. The trigger function can be replaced, so this is
   reversible. Before every flip, the conformance and shadow runs must show
   zero rejects.
2. **pdpa-consent:** allow an UPDATE that changes only `updatedAt`, as
   Mongoose timestamps do. Every other column stays append-only.
3. **Erasure role:** keep `erasure_orchestrator`. Once the #3151 manifest
   names the app roles, they lose UPDATE and DELETE on the tables erasure
   governs. That REVOKE ships with D1 final.
4. **pdpa erasure gate:** the role plus `OLD.method = 'ACCOUNT_LINK'` is
   accepted. The orchestrator's ledger carries the user scope.
5. **`uniq_live_mycashback_claim_contact`:** treat it as not live and keep
   it deferred as `[unique-not-live]`, because a `$ne` partial filter is
   not a supported MongoDB partial-index operator. Open on live data:
   confirm it from the #3033 preview baseline and the D0 index scan. If it
   exists live, emit it at D1 final.
6. Keep the 13 inert presence triggers on raw-only tables.
7. Accept that the 610 deferral entries inside json/jsonb columns apply
   when those paths get typed columns.

## pg_trgm (preview only; #3026, #3014)

Yes. Before the D4-P load, the founder runs
`CREATE EXTENSION IF NOT EXISTS pg_trgm` as the preview `postgres` role
(d4p-run-runbook §5 step 1; it is one of the G3 C6 trusted extensions). It
holds no data, and `DROP EXTENSION` reverses it.

## K-D4: agent and MCP connector scope (plan §16 decision 2, Amendment A1)

- **No PlanetScale MCP.** PlanetScale authorizes per organization, and
  limiting the connector to `gogocash-preview` is UNVERIFIED. The A1 rule
  ("only if it can be limited to the preview database; otherwise none")
  therefore gives none.
- **Disconnect from every agent session any connector that reaches
  production data or its credentials:** Railway (service variables),
  MongoDB, and the Cloudflare connectors that read or edit Hyperdrive
  configs or R2. A connector comes back only with a token that provably
  cannot reach production. The proof is the founder's: its tool list, or a
  refused call.
- **Agent local-exec stays off** on any machine while a database
  credential or a `pscale` session is open in it.
- **Evidence.** The founder records which connector names remain in a fresh
  agent session (names only). Grok Bot observed on 2026-10-08 that its own
  session still listed PlanetScale, Railway, MongoDB and Cloudflare-bindings
  connectors, so K-D4 is not done yet.
- **Created before K-D4.** `gogocash-preview` (2026-10-07) and
  `gogocash-prod` (2026-10-06) were both created before K-D4. This ordering
  breach is accepted with no data impact, because neither database holds
  production-derived data (preview is synthetic under W-1). Recreating
  them is not required. These conditions must all hold before any load and
  before G3 PASS:
  1. K-D4 is done and recorded.
  2. The founder rotates the preview default `postgres` credential, because
     an agent session used it on 2026-10-07 to apply the SQL files.
  3. The preview `roles:diff` snapshot (checklist step 8) shows no role
     beyond the manifest and the provider allowlist.
  4. The branch and service-token lists of both databases show nothing the
     founder did not create.
  5. Production: re-point Hyperdrive to a least-privilege role first, then
     rotate the default role, as in the G3 runbook.

## #3042 deferred decisions 2, 4 and 5 (apps/ops-run README)

- **2. Replay protection.** A `plan_digest` approves exactly one apply.
  - Before an apply, the founder checks that the ledger holds no entry with
    that digest and environment.
  - A repeated digest (live state returned to an earlier shape within one
    drill week) needs a fresh approval quote that cites the earlier entry.
  - No nonce and no runtime state now. Repo follow-up: the ledger checker
    refuses a repeated `plan_digest` and environment unless the later entry
    names the earlier one.
- **4. Pre-apply dumps.** ops-run takes the dump itself, as built.
  - **Location:** a restricted Railway volume mounted at
    `OPS_RUN_PRE_APPLY_DUMP_PREFIX` on the private ops-run service
    (uid 10001, mode 0700). Never a laptop or git, and no R2 sink.
  - **Retention** (`OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS`): 7 days on
    preview and 30 on production. That is the plan §11.1 30-day lock, not
    the 60-day maximum.
  - **Owner:** the founder runs the apply and deletes each dump on its
    `delete_by` date, recording the deletion in a follow-up ledger PR.
  - **GoGoTrack `stamp` part:** `_id` only (data minimization).
  - The purge and exclude choices of plan decisions 3 and 4 are not
    decided here.
- **5. Oplog retention: exactly 72 h** of minimum retention
  (`minRetentionHours: 72` and `--oplogMinRetentionHours 72`), and
  pre-image expiry of exactly 259200 s. This is what `oplog-retention` sets
  and `oplog-window` checks. The observed oplog window is judged as at
  least 72 h. Lowering a higher value is intended, because it keeps the
  §11.1 retention budget. No code change. The weekly G5 record (#3013) uses
  `step_id: g5-oplog-window-weekly`, the ops-run service's Railway
  deployment id as `run_id`, and one founder-merged entry per week.

## G6 and ops-run supporting decisions (#3015, #3030; ops-run README 3, 10, 11)

- `gogocash_api_rw` and `gogocash_worker_rw` stay identical (the interim
  map) until D0 and G0-b split them.
- **The time-boxed `gogocash_ops_ddl` role is approved.**
  - It is granted to a per-person operator user for one change window,
    then revoked before any grants census. Both the grant and the revoke
    are ledgered.
  - It is never granted to a standing service credential.
  - It also gets `viewRole` on admin (ops-run decision 11), plus `dbStats`
    and `collStats` for `preimage-storage`. That is a repo follow-up with
    tests. Until it merges, those two checks run as the break-glass
    administrator.
- **Production writing scripts** run only through ops-run steps, or as a
  per-person operator user in a ledgered window with their
  `gogocash-script-*` appName. They never use a standing service
  credential.
- **`sync_barrier`** lives in the application database (`test` on
  preview). The founder creates it as the break-glass administrator, with
  pre- and post-images, during the G6 role setup and before
  `images-coverage` (ops-run decision 10).
- **G0-b laptop-pipe exception (#3030), accepted** for the 7-day auth
  census only. Raw log lines exist only in the pipe, under `umask 077`. The
  pairs file goes to the private evidence bucket, and local copies are
  deleted. The `g0b-auth-census` entry cites this decision as its approval.
- **G3 schema owner (#3151):** the default `postgres` role owns the schemas
  on production too, until D1 final, as K-D8 set for preview. No new
  `migrator` role now. `backup_ro` stays one group, as merged.
- **Index baseline (#3033):** the definitions are not committed. They stay
  in the private evidence bucket, and the ledger records the count and the
  SHA-256 only.

## Plan §16 decisions 8, 10, 11 and 14

- **8. Route framing:** at the D3 exit, evaluate B′ with §13a. The default
  stays Route A (recommended). This decides the framing only; the route
  itself is chosen at the D3 exit from measured data.
- **10. Raw landing zone: not decided.** It needs the #3019 spike data:
  disk and backup growth, and apply p99, on one replayed production day.
  The rule to apply then: adopt the zone if apply p99 is under 1 s and the
  growth fits the G7 and §11.1 budgets.
- **11. Compare credential: provisional.** A PlanetScale service token
  scoped to one database and held only by the compare service. It is valid
  only once S4/S5 or the G3 checklist proves database scoping. If a token
  cannot be scoped, the founder runs the nightly restore step instead.
- **14. Postback hold storage:** encrypted byte-exact replay through the
  unchanged handler (recommended).

## Noted, not changed

- The `d4p-create-preview-database` entry records the preview cluster
  architecture as x86-64 (aarch64 is not offered in that region). The
  delegation note said aarch64. The ledger record stands.
