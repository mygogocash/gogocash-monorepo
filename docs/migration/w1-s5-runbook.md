# W1 S5: preview data plane and admin session rotation

This runbook is for the founder and the agents who prepare the W1 S5 preview steps. It links the D4-P runbooks and the preview runbook, and it does not copy them. It is not redacted, so it names the preview hosts and the Keychain items. The kit that it describes is `scripts/migration/w1-s5-preview.mjs`, with its modules in `scripts/migration/w1-s5/`.

## 1. Status, scope and who runs what

Status: a draft; nothing has been run. The kit's default run prints a plan, reads no Keychain item, opens no connection and starts no child process.

Not in this kit (the S5 non-goals). Each has its own owner:

- The forward and reverse bridge on preview: the D4-P run (`d4p-run-runbook.md` section 6, #3020 and #3016). Founder Gate 2.
- The synthetic W1 seed with admins of every role, scope and channel (W-1): the W1 S5 remainder slice. It needs W-3.
- Shadow admin GETs under `shadow_ro`, at 99.5% or more: the W1 S5 remainder slice (the shadow harness).
- Live-confirmed uniques: the W1 S5 remainder. The D4-P run (section 5.1) decides the deferred uniques.
- The 7-day report-mode fence (`LEGACY_WRITE_FENCE`): the D4-P run (section 10) and W1 S5. Founder Gate 2.
- The risk-20 spike (`SET LOCAL lock_timeout` through Hyperdrive, and btree_gist on PlanetScale): the W1 S5 spike, which needs this kit's Hyperdrive configs.
- Worker settings (`ADMIN_*`, `MAINTENANCE_*`, `CORS_EXTRA_ORIGINS`): reviewed var pull requests (section 7, F-S5-11).
- Worker uploads and deploys: the preview runbook, section 2. Founder.
- WAF and Bot Fight Mode changes: founder Gate 2. The P1 step 6 rules are in [webhook-edge-rules.md](./webhook-edge-rules.md), and this kit writes none of them.
- Unsigned webhook probes and the 5-minute canary: separate P1 step 6 slices.

| Command | Who | Why |
| --- | --- | --- |
| `plan`, `hyperdrive-verify` | anyone | offline |
| `fingerprint`, `roles-diff` | the agent under W-3 (A1.19: D4-P step 8), or the founder | read-only |
| `db --preflight` | the founder, until A1.19 is extended (F-S5-12) | read-only, outside A1.19's list |
| `db --apply` | the founder (Gate 2) | DDL and role changes |
| `rotate --apply` | the founder only (Gate 2); agents never run it | writes to Railway and Cloudflare; interactive |

Before any subcommand runs, the kit refuses `NODE_TLS_REJECT_UNAUTHORIZED=0`, and it refuses `NODE_DEBUG` and `NODE_OPTIONS` when either is set to any non-empty value. Unset them in the shell first. Under `NODE_DEBUG`, Node prints each child's stdin and environment to stderr: the stdin can hold the rotated secret, and the environment can hold a Railway token. `NODE_OPTIONS` loads code into the kit and into every child, wrangler included. The kit drops both variables from every child's environment.

## 2. Preconditions and founder decisions

Preconditions, in order:

1. W-3 is PASS (F-S5-8).
2. The D4-P load is done and its window is closed. Link: [d4p-run-runbook.md section 5](./d4p-run-runbook.md#5-the-load-gate-2). The preflight checks it.
3. The bridge schema is applied. Links: [d4p-run-runbook.md section 6](./d4p-run-runbook.md#6-bridge-init-run-and-lag-0-p5-gate-2) and [d4p-preview-checklist.md section 7](./d4p-preview-checklist.md#7-apply-the-role-manifest). The preflight checks it, read-only.
4. F-S5-7 is signed off.
5. The F-S5 list below is decided, with [approved-program.md](./approved-program.md) amended where a decision needs it.

Founder decisions. Each is flagged here, and the kit never decides one.

- F-S5-1 (Gate 1): who applies the role and ownership files. Recommended: the founder as `postgres` (break-glass), through `--conn-stdin`.
- F-S5-2 (Gate 1): when S5 runs. Recommended: after the D4-P load, as definers only. A full W1-only draft (s5-9) waits on this.
- F-S5-3 (Gate 2): the Worker's first `JWT_ADMIN_SECRET`, and how that run authenticates to Railway. Recommended: by rotation, with the W-3 preview token from the Keychain.
- F-S5-4 (Gate 1): how `customer_rw` and `admin_rw` get their Hyperdrive passwords. Recommended: a script-set SCRAM verifier, with the plaintext in the Keychain. Slice s5-8 waits on this.
- F-S5-5 (Gate 2): the Hyperdrive configs (section 6). The binding PR waits on this.
- F-S5-6 (Gate 2): Worker uploads and deploys, as the preview runbook section 2 describes. The `ADMIN_*` vars stay empty through S5.
- F-S5-7 (Gate 1): the W1 risk-4 security-model review, which must be signed off before any S5 apply. It is separate from the review of the kit's code.
- F-S5-8 (Gate 2): W-3 PASS. The Keychain items exist under the names in section 3, and `railway logout` is done.
- F-S5-9 (Gate 1): the Worker secret mechanism. Recommended: a tagged `versions secret bulk`, then the founder's deploy, not an immediate `secret put`.
- F-S5-10 (Gate 1): the agent role fails roles:diff on preview. Recommended: a preview-only providers file, given to `--providers`, built from the first snapshot.
- F-S5-11 (Gate 1, admin-api owner): the session settings mechanism. Recommended: keep `ADMIN_*` as Worker vars (section 7).
- F-S5-12 (Gate 1): the A1.19 scope for the kit. Until A1.19 is extended, `db --preflight` and `db --apply` are founder-only.

## 3. The credential path

Keychain items, quoted verbatim. `KEYCHAIN_DB` is the service `GoGoCash preview PlanetScale (agent)` with account `agent_preview`. `KEYCHAIN_RAILWAY` is the service `GoGoCash Railway preview token (agent)` with account `railway-preview`, and section 8 uses it.

Value shape: `postgresql://<role>.<branch-suffix>:<percent-encoded password>@<host>:5432/postgres?sslmode=verify-full`. The logical target is `gogocash-preview/main`; its physical PostgreSQL database is `postgres`. The approved direct host is `aws-ap-southeast-1-2.pg.psdb.cloud`, with branch suffix `k660wozwfvzq`. An omitted port reads as 5432. `sslrootcert=system` is accepted and ignored. A key=value conninfo string is refused.

The host/database fingerprint is `9449821c14a17f7a`, but that fingerprint alone cannot distinguish branches sharing this endpoint. Before either database command connects, the kit independently requires the approved host, port, physical database and a role qualified with the exact branch suffix. A caller-supplied `--expect-target` cannot override those pins. This proves the configured destination only; actual TLS, server identity and privileges still need their separate checks.

Break-glass, for when the Keychain is not available to the kit:

```
security find-generic-password -s "<the founder's item>" -a <account> -w | node scripts/migration/w1-s5-preview.mjs fingerprint --conn-stdin
```

A terminal is refused for `--conn-stdin`, because it would echo the value.

Run `fingerprint` once, and record the fingerprint and the item names in the W-3 entry. Copy `--expect-target` from that entry from then on. Never put the URL in argv, in an environment variable, in `PGPASSWORD`, or in a log.

## 4. The SQL apply order

One row per step, in the order the kit applies them. The wrap steps run inside one explicit transaction. The self steps end at their own `COMMIT`.

| Step | File | Transaction | psql equivalent |
| --- | --- | --- | --- |
| `draft:admin-session` | `packages/db/ddl/draft/admin-session.sql` | wrap | `psql -X --single-transaction -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/ddl/draft/admin-session.sql` |
| `draft:w1-reads` | `packages/db/ddl/draft/w1-reads.sql` | wrap | `psql -X --single-transaction -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/ddl/draft/w1-reads.sql` |
| `draft:w1-public-reads` | `packages/db/ddl/draft/w1-public-reads.sql` | wrap | `psql -X --single-transaction -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/ddl/draft/w1-public-reads.sql` |
| `roles` | `packages/db/roles/roles.sql` | self | `psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/roles.sql` |
| `hand-off` | `packages/db/roles/admin-definer-owner.sql` | self | `psql -X -v ON_ERROR_STOP=1 -d "$PGDATABASE" -f packages/db/roles/admin-definer-owner.sql` |

Two read-only prechecks run before any DDL. `load-window-closed` checks that the D4-P load window is closed (section 2, step 2). `bridge-schema` checks that every bridge schema object exists. It never sends that DDL: the bridge applies it as its owner first.

The commands, in order:

```
node scripts/migration/w1-s5-preview.mjs db --preflight --expect-target <fp>
node scripts/migration/w1-s5-preview.mjs plan --expect-target <fp>
node scripts/migration/w1-s5-preview.mjs db --apply --expect-target <fp> --confirm-plan-digest <digest>
```

The digest comes from the `plan` line. Run `db --apply` again after the bridge or the reverse mirror creates `sync.forward_pause` or `sync.ownership`. The drafts skip, `roles.sql` attaches the `SELECT ("ns")` grant, the hand-off runs again, and the post-check proves the grant. After any other `roles.sql` apply, including D4-P step 8 under A1.19, the hand-off must follow, and `db --apply` does both.

The psql alternative: `PGDATABASE` holds the bare database name `postgres`. The host, the branch-qualified user, `PGSSLMODE=verify-full` and `PGSSLROOTCERT=system` come from the `PG*` variables. The logical PlanetScale name `gogocash-preview` is not the physical database name. The password is typed at the prompt. No `PG*` variable ever holds a URL.

## 5. roles:diff

`roles-diff` is a separate command, and `db --apply` never runs it.

```
node scripts/migration/w1-s5-preview.mjs roles-diff --expect-target <fp> --out <directory outside the checkout>
```

It prints the result, the counts, and the role names that are missing or extra. The evidence files (`role-snapshot.json` and `role-diff.json`) are written once, with mode 0600, into a directory with mode 0700 that sits outside every checkout. An existing file is never overwritten.

Read a FAIL by when the command ran:

- Before `db --apply`, `admin_fn_owner` and `public_fn_owner` are missing, because `roles.sql` has not run yet. The committed 2026-10-07 fixture (`packages/db/test/role-diff-fixtures/preview-2026-10-07.json`) predates both roles, so it shows exactly that.
- After `db --apply`, the post-check has proven that both owner roles exist. A FAIL that still names them as missing is a real failure. Investigate it before you record the ledger line.
- Until F-S5-10 is decided and `packages/db/roles/provider-roles.preview.json` is added, the expected FAIL lists `agent_preview` under `extra_roles`, because the role is not in `packages/db/roles/provider-roles.json`. Any membership it holds is listed under `extra_memberships` in `role-diff.json`. After that, pass `--providers` with the preview file.

## 6. Hyperdrive, one config per Worker, caching disabled

| Config (= Worker) | Binding | Role | Port | Caching | mTLS sslmode | Why |
| --- | --- | --- | --- | --- | --- | --- |
| `gogocash-customer-api-preview` | `HYPERDRIVE` | `customer_rw` | 5432 | disabled | verify-full | auth read before sign-in; admin saves read back at once |
| `gogocash-admin-api-preview` | `HYPERDRIVE` | `admin_rw` | 5432 | disabled | verify-full | session snapshot and every admin read are read-after-write |

SQL role names and connection usernames are distinct. The two origins must use `customer_rw.k660wozwfvzq` and `admin_rw.k660wozwfvzq`, respectively, on the approved direct host and physical `postgres` database. The offline verifier pins all of those fields in trusted source; it refuses unqualified users, other branches and caller-selected alternative origins. Confirm the actual provider metadata field shapes before treating a config as verified.

Provider reference: [PlanetScale roles and branch-qualified connection usernames](https://planetscale.com/docs/postgres/connecting/roles#creating-roles-via-create-role).

First, list the existing configs. The listing is read-only:

```
wrangler hyperdrive list
```

Never bind a config whose user is `postgres`. The Cloudflare-billed create route made one for production, and one for preview may exist, which is unverified. Decide whether to delete it or re-point it, then reset `postgres`'s password, as the production follow-up does (G3 in the checklist).

The founder's dashboard steps. Their labels are unverified until the dashboard is read: caching disabled; the origin on the direct port 5432; verify-full (upload a CA if one is asked for, which is unverified); the user `customer_rw` or `admin_rw`.

Never run `wrangler hyperdrive create` or `update`. Both take the password on argv.

Verify each config offline, once it exists:

```
wrangler hyperdrive get <config id> | node scripts/migration/w1-s5-preview.mjs hyperdrive-verify --worker <worker> --expect-target <fp>
```

It must PASS before the binding PR (post-3) is opened. A PASS prints the binding fragment for that Worker.

## 7. Worker settings are reviewed vars

`ADMIN_*`, `MAINTENANCE_*` and `CORS_EXTRA_ORIGINS` are vars in `apps/admin-api/wrangler.preview.jsonc`. The source of truth is `apps/admin-api/env-parity.json` and the admin-api README's Configuration table. They change only by a reviewed pull request, then a tagged upload and a deploy.

Keep the `ADMIN_*_SESSION_*` vars empty through S5. An empty value keeps the Worker's native and MCP sessions off, which fails closed. The parity pull request for Nest preview's values comes before S6. F-S5-11 links here.

## 8. Rotating the admin session secret (gap 9)

When: after a leak, a staff exit, a suspected compromise, and at the Worker's first provisioning (F-S5-3). Do not use it to re-enable one channel. That is the generation procedure at the end of this section.

Auth, in one of two ways:

- `--railway-auth keychain`, recommended after W-3. It gives the W-3 preview token to the railway child only.
- `--railway-auth login`, after a fresh `railway login`. Run `railway logout` afterwards (W-3 precondition 2).

An inherited Railway token is refused. Agents never run `rotate`. A dry run is safe for anyone:

```
node scripts/migration/w1-s5-preview.mjs rotate --dry-run
node scripts/migration/w1-s5-preview.mjs rotate --apply --railway-auth keychain
```

What it does, in order. `ROTATED` and `GENERATION_VARS` are both read from `apps/admin-api/env-parity.json`, and `ROTATED` must equal the one secret the registry lists. The kit reads the chosen base version by its immutable id, then uploads the secret version with that base's commit tag. Before offering a deploy, it reads the new version by its immutable id and compares the script etag, runtime settings and bindings, excluding only the `JWT_ADMIN_SECRET` descriptor. Both versions must satisfy the one-secret contract: any other `secret_text`, `secret_key` or `secrets_store_secret` binding is refused, because the API does not expose its value for comparison. A missing or changed proof stops the run: the new version remains uploaded but undeployed, and Nest is unchanged. Do not deploy that version; investigate competing uploads before re-running rotation. The live API response shape and etag stability across secret-only updates remain UNVERIFIED; the kit refuses missing or different proof rather than accepting a tag alone.

The founder deploys the verified version (see the [preview runbook section 2](../cloudflare-migration/preview-runbook.md#2-how-preview-versions-are-uploaded)), then identity is checked ([preview runbook identity](../cloudflare-migration/preview-runbook.md#identity-known-good-versions-and-rollback-p1-delivery)). Only then is Nest staged and redeployed. So the deploy of the Worker comes before Nest goes live, and every intermediate state fails closed. `railway redeploy --json` returns the exact deployment id to poll. A redeploy that exits 0 is only accepted; an unrelated successful deployment never proves rotation. If the accepted redeploy returns no valid new id, the kit exits 1 with its identity unverified: inspect the preview service before claiming revocation. Otherwise that exact new Nest deployment is polled until it reaches SUCCESS (or SLEEPING), and `rotated` prints only then. A new deployment that ends FAILED, CRASHED or REMOVED, or one that does not converge within ten minutes, exits 1 with `secret revocation remains unverified; the old secret may still work`. Unreadable status or a newer unrelated deployment leaves the rotation's outcome unknown.

Smoke, after the rotation. Before smoke (a), wait until Nest's new deployment is SUCCESS. `rotate` waits for it and prints `rotated` only then, so `rotated` is the signal to start. If Nest has not gone live or its exact deployment cannot be verified, the kit exits 1 with `secret revocation remains unverified`: the old secret may still work. Do not smoke; inspect the preview service and verify the exact redeploy first.

- (a) A browser that was signed in before the rotation lands on sign-in. Nest answers 401 "Your admin session has expired. Please sign in again."
- (b) A fresh sign-in works.
- (c) Native and MCP sessions, if they are enabled on Nest, are refused and must sign in again.
- (d) The Worker's identity: the new version serves 100% under the base tag.
- (e) This check is from S6 only: repeat (a) on an operation that admin-api owns. Before S6 the Worker cannot be called, so the Worker half of gap 9's check waits for S6.

Hazards:

- The values file. After a rotation, remove `JWT_ADMIN_SECRET` from the preview values file that goes to `scripts/railway-apply-secrets.sh`, and leave it empty. Otherwise the next preview run restores the old secret on Nest.
- A Worker rollback across the rotation restores the old secret. Wrangler asks to confirm when secrets changed. The knownGood for `gogocash-admin-api-preview` keeps no version older than the last rotation.
- Whether a Railway rollback restores the old variables is unverified. Never roll Nest back across a rotation, and run `rotate` again after any rollback.

Generation bumps and kill switches are planned, one channel at a time, and never in an emergency. Pick a new value that matches `^[A-Za-z0-9._:-]{1,64}$`, in the form `g<YYYYMMDD>-<12 hex>`. It is not a secret. If the Worker serves the channel, a reviewed pull request sets both of its vars, then a tagged upload and deploy (the Worker first). Then set Nest's generation var and the `*_ENABLED` flag on `gogocash-api-preview`, and redeploy. Smoke: a token of the old generation is refused by Nest, and from S6 by the Worker. Turning a channel off must land on both sides. In an emergency, run `rotate`, which revokes every token on both sides.

## 9. Ledger steps

- `w1-s5-preview-sql`: `plan_digest` is the digest the script printed.
- `w1-s5-roles-diff`: the result, and the counts.
- `w1-s5-hyperdrive`: each config id, its verify result, and the Worker it binds.
- `w1-admin-session-rotation`: the rotation's base version, the new version, and the identity check.
- The preview runbook's telemetry entry for each Worker deploy. That runbook owns it.
