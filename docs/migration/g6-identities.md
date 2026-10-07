# G6 runbook: fenceable MongoDB identities

Gate G6 ([zero-loss plan §2.1](./zero-loss-plan.md#21-gates)) replaces the
shared principal with one MongoDB identity per consumer, each holding a
least-privilege role, so that a freeze, a Route-B rehearsal or a fence can stop
one consumer's writes and prove it. The gate's evidence is three things: 7 days
of [G0-b-style census](./g0b-auth-census.md) showing only these identities, a
names-only `usersInfo`/`rolesInfo` census with no `root`, `readWrite` or
`readWriteAnyDatabase` on any consumer, and a negative write probe per
principal that gets code 13 (Unauthorized). Issue #3015.

The agent builds and tests the tools on synthetic data only. **It never runs any
of them against preview or production**, and it never creates, rotates or reads
a database user or credential. Every step against a real server below is the
founder's.

## The three tools

All three are dependency-free apart from the `mongodb` driver the probe uses,
print names and counts only, and never echo an argument, a connection string or
a server error message.

| Tool                                               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/migration/g6-roles.mjs`                   | Generates the role plan (`g6-roles/v1`) from a writer map plus the committed ops-run manifests (`apps/ops-run/manifests`), or a mongosh script that applies it: `createRole` for a role the server lacks, `updateRole` (which replaces the privileges) for one it holds, so a second run changes nothing. Role definitions only: no login identity, no credential, nothing deleted. Prints the role count, collection count, ops-run grant count and the plan digest on stderr; the digest changes whenever a manifest at the checked-out commit changes. `--format lock` prints the [G6 step 5 plan lock](#g6-step-5-the-plan-lock) instead. |
| `scripts/migration/mongo-auth-census.mjs --grants` | Reduces the raw `usersInfo` and `rolesInfo` replies to a `mongo-grants-census/v1` document: user and auth database, role bindings, effective roles and each custom role's resources and actions. User ids, mechanisms and credentials are dropped on read; a reply that carries credentials is refused (exit 4). `--grants-summary` prints the counts, the verdict and the SHA-256 of a grants file.                                                                                                                                                                                                                                          |
| `scripts/migration/g6-negative-probe.mjs`          | Attempts, as one principal, every write its role must not make, and passes only when each is refused with code 13. Exit 0 PASS, 1 FAIL or INCONCLUSIVE (or a connection failure), 2 usage, 3 no `G6_PROBE_URI`, 4 refused, or an invalid plan or one whose digest does not match its content.                                                                                                                                                                                                                                                                                                                                                 |

```sh
# The plan for review, and the script that applies it.
node scripts/migration/g6-roles.mjs --database <db> > g6-plan.json
node scripts/migration/g6-roles.mjs --database <db> --format mongosh > g6-roles.js

# The committed G6 step 5 lock (collection names, ops-run grants, plan digest).
node scripts/migration/g6-roles.mjs --database gogocash --format lock > docs/migration/g6-plan.lock.json

# The grants census: pipe one JSON document {"usersInfo": <reply>, "rolesInfo": <reply>}
# straight from the export into stdin (step 5 below); the raw replies are never saved.
<mongosh usersInfo and rolesInfo export> \
  | node scripts/migration/mongo-auth-census.mjs --grants --exempt <break-glass user>@admin > g6-grants.json
node scripts/migration/mongo-auth-census.mjs --grants-summary g6-grants.json

# The negative probe for one principal; the URI comes from the environment only.
node scripts/migration/g6-negative-probe.mjs --plan g6-plan.json --role <role>
```

`--writer-map <file>` swaps the default interim map for a `g6-writer-map/v1`
file. `--database` must be the real application database name: the mongosh
script refuses a server whose `listDatabases` does not list it, and changes
nothing.

### What the probe attempts

From the plan and one role, `probeTargets` takes every collection any role in
the plan names on the plan database, plus `g6_negative_probe`, and attempts:

- `update` on each collection where the role lacks `update`;
- `delete` on each collection where the role lacks `remove`;
- `insert` on `g6_negative_probe` only.

A database-wide privilege counts as holding the action on every collection.
Every attempt is a no-op even if the server allowed it: update and delete match
a freshly generated ObjectId with no upsert, and the only insert is a
`{ g6_probe: true }` marker in `g6_negative_probe`, which no application reads.
The probe never inserts into application data. It refuses (exit 4) a
connection with no authenticated user, more than one, or one that does not hold
the probed role, so a PASS always tests the role it names. It also recomputes
the plan digest and refuses (exit 4) a plan whose digest does not match its
content, so a stale or hand-edited plan cannot drop probe targets. It prints
`principal=<user>@<db>` (a name shaped like an email, a host or an address
prints as `(redacted)`, the grants census rule), one counts line
`role=<r> plan=<digest> targets=<n> denied=<n> allowed=<n> errors=<n> verdict=<V>`,
and a `collection op outcome code` row for each attempt that was not denied. If
a FAIL run left a marker, drop `g6_negative_probe` as the break-glass
administrator afterwards.

## Roles and plan §2.1 G6

The generator emits the roles of G6 step 1. Every role is defined in `admin`,
inherits no role, and holds privileges on single collections of one database,
with three fixed exceptions: `listCollections` on the database for the
application roles, the change stream of `bridge_cdc` on the database, and
`find` on `local.oplog.rs` for `bridge_cdc`. No role reaches the cluster or
`anyResource`. The cluster and DDL actions some ops-run steps need belong to a
separate role that sits outside this plan and is generated disabled
([below](#the-time-boxed-ops-ddl-role-proposed-disabled)).

| Role                 | Consumer in the writer map | Privileges                                                                                                                                                                                                                                                                          |
| -------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gogocash_api_rw`    | `api`                      | `WRITER_ACTIONS` on each collection it writes, `find` and `listIndexes` on each it only reads                                                                                                                                                                                       |
| `gogocash_worker_rw` | `worker`                   | The same for the worker                                                                                                                                                                                                                                                             |
| `gogocash_ops_rw`    | `ops`                      | `find` and `update` on each collection an ops-run DML step writes, from `apps/ops-run/manifests` (today `users` and `gogosense_detection_events`); `find`, `insert`, `remove`, `update` on any writer-map `ops` entry; `listCollections` on the database; used only through ops-run |
| `bridge_cdc`         | (fixed)                    | `find` and `changeStream` on the database, `find` on `local.oplog.rs`                                                                                                                                                                                                               |
| `bridge_reverse`     | `bridge_reverse`           | DML on flipped collections only; empty until a wave flips                                                                                                                                                                                                                           |
| `ops_barrier`        | (fixed)                    | `insert` on `sync_barrier` only                                                                                                                                                                                                                                                     |
| `ext_mcb_writer`     | `ext_mcb`                  | Emitted only if G0 finds an external writer                                                                                                                                                                                                                                         |

The backup user keeps its built-in `backup` role; the grants census allows
`backup`, `clusterMonitor` and `read` and flags every built-in that writes,
restores or administers users.

### The interim, code-derived map

Until the D0 writer map (#3029) attributes each collection's writes to a
consumer, the default map gives every committed code contract in
`packages/db/contracts/code` the writers `api` and `worker`: both services boot
the same `AppModule`, so both reach every collection. `gogocash_api_rw` and
`gogocash_worker_rw` are therefore identical for now. They split once D0
attributes the writes and G0-b shows which principal connects from which
appName; regenerate the plan then, and whenever a deploy adds a collection
(G6 step 5, which the [plan lock](#g6-step-5-the-plan-lock) turns into a CI
failure).

### Why the application roles hold DDL actions

`WRITER_ACTIONS` is `createCollection`, `createIndex`, `dropIndex`, `find`,
`insert`, `listIndexes`, `remove` and `update`, not plain DML, because the
application creates and changes its own collections and indexes at runtime:
Mongoose's default `autoCreate` and `autoIndex` create each model's collection
and indexes when the service boots (a few schemas turn `autoIndex` off), the boot index
migrations call `dropIndex` (for example in `offer.service.ts` and
`involve.service.ts`), and the daily check-in calls `createCollection` before
its first write.

`rate_limit_hits` shows why the map must be complete. The shared rate-limit
store (`apps/api/src/auth/mongo-rate-limit.store.ts`) lets every MongoDB error
propagate on purpose, so that an unbounded in-memory fallback never replaces
it. A role without `insert` or `update` on `rate_limit_hits` therefore fails
closed: every rate-limited route returns a 500, the failure mode #2083 saw on
consent, register, refresh and tracking-link. A refused TTL `createIndex` is
only logged as a warning, which leaves the collection without expiry, so the
role needs that action too.

### The ops-run grants and the coverage pin

ops-run (#3042) is the only way ops writes reach the database. Its DML steps,
`purge-identity-documents` and `backfill-gototrack-detection-retention`, each
read their collection from a reviewed manifest in `apps/ops-run/manifests` and
send `count`, `aggregate` and a multi `update` on it; the pre-apply dump sends
`aggregate` and a paged `find` on the same collection. MongoDB authorizes those
reads with `find` and the update with `update`, so `opsRunGrants`
(`scripts/migration/lib/g6-ops-grants.mjs`) gives `gogocash_ops_rw` exactly
`find` and `update` on each manifest collection, and `g6-roles.mjs` always adds
these grants to the plan, with or without `--writer-map`. Never `insert` or
`remove`: the ops-run command guard refuses `delete` and `findAndModify` in
every phase, and `insert` everywhere but `sync_barrier`.

The `sync-barrier` step (#3016) is the exception that needs no ops grant: it
runs as a user holding the fixed `ops_barrier` role, and sends `hello`, a
`listCollections` for `sync_barrier` with `authorizedCollections: true`, and
one `insert` of a `{_id, at}` barrier document, which the guard allows into
`sync_barrier` only ([apps/ops-run/README.md](../../apps/ops-run/README.md#the-sync-barrier)).
Its rs0 suite runs it as that role on an auth-enabled mongod with no code 13
(locally with `G6_MONGOD_BIN`; skipped in CI, where no workflow sets it).

The coverage pin (`scripts/migration/test/g6-ops-grants.test.mjs`) imports the
live ops-run step registry and reads the command guard's own `WRITE_COMMANDS`
map from `apps/ops-run/src/commands.ts` (`opsRunGuardWrites`), not a list of
command names. It fails when a step is missing from `OPS_RUN_STEP_CLASSES`
(`dml`, `ddl`, `barrier` or `check`), when a DML step writes a collection the
grants miss, when a grant names a collection no DML step writes, or when the
guard allows any write besides the five the ops roles model (`update`,
`collMod` and the `ops_barrier` insert on the target, `replSetResizeOplog` and
`setClusterParameter` on `admin`), whatever its name: an admin-level
`bulkWrite` or the `findandmodify` alias fails it too, and so does the insert
while no `barrier` step is live.
A new ops-run step that writes a collection therefore fails a test until the
grants cover it, instead of failing in production with code 13.

### G6 step 5: the plan lock

Plan G6 step 5 says to regenerate the roles whenever a deploy adds a
collection. [`g6-plan.lock.json`](./g6-plan.lock.json) makes that a failing
test instead of a runbook line. It is value-free: the schema
`g6-plan-lock/v1`, the database the digest is for, the `g6-roles/v1` plan
digest, the collection names of the interim map (one per code contract in
`packages/db/contracts/code`) and the `gogocash_ops_rw` grants from
`apps/ops-run/manifests`. `g6-roles.mjs --format lock` writes it, and refuses
`--writer-map`, because CI must be able to regenerate the lock from the
repository alone.

`scripts/migration/test/g6-plan-lock.test.mjs` regenerates the lock at HEAD
and compares it with the committed file. A code contract or an ops-run manifest
that adds or removes a collection, a manifest that changes a grant, or a
change to the role rules in `lib/g6-roles.mjs` fails it with
`G6 step 5: regenerate and re-apply the roles`, followed by the collections or
grants that moved, the old and new plan digest, and the regenerate command. CI
runs it in `npm run test:migration-scripts` (the delivery job) on any change to
`packages/db`, `scripts`, `apps/ops-run/manifests` or the lock itself, and so
does pre-push.

The fix in the PR that adds the collection is to regenerate the lock and
commit it. That makes the change visible in review; it does not change a
server. The roles on preview and production change only when the founder
re-applies them (founder step 7 below). The lock is generated for
`--database gogocash`, a fixed label that may differ from the real database
name (see UNVERIFIED). Its digest therefore equals the digest of an applied
plan only when that plan was generated for the same name; otherwise compare
the collection list, or regenerate the plan for the real name at the same
commit.

The ops-run steps `g6-roles-create` and `g6-roles-revoke` apply or drop that
same locked plan behind a digest gate (dry-run by default; #3042). The ops-run
check `g6-roles-drift` checks a server against the plan. It sends one
`rolesInfo` with `showPrivileges` on `admin`, which the ops-run guard pins
byte for byte, and compares the live custom roles with the plan the ops-run
image generates for its target database from the lock and the ops-run
manifests it ships. It reports missing and extra privileges per role as counts,
names only plan roles and plan collections, and exits 0 on PASS and 6 on FAIL
([apps/ops-run/README.md](../../apps/ops-run/README.md#the-g6-roles-drift-check)).
Its read needs `viewRole` on `admin`, which no role in this plan holds; which
role should hold it is an open G6 plan decision (ops-run README decision 11).

## The time-boxed ops DDL role (proposed, disabled)

The other ops-run steps are not collection DML. `images-on` and `images-off`
send `collMod` to every collection of the target database, `oplog-retention`
sends `replSetResizeOplog` and `setClusterParameter`, and the read-only checks
`images-coverage` and `oplog-window` read every database's collection list, the
oplog and the pre-image collection. Those cluster and DDL actions stay out of
`gogocash_ops_rw`, which is a standing service credential.
`buildOpsDdlRolePlan` (`scripts/migration/lib/g6-ops-ddl-role.mjs`) proposes
them as a separate role, `gogocash_ops_ddl`, for those five steps and the
read-only `preimage-storage` and `g6-roles-drift` checks (neither covered yet;
see the first two notes below), with exactly these privileges:

| Resource                                           | Actions                                                                                                                                   | Sent by                                                                                                                                                       |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ cluster: true }`                                | `getClusterParameter`, `getCmdLineOpts`, `listDatabases`, `replSetGetStatus`, `replSetResizeOplog`, `serverStatus`, `setClusterParameter` | oplog-retention and oplog-window read the G5 settings; oplog-retention writes `replSetResizeOplog` and `setClusterParameter`; images-coverage lists databases |
| `{ db: "", collection: "" }`                       | `listCollections`                                                                                                                         | images-coverage on every non-system database, images-on and images-off on the target; all with `authorizedCollections: false`                                 |
| `{ db: "config", collection: "system.preimages" }` | `find`                                                                                                                                    | oplog-window: the oldest pre-image's timestamp only                                                                                                           |
| `{ db: "<database>", collection: "" }`             | `collMod`                                                                                                                                 | images-on and images-off                                                                                                                                      |
| `{ db: "local", collection: "oplog.rs" }`          | `find`                                                                                                                                    | oplog-window: the first and last oplog timestamps only                                                                                                        |

- **`preimage-storage` is not covered yet.** The check (#3014) is classified
  `check`, so the plan lists it among the role's steps, but it also sends
  `dbStats` on the target and `$collStats` on the target's collections and on
  `local.oplog.rs`, which need the `dbStats` and `collStats` actions. The
  proposed privileges hold neither, so as a user holding only this role the
  check halts on server error 13 (Unauthorized), ops-run exits 1, and it
  writes nothing. Whether to add them is open, with the credential model.
- **`g6-roles-drift` is not covered either.** The G6 step 5 check is
  classified `check`, so the plan lists it among the role's steps, but its one
  `rolesInfo` needs `viewRole` on `admin`, which the proposed privileges do
  not hold. As a user holding only this role, the check halts on code 13 and
  writes nothing. Adding `viewRole` is the recommended answer to ops-run
  README decision 11, and it is the founder's.
- **Outside the plan and the mongosh script.** The role has its own schema
  (`g6-ops-ddl-role/v1`), the status `proposed-disabled` and `enabled: false`.
  It is not part of the `g6-roles/v1` plan, so `g6-roles.mjs` never prints it
  or writes it into the mongosh script, and `roleCommands` and
  `renderMongoshScript` refuse it. Nothing emits `createUser`,
  `grantRolesToUser` or a credential for it. It holds no `find`, `insert`,
  `update` or `remove` on any application collection and no `anyResource`.
- **The time-box is founder-only.** If the role is approved, the founder
  creates it once as the break-glass administrator, grants it to a per-person
  operator user (#3010) at the start of each change window, and revokes it at
  the end. Both the grant and the revoke go in the
  [ledger](./ledger/README.md) with the window, the operator user and the plan
  digest. During the window, ops-run connects as that operator user: the
  `OPS_RUN_MONGO_URI` for the run names the per-person user, one of the models
  in `apps/ops-run/README.md` decision 3. The role is never granted to the
  standing service credential (the user the deployed service's
  `OPS_RUN_MONGO_URI` names outside a window) or to any user that holds a
  `gogocash_*_rw` role; `gogocash_ops_rw` is a role, not a principal. Whether
  a revoke cuts the operator's open sessions is not verified (see UNVERIFIED
  below), so end those sessions too.
- **What the grant allows beyond ops-run.** `collMod` has no narrower
  privilege: while the role is granted, it also lets the holder set a TTL
  `expireAfterSeconds` on an index (the server then deletes documents itself),
  turn a validator off or change it, and hide or convert indexes, on every
  collection of the target database. `setClusterParameter` lets the holder set
  any cluster parameter, not only `changeStreamOptions`. The ops-run command
  guard limits what ops-run sends, but a per-person user holding the role is
  not forced through ops-run. That is why the grant is time-boxed to a
  per-person user and both the grant and the revoke are ledgered.
- **The grants census runs outside a window.** Founder step 5 requires a PASS
  with the break-glass administrator as the only exempt principal. An operator
  user that holds `gogocash_ops_ddl` fails it: the cluster actions the census
  does not count as reads (`replSetResizeOplog`, `setClusterParameter`,
  `getClusterParameter` and `getCmdLineOpts`) give `privilege:cluster-write`,
  and `collMod` on the whole target database gives `privilege:db-wide-write`. Run the census only after the
  revoke, record in the ledger that no window was open when it ran, and never
  add the operator user with `--exempt`.
- **The decision is pending.** Whether ops-run gets this role, another
  credential model or the break-glass administrator for these steps is an open
  founder decision: #3042 ("Decide the Mongo credential model before and after
  G6, including a time-boxed DDL/cluster role for ops-run") and its S6,
  `apps/ops-run/README.md` decision 3, and the #3177 founder question 3. Until
  it is decided, nothing applies this role.

`scripts/migration/test/g6-ops-ddl-role.test.mjs` pins the role: the exact
privileges, no DML on an application collection, the renderers' refusal, every
write in the ops-run guard's `WRITE_COMMANDS` map besides `update` mapped to an
action the role holds, and this table.

## Founder-only steps

None of these is run by the agent. Do them on preview first and keep the
production run for after the preview proof, as plan
[§7.6](./zero-loss-plan.md#76-d4-p-preview-first-run-before-any-production-collmod-or-oplog-gate-2)
orders: a preview copy of the role split comes before D4-P.

1. **Break-glass administrator first.** Create a founder-held administrator
   with a generated password before anything else changes, store it in the
   password manager, and confirm it can log in. It is the one principal the
   grants census exempts (`--exempt <user>@admin`).
2. **Apply the roles.** Prefer the digest-gated ops-run step from the image
   built at the commit whose lock you are applying, as the break-glass
   administrator:

   ```sh
   OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-create --environment preview
   OPS_RUN_MONGO_URI=... node bin/ops-run.ts g6-roles-create --apply \
     --operator <name> --environment preview --confirm-plan-digest <plan_digest>
   ```

   Record the printed `plan_digest`. A second dry-run must show
   `roles_to_create: 0` and `roles_to_update: 0`. The mongosh script from
   `g6-roles.mjs --format mongosh` remains a fallback when ops-run is not yet
   reachable; if you use it, run it twice so every role reports `updated`.
3. **Per-consumer users at the #2785 rotation.** Create one user per consumer
   holding its role, during the #2785 credential rotation rather than as a
   separate change. Generate each password on the founder's machine and enter
   it through Railway's secret variable input, never a chat, an issue, a
   commit or a command argument. Give every consumer a distinct appName
   (the api and worker since slice 1; since slice 2 every script and CLI that
   connects, directly or by booting `AppModule`, announces
   `gogocash-script-<file>`).
4. **Drop the shared principal.** After every consumer runs on its own user and
   the G0-b census shows no traffic on the shared principal, revoke or drop it
   (G6 step 3). The session caveat is in the private risk register.
5. **The grants census to the evidence bucket.** Pipe the replies of
   `{usersInfo: {forAllDBs: true}}` and
   `{rolesInfo: 1, showPrivileges: true, showBuiltinRoles: true}`, both run on
   `admin`, as one JSON document `{"usersInfo": <reply>, "rolesInfo": <reply>}`
   straight into `--grants` without saving them. Plain JSON and relaxed or
   canonical Extended JSON (mongosh `--json=relaxed` or `--json=canonical`)
   all give the same grants file. Upload the grants file to the private
   evidence bucket, and record only the `--grants-summary`
   counts and SHA-256 in the [ledger](./ledger/README.md). The verdict must be
   PASS with the break-glass administrator as the only exempt principal, so run
   it with no `gogocash_ops_ddl` change window open (see the time-boxed ops DDL
   role above).
6. **Probe every principal.** Run the probe once per consumer principal with
   the plan whose digest you recorded. Set the URI through a hidden prompt and
   unset it afterwards:

   ```sh
   printf 'G6_PROBE_URI: '; read -rs G6_PROBE_URI; echo; export G6_PROBE_URI
   node scripts/migration/g6-negative-probe.mjs --plan g6-plan.json --role gogocash_api_rw
   unset G6_PROBE_URI
   ```

   Record the counts line in the ledger; every principal must be PASS, and its
   `plan=` digest must be the one recorded in step 2. A FAIL names the
   collection and operation the role must lose before G6 passes.

7. **Re-apply when the lock changes (G6 step 5).** Whenever a merged change
   touches [`g6-plan.lock.json`](./g6-plan.lock.json), a collection or an
   ops-run grant moved. Before the deploy that ships it reaches an environment
   whose roles are applied, run `ops-run g6-roles-create` from the image built
   at the merged commit as in step 2, and probe the changed roles as in step 6.
   Until then, a role without the new collection gets code 13 on it. Then run
   `ops-run g6-roles-drift` against that environment from the same image; it
   must PASS. Until ops-run README decision 11 names the role that holds
   `viewRole`, run the drift check as the break-glass administrator. Record
   the new plan digest and the check's counts in the ledger. To tear the plan
   roles down on a throwaway environment, use `ops-run g6-roles-revoke` the
   same way (unplanned custom roles are never dropped).

Ledger entries follow [TEMPLATE.md](./ledger/TEMPLATE.md), one per step and
environment, with counts and digests only: the plan digest, users and custom
roles, violations and exempt violations, the grants SHA-256, and each probe's
targets, denied, allowed and errors.

## Local proof

The auth-enabled replica-set suite proves the generator, the census and the
probe end to end on a throwaway mongod started with `--auth` and a keyFile on
the loopback interface. It needs a local mongod 8.0.28 binary and never runs in
CI:

```sh
G6_MONGOD_BIN=<path to mongod 8.0.28> G6_REQUIRE_MONGO=1 npm run test:g6-rs0
```

It applies the synthetic plan twice (the second run is all `updated` and leaves
`rolesInfo` unchanged), creates one user per role, and requires code 13 for
every probe target of every role, while the writes inside each map succeed and
an insert into an unmapped collection is refused; the probe's counts line names
the plan digest. It reduces the live `usersInfo` and `rolesInfo` replies with
the grants census (PASS with the break-glass administrator exempt,
`forbidden-role:root` without it, and no credential, mechanism or generated
password in the output), gets the same census from the same replies exported as
relaxed and canonical Extended JSON, and checks that a `readWrite` user is
caught by both tools. Test (e) re-applies the plan with the ops-run grants and,
as a `gogocash_ops_rw` user, runs the real `purge-identity-documents` and
`backfill-gototrack-detection-retention` steps through the ops-run command
guard (plan, the pre-apply dump into a private temporary directory, apply,
verify) on synthetic documents with no code 13, while `insert` and `delete` on
`users` and `update` on `offers` are refused with code 13 and the probe is PASS
for the role. Test (f) creates `gogocash_ops_ddl` with its proposed privileges,
which proves the action names on 8.0.28, and, as a user holding it, runs
`getClusterParameter`, `replSetGetStatus` and `collMod` and the real
`images-coverage`, `oplog-window`, `oplog-retention`, `images-on` and
`images-off` steps through the guard, while `find`, `insert`, `update` and
`delete` on `users` are refused with code 13. Without `G6_MONGOD_BIN` every test is
skipped; with `G6_REQUIRE_MONGO=1` and no binary, every test fails. The
throwaway passwords and keyFile stay in the test process, and the data
directory is removed afterwards. The pure unit tests run in CI through
`npm run test:migration-scripts`.

## UNVERIFIED

- **The production database name.** Read it from the server with
  `listDatabases` before generating the plan; the preview database is the
  driver default `test`.
- **mongosh inside the Railway MongoDB container.** Whether its mongosh has
  the `--json` option, and which credential source it should use there, are not
  verified. The census reads plain, relaxed and canonical Extended JSON alike
  (proven with the driver's own Extended JSON serializer, not with mongosh), so
  the export format is not the open question.
- **Whether a password rotation cuts open sessions.** Not verified; until it
  is, restart each consumer after its user changes and confirm the old
  principal stops appearing in the G0-b census.
- **The proxy question.** [RECOVERY.md](../RECOVERY.md) (line 44) says the
  production MongoDB has no TCP proxy and is reached from inside its container
  only, while G6 step 4 leaves the operator access path to the private risk
  register. Where the probe and the census run against production depends on
  that answer.
- **The `gogocash_ops_ddl` action names on production.** The action names are
  proven on a local mongod 8.0.28 by rs0 test (f). Two things stay
  unverified: the production server version
  ([railway-mongo-replica-set.md](../railway-mongo-replica-set.md) line 18
  records 8.0.4 on dev and 8.3.4 on staging; production is not recorded), and
  whether revoking a role cuts a session that is already open.
