# ops-run

The digest-gated runner for Gate-2 MongoDB steps of the Mongo to PlanetScale
Postgres migration (#3042, [zero-loss plan](../../docs/migration/zero-loss-plan.md)
gates G4, G5 and G6, stage D0.5). It touches MongoDB only.

A run is a dry-run unless you ask for more. A dry-run reads live state, prints
the plan and a 16-hex `plan_digest`, and sends read commands only. Apply
recomputes the plan from live state immediately before writing, and refuses
unless the digest you confirm matches it and a scheduled restore-drill PASS no
older than 7 days exists (G4). After a verified apply it prints a draft
[ledger](../../docs/migration/ledger/README.md) entry for the founder to fill
and sign.

**Status:** not deployed. No Railway service exists yet. The image, bake
target and proof workflow (S9) and the auth-enabled role steps (S6, with G6)
land later; creating the private service waits on G2 (#2785), G7 (#3035) and
founder approval. Until the founder decides the G4 evidence source, every
`--apply` exits 4.

## Steps

| Step                       | What apply does                                                                                                                                                       | Irreversible                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| `images-on`                | One `collMod` per regular collection to set `changeStreamPreAndPostImages.enabled: true`; skips `system.*`, views and time-series, and halts on any other type.       | No (`images-off`)                |
| `images-off`               | The same with `enabled: false`, for decommission.                                                                                                                     | No (`images-on`)                 |
| `oplog-retention`          | G5: `replSetResizeOplog {minRetentionHours: 72}`, then `setClusterParameter {changeStreamOptions: {preAndPostImages: {expireAfterSeconds: 259200}}}`. Sets exactly 72 h and 259200 s, lowering a higher value. **Single-member replica sets only**: it refuses a set with more than one member, because `replSetResizeOplog` changes only the member it runs on. | No, but see the restart note     |
| `purge-identity-documents` | D0.5: one `update` with `multi: true` that unsets `id_card` and `passport`, from the declarative manifest in `manifests/`, which is pinned to the reviewed API script. Needs MongoDB 7.0 or later (`$toHashedIndexKey`). | **Yes**: needs `--pre-apply-dump` |
| `oplog-window`             | **A read-only check, with no apply** (#3013). It reports the G5 retention horizon as two verdicts, `config` and `window`, and PASS or FAIL; see below. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |
| `images-coverage`          | **A read-only check, with no apply** (#3012). It proves `changeStreamPreAndPostImages.enabled: true` on every regular collection in every non-system database, the plan §7 exit's zero namespaces without images; see below. `--apply` exits 2 before connecting. | Nothing to undo: it never writes |

`oplog-retention` reads the minimum retention in effect from
`serverStatus().oplogTruncation.oplogMinRetentionHours`, and the startup flag
from `getCmdLineOpts().parsed.storage.oplogMinRetentionHours`. The step's
header in `src/steps/oplog-retention.ts` records both as verified against a
throwaway mongod 8.0.28 replica set. `replSetResizeOplog` does not survive a
restart, so making 72 hours permanent (the startup flag) stays a founder step
(plan G5).

### The `oplog-window` check

`oplog-window` is a check, not a step: its module exports `kind: "check"` with
`plan`, `evaluate` and `counts`, and no `apply` or `verify`. A check runs the
same path as a dry-run (allowlisted reads, the printed report and its
`plan_digest`), then prints `check: PASS` or `check: FAIL`, any
`check: note:` lines that qualify the verdict, and one reason per missed
target. It exits 0 on PASS and 6 on FAIL. The guard never leaves the read
phase for a check, and the registry refuses a check that defines `apply`,
`verify`, `appliedCounts` or `requiresPreApplyDump`. A separate check
subcommand was not added: it would duplicate the target parsing, appName,
guard and digest wiring that a registered step already gets.

`--post-apply` is accepted only by a check that declares
`acceptsPostApply: true` (today, `oplog-window`); on any other step or check it
exits 2 before connecting. The check records the mode in its report, so the
mode is printed and bound into the `plan_digest`.

It sends seven reads and nothing else: `replSetGetStatus`, `serverStatus`,
`getCmdLineOpts` and `getClusterParameter changeStreamOptions` on admin
(parsed by the same functions `oplog-retention` uses), then the first and last
`local.oplog.rs` entry and the oldest `config.system.preimages` entry, each a
fixed timestamp-only `find`. It judges two verdicts on every run:

- `config`: the minimum retention in effect is at least 72 h, and pre-image
  `expireAfterSeconds` is exactly 259200, the value `oplog-retention` sets.
- `window`: the observed oplog window is at least 72 h, plan G5's
  `timeDiffHours >= 72`.

By default the run is the weekly G5 record, and exit 0 needs both verdicts.
With `--post-apply`, for the run straight after `oplog-retention`, exit 0
needs `config` alone, and the output says so in a `check: note:` line. The
configuration does not stand in for the window: a minimum retention stops
truncation from the moment it takes effect, but entries an oplog capped by
size had already truncated are gone, so the window can stay short for up to
72 h after the apply, and the check cannot tell a young oplog from a truncated
one.

Its report holds durations and counts only:

| Field                                          | Meaning                                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `replica_set_members`                          | The oplog figures are those of the member the driver reads (the primary); each member has its own oplog. |
| `mode`, `requires`                             | `weekly` (the default) needs `config` and `window`; `post-apply` needs `config`.                         |
| `oplog.window_seconds`, `oplog.window_hours`   | Newest minus oldest oplog entry. The hours round down to 0.01 h, so they never round up to 72.           |
| `oplog.min_retention_hours`                    | The minimum in effect (`serverStatus`).                                                                  |
| `oplog.startup_min_retention_hours`            | The startup flag (`getCmdLineOpts`), which a restart reverts to.                                         |
| `oplog.reverts_on_restart`                     | The minimum in effect is above the startup flag, so a restart lowers it.                                 |
| `pre_images.expire_after_seconds`              | `expireAfterSeconds`, or `off`.                                                                          |
| `pre_images.oldest_age_seconds`                | Age of the oldest pre-image against the server clock; `null` when there are none or the read timed out. Reported, not judged. |
| `pre_images.oldest_age_timed_out`              | The oldest pre-image read ran past its `maxTimeMS`; the verdicts are unaffected.                         |
| `verdicts.config`, `verdicts.window`           | Each verdict, PASS or FAIL, whatever the mode.                                                           |
| `result`                                       | PASS when every verdict in `requires` passes.                                                            |

The check runs at the weekly peak, as plan G5 requires. The oldest pre-image
is found with one collection scan and a top-1 sort, because the collection is
clustered by collection UUID first; every local and config read is bounded by
`maxTimeMS` 60000. When the server stops the pre-image read at that bound
(code 50), the age is `null`, `oldest_age_timed_out` is true, a
`check: note:` line says so, and both verdicts stand; any other error halts
the check with exit 1. The founder procedure is
[docs/migration/g5-runbook.md](../../docs/migration/g5-runbook.md).

### The `images-coverage` check

`images-on` turns pre- and post-images on only in the database
`OPS_RUN_MONGO_URI` names. Plan I1 counts every non-system database, and the
plan §7 exit needs zero namespaces without images, so `images-coverage` reads
them all. It is a check like `oplog-window`: same output, exit 0 on PASS and 6
on FAIL, no `--apply` (exit 2 before connecting) and no `--post-apply`.

It sends only reads:

1. `listDatabases {nameOnly: true, authorizedDatabases: false}` on admin, so a
   user who may not list every database gets an error, not a shorter list.
2. For each database it returns except admin, local and config, one
   `listCollections {nameOnly: false, authorizedCollections: false}`, sent on
   the guard's `listed:<name>` handle. The guard allows that exact command on a
   listed database and nothing else, in any phase, and refuses a name that is
   empty, over 63 bytes, contains `/ \ . " $`, a space or NUL, or is a server
   database.

Each listing applies the images steps' rules: `system.*`, views and
time-series collections are skipped (the server refuses the option on them),
an unknown collection type halts the check, and so does a second cursor batch.
The report is `{target, target_listed, databases: [{name, eligible, enabled,
without_images}]}`, with names in code-unit order, and the counts are
`databases_checked`, `collections_eligible` and `collections_without_images`.

It PASSes when the target database is among the listed databases and no listed
database has a regular collection without images. Each miss is one reason,
`<db>.<collection> does not have changeStreamPreAndPostImages enabled.`, and a
target that `listDatabases` does not return is a reason of its own. When more
than one database is listed, a `check: note:` line says that `images-on`
changes only the database in `OPS_RUN_MONGO_URI`.

So the §7 collMod is one `images-on` run per database: for each database the
check names, a dry-run and a digest-confirmed apply with `OPS_RUN_MONGO_URI`
naming that database, each ledgered as its own `images-on` entry. Then run
`images-coverage` until it PASSes; its digest and PASS are the evidence that
no namespace lacks images. Run it again before the stream opens, because a
collection created after the apply starts without images.

## Usage

```bash
# Dry-run (the default). Prints the plan, the G4 state and plan_digest.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-on --environment preview

# Apply the plan you just read, with the same --environment.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-on --apply \
  --operator <name> --environment preview --confirm-plan-digest <plan_digest>

# The purge also binds the evidence key of the dump taken before it.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts purge-identity-documents \
  --environment preview --pre-apply-dump <evidence key>

# The read-only G5 check. Exit 0 is PASS, 6 is FAIL; it has no --apply.
# The default run is the weekly record and needs the config and window verdicts.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts oplog-window --environment preview
# Straight after oplog-retention: the config verdict alone.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts oplog-window --environment preview --post-apply

# The read-only §7 check across every non-system database. Exit 0 is PASS, 6 is FAIL.
OPS_RUN_MONGO_URI=... node bin/ops-run.ts images-coverage --environment preview
```

The digest binds `--environment` and `--pre-apply-dump`, so a dry-run without
a value apply needs prints the plan and its digest but no apply command: it
says which flags to re-run it with to get the digest to confirm.

| Flag or variable                  | Meaning                                                                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPS_RUN_MONGO_URI`               | The connection string, from the environment only. It must name a database (`/<db>`); `admin`, `local` and `config` are refused. Never pass it as an argument: ops-run refuses any argument that looks like one. |
| `OPS_RUN_IMAGE_SHA`               | The image build, bound into the digest: `local` (default), a 40-hex commit or `sha256:<64 hex>`.                                                     |
| `--apply`                         | Apply instead of dry-run. `--dry-run` beats it in either order.                                                                                      |
| `--confirm-plan-digest <digest>`  | Required for apply. Trimmed and lower-cased, then it must equal the digest recomputed from live state.                                               |
| `--operator <name>`               | Required for apply; `[a-z0-9._-]{1,64}`, and refused if the ledger checker would reject it (a 24-hex id, an internal hostname). It goes into the appName and the ledger draft. |
| `--environment <preview\|production>` | Required for apply; bound into the digest (a preview digest never confirms a production apply) and written to the ledger draft. Pass it on the dry-run too. |
| `--pre-apply-dump <evidence key>` | Required to apply an irreversible step; an evidence-bucket key, bound into the digest, and refused before connecting if the ledger checker would reject it. Pass it on the dry-run too, or the digests will differ. |

The target is printed and digested as `<sorted hosts>/<db>` only, never with
credentials, query options or the scheme. Every connection carries the appName
`ops-run/<step>/<operator>` (`dry-run` in the operator slot when none is
given), so the server log and the G0-b census can attribute it.

### In the container

`OPS_RUN_MONGO_URI` will resolve only on Railway's private network, so ops-run
runs inside its service. `railway ssh` re-parses its arguments, so pass the
whole in-container command as **one quoted argument**, exactly as
`apps/api/scripts/purge-identity-document-fields.ts` explains:

```bash
railway ssh --environment preview --service ops-run -- \
  'node bin/ops-run.ts images-on --environment preview'

railway ssh --environment preview --service ops-run -- \
  'node bin/ops-run.ts images-on --apply --operator <name> --environment preview --confirm-plan-digest <plan_digest>'
```

The service name, its WORKDIR and how the image sets `OPS_RUN_IMAGE_SHA` are
decided with the image (S9); the commands above assume WORKDIR is this
workspace.

## Exit codes

| Code | Meaning                                                                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------- |
| 0    | Dry-run printed, or apply verified and the ledger draft printed.                                                    |
| 1    | Unexpected error: a step threw, a command was refused by the allowlist, or the connection failed. Names only.      |
| 2    | Usage or target error: unknown step or flag, a missing apply flag, a URI without a database, a value the ledger checker would reject, or `NODE_OPTIONS`/node flags set. Zero writes; most are refused before connecting. |
| 3    | Plan digest mismatch: one digest input differs from the dry-run you confirmed (step version, target, live state, image, step inputs, G4 run, environment or pre-apply dump key). Zero writes; the fresh digest is printed. |
| 4    | G4 refused: no scheduled drill PASS no older than 7 days, or the evidence could not be read. Zero writes.           |
| 5    | Verify failed after apply. The target was changed; record the run in the ledger as FAIL.                            |
| 6    | Check FAIL: a read-only check (`oplog-window` or `images-coverage`) ran and a target it requires is not met. Zero writes; the reasons are printed. |

For `purge-identity-documents`, exit 5 has distinct reasons:

- `documents still carry id_card or passport`: the update missed documents.
  Re-run the dry-run to see how many remain.
- `the update purged N documents but the approved plan matched M`: documents
  gained a field between the plan and the update and were purged too. The
  purge itself is complete; the extra documents are covered only if the
  pre-apply dump was taken after they were written.
- `the purged control document is missing` or `still carries`: the lowest-_id
  purged document was deleted during the run, or kept its fields.
- `control mismatch: all N untouched control documents changed or
  disappeared`: verify compares up to three documents the filter does not
  match, whole, and passes when any one is identical. The remaining false-FAIL
  mode is an app write to every one of them during the update. The controls
  are the three lowest-`_id` users carrying neither field; if their
  `updatedAt` falls inside the run window, the mismatch may be the app.

## How the gates work

**Plan digest** (`src/digest.ts`). sha256 over canonical JSON (keys sorted at
every depth) of `{ step, step_version, target, image_sha, inputs_sha256,
g4_run_id, environment, plan }`, sliced to 16 hex, following the PostHog
control plane (`packages/analytics-schema/posthog/plan.ts`). `inputs_sha256`
covers the step's declarative inputs (the purge manifest) and the pre-apply
dump key. `environment` is `--environment`, or null on a dry-run without it,
so only a dry-run that names the apply's environment yields a digest that can
confirm it. A plan that is not plain JSON is refused rather than hashed
lossily. Sixteen hex characters prove you read the plan; the threat is a typo
or a stale terminal, not an adversary.

**Command allowlist** (`src/commands.ts`). Steps never hold a client: every
command goes through one guarded `command(database, doc)`. The guard encodes
the command to BSON, decodes it again, classifies the decoded copy and sends
that copy, so a `Map` stage or a `toBSON()` that encodes as `$merge`, `$out`
or a write is classified as what the server receives.

- Reads, allowed in every phase: `listCollections`, `listDatabases`, `count`,
  `aggregate` (refused if any `$out` or `$merge` stage appears), `find` (only
  with a non-empty projection), `usersInfo`, `rolesInfo`,
  `getClusterParameter`, `getParameter`, `serverStatus`, `replSetGetStatus`,
  `hello`, `ping`, `getCmdLineOpts`.
- Writes, allowed only after the digest and G4 checks pass and only until
  `apply` returns (never in `plan` or `verify`): `collMod` and `update` on the
  target database (never on `system.*`), `replSetResizeOplog` and
  `setClusterParameter` on `admin`.
- On the server's own `local` and `config` databases, three fixed reads and
  nothing else, matched byte for byte against the wire copy: the first and
  last `local.oplog.rs` entry and the oldest `config.system.preimages` entry,
  each a `find` with an empty filter, a timestamp-only projection, one sort,
  `limit: 1`, `singleBatch: true` and `maxTimeMS: 60000`. A wider projection,
  another sort, a filter or any other command there is refused in every phase.
- On a listed database (`listed:<name>`, any other non-system database, used
  only by `images-coverage`), exactly `listCollections {nameOnly: false,
  authorizedCollections: false}`, matched byte for byte. Any other command
  there, a `collMod` in the apply phase included, is refused.
- Anything else is refused in every phase, before it reaches the driver.

**G4** (`src/g4.ts`). Apply needs `newestScheduledPass()` to return a run no
older than 7 days. A missing, stale, malformed, future-dated or unreadable
answer refuses with exit 4, and only an error code is printed, never the
error's message. The binary wires `unconfiguredDrillEvidenceSource`, which
always throws `G4_EVIDENCE_SOURCE_NOT_CONFIGURED`: apply fails closed until the
founder decides the source. No ops-run flag or variable selects another
source; the unit tests pin that. Node can still preload code before ops-run
runs (`NODE_OPTIONS=--import ...` or a node flag), so `bin/ops-run.ts` refuses
to start, exit 2 with a fixed message, when `NODE_OPTIONS` is non-empty or
node was given any flag. A preload hook runs first and could hide itself, so
that is a tripwire: the S9 entrypoint must also start node with a cleared
environment and no flags. A run id the ledger checker would reject (a 24-hex
id, an internal hostname) is UNREADABLE evidence. A dry-run reports the G4
state and does not require it.

**Ledger draft** (`src/ledger-draft.ts`). Front matter in the
`docs/migration/ledger/TEMPLATE.md` shape, accepted by `validateEntry` in
`scripts/check-migration-ledger.mjs`. ops-run fills `step_id`, `environment`,
`plan_digest`, `operator`, `pre_counts`, `post_counts` (from a fresh plan after
apply, plus what the apply reported, such as the purge's `documents_purged`),
`run_id` (the G4 drill run) and `result`. `approver`, `approval_quote` and
`approved_at` are placeholders for the founder. The target is left out on
purpose: its hostnames are what the ledger's value rules keep out. The draft
is rendered through `validateEntry` itself (imported from the checker), and
apply is refused up front, exit 2 with zero writes, if a draft built from the
planned values would be rejected, because finding out after an irreversible
apply is too late.

## Tests

```bash
npm run test -w @gogocash/ops-run       # unit tests, in-process with a recording fake database
npm run typecheck -w @gogocash/ops-run
OPS_RUN_TEST_MONGO_URI='mongodb://127.0.0.1:<port>/?replicaSet=rs0' OPS_RUN_REQUIRE_MONGO=1 \
  npm run test:rs0 -w @gogocash/ops-run  # against a disposable local replica set
```

Start the throwaway `mongod` with `--setParameter enableTestCommands=1`: the
`oplog-window` timeout test uses a `failCommand` fail point, and it skips
itself (it does not fail) on a server without test commands.

`test:rs0` runs its files one at a time (`--test-concurrency=1`): the
`oplog-retention` and `oplog-window` suites both change server-wide retention
settings, so in parallel they would race.

The unit tests prove the refusal paths with a fake that records every command:
no flags is a dry-run with zero writes, `--apply` without a digest exits 2, a
stale digest exits 3 with zero writes and prints the fresh digest, a fresh
digest without a G4 PASS exits 4 with zero writes, `--apply --dry-run` is a
dry-run, an unknown step or a URI without a database exits 2, an aggregate
with `$out` or `$merge` never reaches the database (including one hidden in a
`Map` or a `toBSON()`), a preview digest never confirms a production apply, a
value the ledger checker would reject is refused before any write, and the
binary refuses to start under `NODE_OPTIONS` or node flags. CI runs them in the
`ops-run` job of `.depot/workflows/ci.yml`, and `.githooks/pre-push` runs them
when `apps/ops-run/` changes. The rs0 suites need a replica set, so they stay
out of `ci.yml`; their proof workflow comes with S9.

## Open founder decisions

1. **G4 evidence source and credential.** Where a Railway-private service reads
   the newest scheduled drill verdict: a Depot API read token, GitHub
   check-runs plus a founder-supplied run id, or a record the drill writes. The
   drill summary carries no run id or trigger type today, and `depot ci status`
   reports `finished` for both pass and fail. Any new credential waits for G2.
2. **Replay protection.** Binding `g4_run_id` makes a digest stale once a newer
   scheduled PASS exists; that is this PR's only replay bound. A pure state
   digest repeats when state returns to an earlier shape (images on, off, on),
   so a nonce, a consumed-digest record or a stage-charter binding is needed if
   an approval must not be replayable within one drill week.
3. **Credential model.** Which MongoDB user ops-run connects as before and
   after G6 (`gogocash_ops_rw`, a per-person user, or a time-boxed break-glass
   role), and how `OPS_RUN_MONGO_URI` is provisioned to the service.
4. **Who takes the pre-apply dump.** `purge-identity-documents` refuses to
   apply without `--pre-apply-dump <evidence key>`, but ops-run does not take
   or check the dump. Decide who produces it (the founder, the mongo-backup
   service, or an ops-run step) and where its evidence key comes from.
5. **Oplog retention: exactly 72 h or at least 72 h.** `oplog-retention` sets
   exactly `minRetentionHours: 72` and `expireAfterSeconds: 259200`, so a
   server already above either is lowered to it. Decide whether G5 means
   exactly or at least 72 h. `oplog-window` judges the minimum retention and
   the observed window as at least 72 h (its `window` verdict is plan G5's
   `timeDiffHours >= 72`), and pre-image expiry as exactly 259200 s inside its
   `config` verdict (the plan discloses 72 h for pre-images); the decision may
   change the last.
6. **Production topology.** `oplog-retention` refuses a replica set with more
   than one member, because `replSetResizeOplog` changes only the member it
   runs on. The production topology is unconfirmed; a multi-member set needs
   a per-member procedure first.
7. **MongoDB version.** The purge's untouched controls use
   `$toHashedIndexKey`, which needs MongoDB 7.0 or later. Confirm the preview
   and production server versions before the purge.
8. **The S9 image.** It must copy `apps/ops-run/manifests/` (the purge
   manifest) and `scripts/check-migration-ledger.mjs` (imported for the ledger
   draft check) beside the workspace, and its entrypoint must start node with
   a cleared environment and no node flags.
9. **`applied_at` on the purge entry (blocks the first purge).** The census
   archive rule (#3027) reads an apply's time from the entry's `applied_at`
   field and refuses every archive while a `purge-` or `backfill-` entry
   lacks it, but this draft and the ledger template do not carry the field.
   Before `purge-identity-documents` runs, the draft must print it, the
   template must gain it, and the ledger checker must then require it, in
   that order (see "Open decisions" in
   [docs/migration/census.md](../../docs/migration/census.md)). Until then,
   add `applied_at` (the time the apply finished, rounded up, in UTC) to the
   entry by hand before it is signed.
