# Reverse-mirror flip and rollback runbook (#3016 V6b, V6c)

This is the runbook of the planners that carry out the
[plan §8.1 flip order](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)
and the
[plan §8 rollback steps](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)
on Postgres. The [cutover runbook](./cutover-runbook.md) calls them at the
switch (T+45 for Route B, the Switch row of a Route A wave) and in its
rollback section. Nothing here has been run against preview or production.

## Status

- **CLI built (#3389).** `apps/sync-bridge/bin/flip.ts` (beside
  `export-evidence`, so it stays off `src/main.ts`) drives `runFlip`
  (`apps/sync-bridge/src/flip/flip.ts`) and `runRollback`
  (`apps/sync-bridge/src/flip/rollback.ts`). Dry-run is the default.
  `--apply` needs `--confirm-plan-digest` (one digest approves one apply).
  The Postgres URL comes from `SYNC_BRIDGE_FLIP_PG_URL` only. Output is
  value-free: `formatSteps` lines, `plan_digest`, result codes, findings
  and the ledger draft after an apply.
- **Where flips run, and their privileged credential, is founder item
  3016-FD-EXEC.** The planners take a database client and never read an
  environment variable, a credential or a key. The CLI reads
  `SYNC_BRIDGE_FLIP_PG_URL` only. Until the founder decides where it runs,
  nothing deploys it.
- **The Mongo G6 fence and unfence stay `ops-run` steps** (#3042 S6, not
  built). The planners print them as PENDING; they cannot check them.

## The role that runs a flip

The planner applies grants, so it runs as the owner of the mirrored tables
(REVOKE takes back only the applying role's own grants, see
`apps/sync-bridge/src/flip/grants.ts`). It also needs:

- SELECT on `sync.checkpoint` and `sync.checkpoint_history`, and UPDATE on a
  column of `sync.checkpoint` for the row lock (the forward pause takes the
  same lock);
- SELECT on `raw.docs` (the barrier wait) and `sync.mirror_outbox`;
- SELECT, INSERT and UPDATE on `sync.ownership`;
- SELECT, INSERT and DELETE on `sync.forward_pause`;
- `sync.flip_journal`, which the first apply creates (CREATE on `sync`), or
  ownership of it once the schema owner has created it;
- the catalog reads of the preflight (`pg_trigger`, `pg_proc`,
  `pg_auth_members` and the rest);
- for a rollback, membership in `pg_signal_backend` (or in the fence roles)
  to terminate their sessions, and UPDATE on `sync.mirror_consumer` for the
  consumer's lock.

It must not be an app role or one an app role can act as: the preflight
reports an app role that owns, or can come to own, a capture object.

## The flip

`runFlip(sql, input, { apply, confirmPlanDigest })` takes one scope: a Route A
wave (`w1` to `w7`, any set of field groups) or the Route B cutover (`all`,
which must name every group of every mirrored namespace). Dry-run is the
default. In order:

| Step | What                                                                                                                                                                                                                                                  | Who                            |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 0    | The Mongo G6 fence on the scope's collections, checked by negative probes. A field-group flip (W4, W5) cannot be role-fenced and relies on the [stray-write detector](./zero-loss-plan.md#82-stray-write-detector)                                    | Founder via `ops-run`, PENDING |
| 1    | Barrier lag 0 (B1): the barrier `ops-run sync-barrier` wrote is applied                                                                                                                                                                               | Planner, read-only             |
| 2    | Record `T_switch`: the forward token, its checkpoint seq and clusterTime, and the LSN                                                                                                                                                                 | Planner                        |
| 3    | Pause forward apply for the scope's groups (F1), in the same transaction as step 2, under the `sync.checkpoint` row lock: `T_switch` is the last group that wrote them                                                                                | Planner                        |
| 4    | The preflight (V6a), after the pause: capture installed and ENABLE ALWAYS, the outbox empty for the scope, ownership not half-flipped, the forward store STREAMING, the consumer RUNNING, no app role owning a capture object                         | Planner, read-only             |
| 5    | One transaction: the ownership rows to `pg` with `since_token` and `since_lsn` (`T_switch`), `bridge_rw`'s column grants (V6d), for Route B the app role's DML on every mirrored table after its fence canary, and the pause and journal rows removed | Planner                        |
| 5b   | The scope's [§4.1](./zero-loss-plan.md#41-constraint-policy-while-mongo-owns-a-table) flip-time constraints, inside step 5, when #3026 supplies them; otherwise SKIPPED                                                                               | Planner                        |
| 6    | Deploy: for Route B, `cutover-postgres-deploy`; for a wave, its routes, side-effect and R2-deleting jobs and its Postgres TTL purges                                                                                                                  | Founder (Gate 2), PENDING      |
| 7    | Start the reverse-mirror consumer, `reverse-run` (command lands in #3016 W1)                                                                                                                                                                          | Founder (Gate 2), PENDING      |

The fence canary of step 5 is a privilege check: before its grant, the app
role may write none of the mirrored tables (INSERT, UPDATE, DELETE or
TRUNCATE, on the table or a column, held directly, inherited or through
PUBLIC). A dry-run that finds the app role able to write refuses with
`app-role-not-fenced`. Grants on tables outside the specs wait for D1 final
(#3026).

### The plan and its digest

The plan's facts come from live state: the environment, the Postgres
fingerprint, the applying role (`current_user`), the route, the scope and its
groups, the stage, the barrier and its verdict, `T_switch` once recorded, the
preflight verdict, the digest of the grant statements under the target
ownership, the Route B grant and its canary, the constraint statements'
digest, and the refusal. `plan_digest` is sha256 over their canonical JSON,
sliced to 16 hex, as `sync-bridge clear-halt` and `ops-run` compute theirs.
A dry-run twice over the same state prints the same digest.

An apply recomputes the plan. On production it needs `--confirm-plan-digest`;
on preview a confirmed digest is checked when given. A confirmed digest that
is not the live plan's refuses with `plan-digest-mismatch` and writes
nothing. Inside step 5 the planner checks again what it relies on (the
checkpoint STREAMING, the journal, the outbox, ownership still Mongo's, the
grant digest unchanged) and stops, rolling step 5 back, when any moved.

### Outcomes

| Result            | Meaning                                                                                                                                                                                  |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dry-run`         | The plan and its digest; nothing written                                                                                                                                                 |
| `applied`         | Steps 1 to 5 done, and the ledger draft                                                                                                                                                  |
| `already-applied` | Every scoped group is Postgres-owned and no flip is in flight: a re-apply writes nothing                                                                                                 |
| `refused`         | Nothing written. Codes: the preflight's (`preflight`, with its findings), `grants-refused`, `app-role-not-fenced`, `confirmation-required`, `plan-digest-mismatch`, and the states below |
| `stopped`         | A step after the pause did not finish; the groups stay paused with `T_switch` journaled, and the next run resumes there                                                                  |

Stop codes: `preflight` (step 4, with its findings), `checkpoint-not-streaming`,
`checkpoint-not-committed`, `journal-mismatch`, `outbox-not-empty`,
`ownership-changed`, `plan-changed`, `grant-not-effective` (a grant the
generator does not control, such as one to PUBLIC, would leave `bridge_rw`
writing a Postgres-owned column), `app-role-not-fenced` and
`constraint-failed` (with the SQLSTATE).

### A run that stops or is killed

The next run reads which of three states it left:

- **fresh**: nothing written. The plan starts at step 1.
- **paused**: `T_switch` journaled in `sync.flip_journal` and the scope's
  groups paused. The plan resumes at step 4 with the journaled `T_switch`,
  never a later checkpoint, under a new digest, which the founder approves
  again on production.
- **applied**: the flip committed; a re-apply is a no-op.

Any other state is refused before any write: `paused-without-switch` (a
pause no flip journaled, so its start is unknown), `flip-in-flight-elsewhere`
(another scope is between its pause and its step 5), `ownership-half-flipped`
and `flip-state-inconsistent`. A pause lifted without a flip needs the
per-group re-seed
([plan §7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed)), so the way
out of a paused flip is to finish it, or to roll it back once it is applied.

### The ledger draft

After an apply, the planner renders the runbook's `cutover-switch` entry with
`scope: <label>`, the plan digest, `T_switch` as a clusterTime, a checkpoint
seq and an LSN (never the token), the scope's counts before and after, and
whether the constraints ran or were SKIPPED. The founder fills the approval
fields and the run id, saves it under `ledger/entries/` and signs it. The
step ids are the cutover runbook's pinned `cutover-switch` and
`cutover-rollback`; the scope is a field of its own.

## The rollback

`runRollback(sql, input, { apply, confirmPlanDigest })` moves one flipped
scope back to Mongo ownership, the inverse of the flip order. It takes the
fence roles (the app roles whose writes step 1 stops; never a bridge role)
and a consumer built as `bridge_reverse`, of which it uses only `drain`. Run
it with `reverse-run` stopped, or the planner's drain meets a busy consumer
and stops with `drain-failed consumer-busy`. Dry-run is the default. In
order:

| Step | What                                                                                                                                                                                                                                                                                                            | Who                                    |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| 1    | Fence Postgres: REVOKE the fence roles' INSERT, UPDATE, DELETE and TRUNCATE on every table of the scope's namespaces, checked effective in the same transaction, then `pg_terminate_backend` on their sessions, waiting up to 5 s for each                                                                      | Planner                                |
| 2    | Drain the outbox with the consumer's `drain` until a batch reads no row, then the preflight again                                                                                                                                                                                                               | Planner                                |
| 3    | Record `T_rb` after the last mirror write and stop the consumer: the step 5 transaction takes the consumer's lock and the `sync.checkpoint` row lock, so `T_rb` is the bridge's last committed group. The triggers stay enabled ([ADR-0002](./adr-0002-reverse-mirror-capture.md#reconciliation-with-the-plan)) | Planner                                |
| 4    | The scope's Postgres TTL purges off, before the apply. None is built yet                                                                                                                                                                                                                                        | Founder (Gate 2), PENDING              |
| 5    | In the same transaction as step 3: the ownership rows to `mongo` with `since_token` = `T_rb` and `since_lsn`, and `bridge_rw`'s column grants restored (V6d). Outbox rows still queued for the scope were written after the fence: they are kept and reported                                                   | Planner                                |
| 6    | Unfence Mongo, only after step 1, and check that a canary write succeeds (#3042 S6, not built)                                                                                                                                                                                                                  | Founder via `ops-run`, PENDING         |
| 7    | Switch routes, side-effect jobs and R2-deleting jobs back by the [freeze manifest](./zero-loss-plan.md#93-freeze-manifest-generated)                                                                                                                                                                            | Founder (Gate 2), PENDING              |
| 8    | Forward CDC takes the scope back from `T_rb`: forward ownership applies every later event while the bridge streams inside both G5 windows. Outside them, the per-group re-seed ([plan §7.3](./zero-loss-plan.md#73-resume-failure-and-re-seed), [reseed-runbook.md](./reseed-runbook.md))                         | `sync-bridge` reseed / `run` |
| 9    | Replay the erasure ledger (I9): `sync-bridge erasure-replay` (`bin/erasure-replay.ts` / `runErasureReplay`, #3390). Dry-run default; digest-gated `--apply`; dual-store scan must report `erased_subjects_present=0` before writes reopen. Preview drill: [reseed-runbook.md](./reseed-runbook.md#i9-erasure-replay-drill-preview-restore) | Founder via sync-bridge (Gate 2)       |

### Plan, outcomes and a run that stops

The plan's facts are the environment, the Postgres fingerprint, the applying
role, the route, the scope and its groups, the stage, the fence roles and
whether they already write none of the scope's tables, the preflight verdict
(`outbox-not-empty` left out, since step 2 drains it), the digest of the
grant statements under the restored ownership, the scope's forward pause rows
and the refusal. The outbox count is printed but kept out of the digest. The
confirmation rule is the flip's.

Results are the flip's. Refusals: `preflight` (for example a HALTED reverse
mirror, which cannot drain), `grants-refused`, `not-flipped` (a scoped group
was never Postgres-owned), `fence-role-unknown` (a typo would leave the real
role writing), `ownership-half-flipped`, `flip-in-flight` and
`reverse-schema-missing`, plus `confirmation-required` and
`plan-digest-mismatch`. Stops: `fence-not-effective` (a grant through PUBLIC,
a group or another grantor still lets a fence role write; the REVOKE rolls
back), `drain-failed` (with the consumer's code), `drain-incomplete`,
`preflight`, `checkpoint-not-streaming`, `checkpoint-not-committed`,
`ownership-changed`, `plan-changed` and `grant-not-effective`.

A run killed after step 1 or 2 leaves ownership with Postgres and the fence
in place. The next plan shows the fence, under a new digest, and repeats
steps 1 and 2, which are idempotent. A kill inside the step 3 and 5
transaction rolls both back. After the commit, a re-apply is a no-op.

### Post-fence rows and T_rb

- An outbox row for the scope still queued in step 5 was written after the
  fence by a role step 1 did not cover (the table owner, say). It stays in
  `sync.mirror_outbox` as evidence and is reported per group. A consumer that
  later reads it fails closed and halts, which pages; removing it is a
  ledgered decision, never the planner's (no skip, ADR-0002).
- `T_rb` is the forward checkpoint when step 5 commits. The bridge may not
  have applied the echoes of the drained writes by then: it applies them
  after `T_rb`, in stream order, and each carries what Postgres holds, so the
  scope converges on the drained state.

### The ledger draft

After an apply, the planner renders the runbook's `cutover-rollback` entry
with `scope: <label>`, the plan digest, `T_rb` as a clusterTime, a checkpoint
seq and an LSN, the rows drained, the sessions terminated and the post-fence
rows kept, and names steps 4 and 6 to 9 as outside the planner.

## Limits

- `T_switch` is the forward checkpoint at the pause. Events after it on the
  scope's groups are withheld; for a field-group flip they are what the
  stray-write detector counts from `T_switch`.
- A Route A wave flips one scope at a time: a second scope's apply is
  refused while another is between its pause and its step 5.
- The Route B grant covers the specs' tables only.
- Each write step bounds its lock waits to 5 s. A forward group or a
  consumer batch that holds its lock longer makes the step fail with SQLSTATE
  55P03; that step's transaction rolls back, and the next run reads the state
  it left.
- The rollback fences whole tables: rolling back one group of a namespace
  whose other group is still Postgres-owned also stops the app's writes to
  that group until the routes switch back.
- After a rollback the forward run applies only events after `T_rb`. A stray
  write before it (possible only on a field-group flip, which the stray-write
  detector reports) reaches Postgres with the document's next event, whose
  post-image carries Mongo's current state.

## The command

```sh
# Dry-run (default): prints the plan, plan_digest and refusal codes; writes nothing.
SYNC_BRIDGE_FLIP_PG_URL=... node bin/flip.ts flip \
  --environment preview --operator <name> --input /absolute/path/to/input.json

# Apply: one digest from that dry-run approves one apply.
SYNC_BRIDGE_FLIP_PG_URL=... node bin/flip.ts flip \
  --environment preview --operator <name> --input /absolute/path/to/input.json \
  --apply --confirm-plan-digest <plan_digest>

# Rollback is the same shape with `rollback` and a rollback input file.
SYNC_BRIDGE_FLIP_PG_URL=... node bin/flip.ts rollback \
  --environment preview --operator <name> --input /absolute/path/to/rollback.json
```

The input file is `gogocash-sync-bridge-flip/v1`: route, scope, specs,
`app_roles`, barrier (flip) or `fence_roles` and `max_batches` (rollback).
Optional `grant_roles` overrides the `roles.sql` names. Never put a
connection string on argv; `--dry-run` beats `--apply`.

## Verification

```sh
cd apps/sync-bridge
node --test test/flip-plan.test.ts                                         # PGlite
node --test test/flip-cli.test.ts                                          # CLI on PGlite (#3389)
SYNC_BRIDGE_TEST_PG_URL=... node --test test/pg/flip.pg.test.ts           # postgres:18 (conformance workflow)
SYNC_BRIDGE_TEST_PG_URL=... node --test test/pg/flip-cli.pg.test.ts       # CLI on postgres:18
SYNC_BRIDGE_TEST_MONGOD=<mongod 8.0.28> node --test test/rs0/flip.rs0.test.ts
SYNC_BRIDGE_TEST_MONGOD=<mongod 8.0.28> node --test test/rs0/flip-cli.rs0.test.ts
node --test test/flip-rollback.test.ts                                     # PGlite
SYNC_BRIDGE_TEST_PG_URL=... node --test test/pg/rollback.pg.test.ts       # postgres:18 (conformance workflow)
SYNC_BRIDGE_TEST_MONGOD=<mongod 8.0.28> node --test test/rs0/rollback.rs0.test.ts
```

The rs0 rollback test that restarts forward CDC at `T_rb` covers the
[§14.2-B](./zero-loss-plan.md#142-conformance-and-chaos) case "a CDC restart
at `T_rb`" in `apps/sync-bridge/test/conformance/cases.ts`.
