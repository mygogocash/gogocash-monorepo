# Reverse-mirror flip and rollback runbook (#3016 V6b, V6c)

This is the runbook of the planners that carry out the
[plan §8.1 flip order](./zero-loss-plan.md#81-reverse-mirror-specification-both-routes-built-in-the-foundation)
and the
[plan §8 rollback steps](./zero-loss-plan.md#8-route-a-per-domain-flip-the-approved-strangler-default)
on Postgres. The [cutover runbook](./cutover-runbook.md) calls them at the
switch (T+45 for Route B, the Switch row of a Route A wave) and in its
rollback section. Nothing here has been run against preview or production.

## Status

- **Library only.** `runFlip` (`apps/sync-bridge/src/flip/flip.ts`) is
  merged with this runbook. No command runs it yet: the CLI entry
  (`apps/sync-bridge/bin/flip.ts`, beside `export-evidence`, so it stays off
  `src/main.ts`) is a follow-up of the reverse-wiring lane, which owns
  `src/main.ts`, `src/config.ts` and `bin/` this wave. That entry reads the
  Postgres URL from its own environment variable, prints the plan lines
  (`formatSteps`) and the `plan_digest`, takes `--confirm-plan-digest`, and
  prints the ledger draft.
- **Where flips run, and their privileged credential, is founder item
  3016-FD-EXEC.** The planners take a database client and never read an
  environment variable, a credential or a key. Until the founder decides,
  nothing deploys them.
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
  `pg_auth_members` and the rest).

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

## Limits

- `T_switch` is the forward checkpoint at the pause. Events after it on the
  scope's groups are withheld; for a field-group flip they are what the
  stray-write detector counts from `T_switch`.
- A Route A wave flips one scope at a time: a second scope's apply is
  refused while another is between its pause and its step 5.
- The Route B grant covers the specs' tables only.

## Verification

```sh
cd apps/sync-bridge
node --test test/flip-plan.test.ts                                         # PGlite
SYNC_BRIDGE_TEST_PG_URL=... node --test test/pg/flip.pg.test.ts           # postgres:17 (conformance workflow)
SYNC_BRIDGE_TEST_MONGOD=<mongod 8.0.28> node --test test/rs0/flip.rs0.test.ts
```
