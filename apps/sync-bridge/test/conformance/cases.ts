// The plan §14.2-B case registry (#3018): every case of the full suite
// (docs/migration/zero-loss-plan.md §14.2) mapped to the conformance-tier
// tests that prove it, or marked pending or n/a with a reason.
//
// A test id is the (file, name) pair node:test reports for a top-level test
// of `npm run test:rs0`, `test:pg` or `test:e2e`, the conformance workflow's
// tiers; only those count as coverage. There, rs0 tests prove the Mongo side
// on mongod 8.0.28 rs0, and their Postgres side runs on PGlite unless the test
// takes SYNC_BRIDGE_TEST_PG_URL (the soak does, so the model case runs on
// postgres:18); pg tests run on postgres:18, and e2e tests on both. A
// unit-tier test (`npm run test`: PGlite and fakes, no mongod) is named in a
// pending reason, never as coverage. ./registry.test.ts fails when
// a plan case has no entry, an entry answers no plan case, or a registered
// test id is no longer defined; ./summary.ts turns a run's results into the
// per-case table for the d4-conformance-14-2-b ledger entry.
//
// A plan case may have several entries when only part of it is proven: each
// entry then says which part (`scope`), and the rest stays pending.

import { PORT_STAGES } from "../support/stages.ts";
import type { TestId } from "./list-tests.ts";

export type CaseGroup = "capture-apply" | "reverse" | "fidelity" | "ops" | "model";
export type CaseStatus = "covered" | "pending" | "n/a";

export interface ConformanceCase {
  /** `<group>.<slug>`, stable: the summary and the ledger name cases by it. */
  readonly id: string;
  readonly group: CaseGroup;
  /** The plan's wording of the case: markdown links reduced to their text, no backticks. */
  readonly plan: string;
  readonly status: CaseStatus;
  /** covered: the tests that prove it. pending and n/a: none. */
  readonly tests?: readonly TestId[];
  /** covered, when the plan case is split over entries: the part these tests prove. */
  readonly scope?: string;
  /** pending and n/a: why, what proves part of it today, and what closes it. */
  readonly reason?: string;
}

const rs0 = (file: string, name: string): TestId => ({ file: `test/rs0/${file}.rs0.test.ts`, name });
/** A Postgres-tier test: the shared suites run there under the label "pg". */
const pg = (file: string, name: string): TestId => ({ file: `test/pg/${file}.pg.test.ts`, name: `pg: ${name}` });
const e2e = (file: string, name: string): TestId => ({ file: `test/e2e/${file}.e2e.test.ts`, name });

const WALK = e2e(
  "kill-stages",
  "the walk: kill -9 after every statement of every group's transaction, before and after its COMMIT; complete against a traced dry run",
);
const killAt = (stage: string) => e2e("kill-stages", `kill -9 at ${stage}, then restart: the oracle holds after the kill and at the end`);

export const CASES: readonly ConformanceCase[] = [
  // ----------------------------------------------------- capture and apply
  {
    id: "capture-apply.kill-9-every-stage",
    group: "capture-apply",
    plan: "kill -9 at every stage",
    status: "covered",
    tests: [
      WALK,
      ...PORT_STAGES.map(killAt),
      pg("applier", "a SIGKILL at afterRowsWritten rolls back on disconnect; the group then applies once"),
      pg("applier", "a SIGKILL at beforeCommit rolls back on disconnect; the group then applies once"),
    ],
  },
  {
    id: "capture-apply.ambiguous-commit",
    group: "capture-apply",
    plan: "an ambiguous COMMIT",
    status: "covered",
    tests: [
      e2e(
        "commit-ambiguity",
        "an ambiguous COMMIT that landed (the acknowledgement lost): the run halts, clear-halt resumes after the group, and it counts once",
      ),
      e2e("commit-ambiguity", "an ambiguous COMMIT that never landed (the backend terminated before COMMIT): the group applies once after the clear"),
      pg("applier", "an ambiguous COMMIT that landed: the retry of the same group is a no-op, so it counts exactly once"),
      pg("applier", "an ambiguous COMMIT that never landed: the retry applies the group exactly once"),
      pg("applier", "an ambiguous COMMIT that landed is no fence: the retry and a restarted process both take it as already applied"),
    ],
  },
  {
    id: "capture-apply.failover-direct",
    group: "capture-apply",
    plan: "a compute restart mid-group",
    status: "covered",
    scope:
      "Amendment A1 makes this a primary failover mid-group. These prove the direct-connection half: the bridge's backend terminated after 3 statements of a group, its writer-lock session ended, and the whole postgres:18 server stopped and started under it, mid-group and while it held the lock: it waits out ECONNREFUSED, takes the lock again in process with the next writer epoch, never exits, and the oracle is exact.",
    tests: [
      e2e(
        "commit-ambiguity",
        "a primary failover mid-group on a direct connection (the backend terminated after 3 statements): nothing of the group lands; it applies once",
      ),
      pg(
        "single-writer",
        "a bridge whose lock session is ended (a failover) stops applying, takes the lock again in process and resumes: it never exits",
      ),
      pg("single-writer", "a terminated lock session is noticed at once, and its lock is released with it"),
      e2e(
        "outage",
        "Postgres stopped mid-group, then started: the bridge waits out ECONNREFUSED, takes the writer lock again in process with the next epoch, never exits, and the oracle is exact",
      ),
      e2e(
        "outage",
        "Postgres stopped while the bridge holds the writer lock and nothing is in flight, then started: it waits out ECONNREFUSED, takes the lock again in process with the next epoch, and applies the writes after the restart",
      ),
    ],
  },
  {
    id: "capture-apply.mongod-restart",
    group: "capture-apply",
    plan: "a compute restart mid-group",
    status: "covered",
    scope:
      "The source side: the single-member rs0 mongod restarted while a transaction's group is open in the grouper. The run halts on a server code (never RESEED) with nothing of the open group applied, and one clear-halt resumes from the stored token with no gap and no duplicate.",
    tests: [
      e2e(
        "outage",
        "the rs0 mongod restarted mid-group: the run halts on a server code, never RESEED, with nothing of the open transaction applied; one clear-halt resumes from the stored token with no gap and no duplicate",
      ),
    ],
  },
  {
    id: "capture-apply.failover-pgbouncer",
    group: "capture-apply",
    plan: "a compute restart mid-group",
    status: "pending",
    reason:
      "The same failover through a dedicated primary PgBouncer, which Amendment A1 asks for only if spike S1 adopts one (approved-program.md). Until S1 decides there is nothing to test against; if S1 does not adopt it, this entry becomes n/a.",
  },
  {
    id: "capture-apply.duplicate-delivery",
    group: "capture-apply",
    plan: "duplicate delivery",
    status: "covered",
    tests: [
      e2e("commit-ambiguity", "duplicate delivery: every group delivered twice is a no-op the second time"),
      e2e(
        "commit-ambiguity",
        "a checkpoint rewound to an older history row: the re-delivered groups halt group-regressed and write nothing; restored, it resumes",
      ),
      e2e("commit-ambiguity", "a checkpoint rewound by one row: the re-delivered last group is a no-op and later groups apply once"),
      pg("applier", "the same group applied twice is a no-op: stream_counts, unmapped_events and history stay exactly-once"),
      pg("applier", "a rewound checkpoint: the older groups re-delivered after it halt, the last group is a no-op"),
    ],
  },
  {
    id: "capture-apply.three-updates-per-transaction",
    group: "capture-apply",
    plan: "3 updates per transaction",
    status: "covered",
    tests: [
      WALK,
      rs0("delta", "in one transaction the insert's image is the base, then every update applies in stream order"),
      rs0("grouping", "a 12-event transaction read with batchSize 3 gives exactly 1 group"),
    ],
  },
  {
    id: "capture-apply.insert-then-update-or-delete",
    group: "capture-apply",
    plan: "insert→update and insert→delete",
    status: "covered",
    tests: [WALK, rs0("delta", "in one transaction the insert's image is the base, then every update applies in stream order")],
  },
  {
    id: "capture-apply.batch-8x",
    group: "capture-apply",
    plan: "an 8.x batch",
    status: "covered",
    tests: [
      rs0("grouping", "a 500-document insertMany gives 1 clusterTime group"),
      WALK,
      pg("applier", "distinct groups that share a clusterTime both apply"),
    ],
  },
  {
    id: "capture-apply.large-straddling-transaction",
    group: "capture-apply",
    plan: "a > 16 MB straddling transaction",
    status: "covered",
    scope:
      "An 18 MiB transaction (three 6 MiB inserts) spans at least two oplog entries. With T0 at the first entry, the grouper returns all three events and skips the groups whose max clusterTime is at or before T0.",
    tests: [
      rs0(
        "grouping",
        "T0 straddle: a transaction whose first oplog entry is T0 comes back whole; one with max <= T0 is skipped",
      ),
    ],
  },
  {
    id: "capture-apply.dump-under-load",
    group: "capture-apply",
    plan: "a dump under load",
    status: "covered",
    scope:
      "A mongodump --oplog --gzip under write load on the conformance rs0: every write started after mongodump sits in the archive's oplog window, and the bridge streams from that dump's first oplog ts onto PGlite so raw.docs equals the source with 0 diffs. Needs SYNC_BRIDGE_TEST_MONGO_CONTAINER (e2e) or a host mongodump.",
    tests: [
      e2e(
        "dump-load",
        "a dump under load: writes during mongodump --oplog sit in the oplog window and in the archive",
      ),
      e2e(
        "dump-load",
        "the bridge streams from the dump's first oplog ts and the mirror equals the source with 0 diffs",
      ),
    ],
  },
  {
    id: "capture-apply.dump-under-load-d3",
    group: "capture-apply",
    plan: "a dump under load",
    status: "covered",
    scope:
      "migration-loader seeds typed tables from a dump taken under load while Mongo writes continue; the bridge then streams from the dump's first oplog ts with T0 at the last, and identity.siwenonces equals the source with 0 diffs",
    tests: [
      e2e(
        "dump-load",
        "D3 load under continuing writes: migration-loader seeds typed tables, then the stream converges with 0 diffs",
      ),
    ],
  },
  {
    id: "capture-apply.start-at-timestamp-1-1",
    group: "capture-apply",
    plan: "a start at Timestamp(1,1)",
    status: "covered",
    tests: [
      rs0("preopen", "an archive start of Timestamp(1,1) is before the oplog: RESEED"),
      rs0(
        "fallback",
        "the §7.3 drill: run from Timestamp(1,1) on the real ports exits 3, marks RESEED_REQUIRED and Route C stale, and opens no stream",
      ),
    ],
  },
  {
    id: "capture-apply.missing-images",
    group: "capture-apply",
    plan: "missing images (delta rebuild)",
    status: "covered",
    tests: [
      rs0("grouping", "an update on a collection without images gives image-missing"),
      rs0("delta", "each update shape is rebuilt from the raw.docs base to the source's exact bytes"),
      rs0("delta", "each intermediate image matches the source after the update that produced it"),
      rs0("delta", "a pipeline that moves a field reads as an in-place set; the source check halts instead of writing the old order"),
      rs0("delta", "a raw.docs base whose order is not the source's is never carried forward: the next rebuild halts"),
      rs0("delta", "an update the description cannot reproduce (a padded array set) halts and writes nothing"),
      pg("applier", "a missing post-image is rebuilt from the raw.docs base: _image_source delta, one image_rebuilds row"),
      pg("applier", "image-rebuild-mismatch: a rebuild that differs from the source at the group's clusterTime halts and rolls back"),
    ],
  },
  {
    id: "capture-apply.ddl-events",
    group: "capture-apply",
    plan: "DDL events",
    status: "covered",
    scope:
      "Expanded events applied: a real createIndexes and a collection created inside a transaction are recorded once as metadata (the e2e workload), and drop, rename, dropDatabase and invalidate halt without moving the checkpoint.",
    tests: [pg("applier", "an expanded create is recorded as metadata; a drop halts"), WALK],
  },
  {
    id: "capture-apply.ddl-alerts",
    group: "capture-apply",
    plan: "DDL events",
    status: "covered",
    scope:
      "A flip to Postgres refuses while sync.unmapped_events holds createIndexes, dropIndexes or modify. A create row does not block the flip. A rollback to mongo is not refused for these rows.",
    tests: [
      pg(
        "flip-preflight",
        "an unresolved createIndexes, dropIndexes or modify row blocks a flip to Postgres; a create row and a rollback do not",
      ),
    ],
  },
  {
    id: "capture-apply.ddl-page",
    group: "capture-apply",
    plan: "DDL events",
    status: "covered",
    scope:
      "A real rs0 run pages collection-created once for the collection create, with the namespace and no document. A duplicate group returns an empty ddl list, so the page is not armed again.",
    tests: [
      rs0(
        "fallback",
        "an empty-oplog fallback start just after the live oplog's first entry streams and applies a later write",
      ),
      pg(
        "applier",
        "the same group applied twice is a no-op: stream_counts, unmapped_events and history stay exactly-once",
      ),
    ],
  },
  {
    id: "capture-apply.ddl-index-page",
    group: "capture-apply",
    plan: "DDL events",
    status: "covered",
    scope:
      "A resumed rs0 run pages index-drift once each for createIndexes, dropIndexes and a collMod (modify). A later run with no new index change does not page them again. Issuing that collMod through ops-run stays a founder step.",
    tests: [
      rs0(
        "fallback",
        "a createIndexes, dropIndexes and collMod during a resumed run each page index-drift once",
      ),
    ],
  },
  {
    id: "capture-apply.split-events",
    group: "capture-apply",
    plan: "split events (the 12 MiB spend job)",
    status: "covered",
    tests: [
      rs0("stream", "an event over 16 MiB arrives as fragments and reassembles byte-exact"),
      rs0("stream", "the server accepts the exact watch options, with the split stage last"),
    ],
  },
  {
    id: "capture-apply.update-many-burst",
    group: "capture-apply",
    plan: "a 1.4M updateMany burst",
    status: "covered",
    scope:
      "An rs0 updateMany of N documents (CI default 2_000; SYNC_BRIDGE_UPDATE_MANY_BURST_N for the plan's 1.4M soak) captures N updates, grouping them by the grouper key (lsid, else identical clusterTime — 8.x may emit one group or N, unlike insertMany), crosses getMore, and the stream's operationTime has caught up to the burst. A gap write between two successive bursts keeps their events apart in stream order.",
    tests: [
      rs0("burst", "an updateMany burst of N updates crosses getMore and records capture lag"),
      rs0("burst", "control: a gap write between two updateMany bursts keeps their events apart"),
    ],
  },
  {
    id: "capture-apply.update-many-burst-1-4m",
    group: "capture-apply",
    plan: "a 1.4M updateMany burst",
    status: "pending",
    reason:
      "The plan's 1.4M size (capture+apply lag of 1.4M update events on postgres:17; memory if 8.x packs them into one group over the 100_000-event / 256 MiB caps) is an opt-in soak (SYNC_BRIDGE_UPDATE_MANY_BURST_N=1400000). CI runs N=2_000 so the 30-minute conformance job stays inside budget. Raising the production grouper defaults is a memory-budget call if a soak shows one 1.4M group.",
  },
  {
    id: "capture-apply.global-halt",
    group: "capture-apply",
    plan: "a global halt",
    status: "covered",
    tests: [
      killAt("after-halt-mark"),
      WALK,
      pg("applier", "a TransformError rolls the whole group back"),
      pg("applier", "stream_counts add up across groups in each group's transaction; a halted group adds nothing"),
      e2e(
        "global-halt",
        "a global halt: a document the D2 codec refuses in A stops A and B at group k-1, pages and silences the dead-man; after the contract fix clear-halt resumes both exactly",
      ),
      e2e("global-halt", "control: without the halt (the fixed contract from the start) the global-halt checks fail"),
    ],
  },
  {
    id: "capture-apply.reseed-after-w1",
    group: "capture-apply",
    plan: "RESEED_REQUIRED after W1 has flipped",
    status: "covered",
    scope:
      "After a digest-gated W1 flip of commerce_carts.status, a ChangeStreamHistoryLost mark leaves the store RESEED_REQUIRED; wait-barrier refuses at once; a PG-owned write during that window reverse-mirrors and is not lost; Mongo-owned currency from before the mark stays; Mongo and Postgres end equal. The pre-flip RESEED_REQUIRED path is capture-apply.start-at-timestamp-1-1.",
    tests: [
      rs0(
        "flip",
        "RESEED_REQUIRED after a W1 flip: PG-owned writes survive, wait-barrier refuses, and Mongo and Postgres stay equal",
      ),
    ],
  },
  {
    id: "capture-apply.reseed-after-w1-staging",
    group: "capture-apply",
    plan: "RESEED_REQUIRED after W1 has flipped",
    status: "covered",
    scope:
      "After a digest-gated W1 flip of commerce_carts.status, an in-place per-group re-seed loads Mongo-owned groups into staging tables, fills them from Mongo, swaps in one transaction and returns the store to STREAMING; a PG-owned write during that window survives; Mongo and Postgres end equal. Never promotes over PG-owned tables. The halt and wait-barrier refuse are covered: capture-apply.reseed-after-w1.",
    tests: [
      rs0(
        "reseed-staging",
        "in-place staging re-seed after a W1 flip: PG-owned writes survive, Mongo-owned columns swap, store returns to STREAMING",
      ),
    ],
  },

  // -------------------------------------------------------- reverse mirror
  {
    id: "reverse.out-of-order-commits",
    group: "reverse",
    plan: "out-of-order commits",
    status: "covered",
    tests: [
      pg("reverse-consumer", "out-of-order commits: a lower xid that commits after a batch is consumed by the next"),
      pg("reverse-consumer", "no watermark: a row with a lower seq and xid that appears after a batch is still consumed"),
      pg("reverse-consumer", "LOCK takes no snapshot: a row committed after the lock and before the first SELECT is in the batch"),
      pg("reverse-consumer", "a row enqueued during the batch's Mongo write survives the delete and is consumed next"),
    ],
  },
  {
    id: "reverse.two-workers-one-document",
    group: "reverse",
    plan: "two workers on one document",
    status: "covered",
    tests: [
      pg("reverse-consumer", "a second consumer during a batch is refused as consumer-busy and writes nothing"),
      pg("reverse-halt", "consumer B is busy while A halts; after A marks, B's batch rejects consumer-halted without reading the outbox"),
      pg("reverse-consumer", "three transactions on one document and group are one write; two groups are one combined updateOne"),
    ],
  },
  {
    id: "reverse.link-moving-between-users",
    group: "reverse",
    plan: "a link moving between users",
    status: "covered",
    tests: [
      pg("reverse-consumer", "documents are written in (xid, seq) order: a link moving from A to B writes A first"),
      rs0("reverse-writer", "an email A releases and B takes in later transactions lands: B's E11000 is retried after A's write"),
      rs0("reverse-writer", "at batchSize 1 the move lands through growth: limit 1 refuses B, the batch grows to 2 and writes A, then B (V3)"),
      rs0("reverse-writer", "at maxBatchSize 1 the move stays refused while A has no row in the batch; a batch holding both writes it"),
      pg("reverse-halt", "a unique value whose holder is outside a full batch grows the batch up to maxBatchSize"),
    ],
  },
  {
    id: "reverse.null-null-sparse-collision",
    group: "reverse",
    plan: "a null-null sparse collision",
    status: "covered",
    tests: [
      rs0("reverse-writer", "two explicit null emails under the same index: E11000, value-free, and the rows stay"),
      rs0("reverse-writer", "two users clearing email under a sparse unique index are both $unset, with no E11000"),
      pg("reverse-consumer", "a NULL email not listed in _null_present is $unset; an explicit null is $set null"),
    ],
  },
  {
    id: "reverse.two-users-clearing-email",
    group: "reverse",
    plan: "two users clearing email (→ $unset)",
    status: "covered",
    tests: [
      rs0("reverse-writer", "two users clearing email under a sparse unique index are both $unset, with no E11000"),
      pg("reverse-consumer", "a NULL email not listed in _null_present is $unset; an explicit null is $set null"),
    ],
  },
  {
    id: "reverse.echo-race-detector",
    group: "reverse",
    plan: "an echo race (V1, V2 before V1's echo → no false stray)",
    status: "covered",
    scope:
      "The write ledger and the stray-write detector on postgres:18 (#3016 V4a, V5a), with the consumer's projected writes recorded write-ahead and synthetic forward events whose post-images the real keyed hasher matches: V1's echo marks only V1 and V2's marks V2, neither event is a stray, and no write is left lost, for updates and for whole-document replaces.",
    tests: [
      pg("reverse-echo", "the echo race: V1 then V2 before V1's echo; V1's echo marks only V1, V2's marks V2, nothing is left"),
      pg("reverse-stray", "an echo is never a stray: the echo race (V1, V2 before V1's echo), an upsert, a delete and a Mongo-owned update"),
      pg("reverse-stray", "Route B whole-store mode: any write the mirror did not produce is a stray, an identical rewrite included"),
    ],
  },
  {
    id: "reverse.echo-race",
    group: "reverse",
    plan: "an echo race (V1, V2 before V1's echo → no false stray)",
    status: "covered",
    scope:
      "End to end on rs0 (#3016 V4+V5b): the reverse consumer records two status writes on a split cart before either echo, then the forward run's OwnedEventSink matches the real change events in order; each echo marks its own intent and sync.stray_writes stays empty.",
    tests: [
      rs0(
        "flip",
        "the echo race: V1 then V2 before V1's echo; the consumer writes both, then the forward sink marks each and records no stray",
      ),
    ],
  },
  {
    id: "reverse.stray-script-write-detector",
    group: "reverse",
    plan: "a stray script write on a split users document",
    status: "covered",
    scope:
      "The stray-write detector on postgres:18 (#3016 V5a) with a synthetic forward event: a script's update of PG-owned paths on a split document is recorded in sync.stray_writes value-free (an HMAC of the key, the token and the path names) and pages reverse.stray-write exactly once; a field named by a value is stored as $undeclared; Route B flags any write the mirror did not make.",
    tests: [
      pg("reverse-stray", "a stray script write on a PG-owned path of a split document is recorded value-free and pages exactly once"),
      pg("reverse-stray", "Route B whole-store mode: any write the mirror did not produce is a stray, an identical rewrite included"),
    ],
  },
  {
    id: "reverse.stray-script-write",
    group: "reverse",
    plan: "a stray script write on a split users document",
    status: "covered",
    scope:
      "The forward run's OwnedEventSink on postgres:18 (#3016 V5b): a forward-applied update of a Postgres-owned path with no reverse write is recorded in sync.stray_writes and pages reverse.stray-write once; a matching reverse write is an echo and records no stray; the clear-halt probe rolls a stray row back with the group. The consumer's two writes racing their echoes on rs0 is reverse.echo-race.",
    tests: [
      pg(
        "stray-forward",
        "a forward-applied update of a Postgres-owned path with no reverse write is recorded and paged once",
      ),
      pg("stray-forward", "a matching reverse write is an echo and records no stray"),
      pg("stray-forward", "the clear-halt probe rolls the stray row back"),
    ],
  },
  {
    id: "reverse.fence-db-wide-grant",
    group: "reverse",
    plan: "a fence against a db-wide grant",
    status: "covered",
    scope:
      "Auth-enabled rs0 (#3015 / #3018; SYNC_BRIDGE_TEST_MONGOD with --auth or SYNC_BRIDGE_TEST_AUTH_MONGO_URI): the grants census flags a database-wide write privilege (`privilege:db-wide-write`) and clears when every custom role is collection-scoped; a reverse consumer write through a role scoped to another collection halts as Unauthorized (13), keeps the outbox and pages once. G6's full role-plan suite remains outside the conformance tiers (`npm run test:g6-rs0`). The stray-write detector is reverse.stray-script-write.",
    tests: [
      rs0(
        "reverse-fence",
        "the grants census flags a db-wide write grant and passes when every custom role is collection-scoped",
      ),
      rs0(
        "reverse-fence",
        "a reverse write outside bridge_reverse's collection scope halts as Unauthorized (13) on the auth-enabled rs0",
      ),
      rs0("reverse-halt", "an Unauthorized write (13) to a collection outside the role's scope halts as rejection"),
    ],
  },
  {
    id: "reverse.cdc-restart-at-t-rb",
    group: "reverse",
    plan: "a CDC restart at T_rb",
    status: "covered",
    scope:
      "The rollback planner (#3016 V6c) records T_rb under the checkpoint row lock in the transaction that hands the group back to Mongo; on rs0, groups after T_rb rolled back before COMMIT (the applier halting on a hook, as a SIGKILL leaves them) and a restart from the stored checkpoint apply the post-T_rb write once and never the event at or before T_rb, and Mongo and Postgres end equal. The SIGKILL walk itself around a flip back at T_rb runs on postgres:18.",
    tests: [
      rs0(
        "rollback",
        "a CDC restart at T_rb: crashes before COMMIT of the first group after T_rb, then restarts from the stored checkpoint, apply only post-T_rb events and lose none",
      ),
      pg(
        "applier-ownership",
        "kill -9 at every stage of every group around a flip back at T_rb applies nothing at or before T_rb and loses nothing after it",
      ),
    ],
  },
  {
    id: "reverse.identity-null-with-money-in-flight",
    group: "reverse",
    plan: "a PG-owned identity null set while a Mongo money event on the same user is in flight → presence preserved and exactly one reverse write",
    status: "covered",
    scope:
      "End to end on rs0 (#3016): a split commerce_carts document with status PG-owned (identity analog) and currency Mongo-owned (money analog). An explicit null is recorded in _null_present while a currency update sits unapplied; the consumer writes the null once; the forward run then applies the money field and keeps the null presence. Parts also covered: a NULL not in _null_present is $unset (pg reverse-consumer), a partial write leaves Mongo-owned fields (reverse-writer.rs0), a forward-applied write enqueues nothing (pg reverse-enqueue).",
    tests: [
      rs0(
        "flip",
        "a PG-owned identity null while a Mongo money event is in flight: presence is kept and the consumer writes once",
      ),
    ],
  },

  // -------------------------------------------------------------- fidelity
  {
    id: "fidelity.raw-bson-fixtures",
    group: "fidelity",
    plan: "raw-BSON fixtures",
    status: "covered",
    // The corpus's own completeness check needs no engine, so it is not
    // coverage: it fails the rs0 tier on its own if the corpus loses a type.
    tests: [
      rs0("fidelity", "raw path: every corpus document reaches raw.docs as the bytes written, which are the bytes mongod stores"),
      rs0("fidelity", "typed path: each corpus entry is exact through _extra_ejson or _extra_bson, or halts with the code the corpus names"),
      rs0(
        "fidelity",
        "delta rebuild: an update of each corpus document without a post-image is rebuilt, verified and stored as the source's bytes",
      ),
      rs0("stream", "byte-exact: a document inserted from a Map with keys b, 2, 1 arrives as the stored bytes"),
    ],
  },
  {
    id: "fidelity.pg-native-timestamps-objectids",
    group: "fidelity",
    plan: "PG-native µs timestamps and new ObjectIds → mirror → compare = 0",
    status: "covered",
    scope:
      "The reverse codec truncates PG-native µs timestamptz cells toward -infinity (date_trunc) before toMongo, and a PG-native INSERT whose id is newObjectId() reverses as a BSON ObjectId with that timestamp prefix. Exact compare = 0 stays pending (#3017).",
    tests: [
      pg(
        "reverse-read-rows",
        "a PG-native ObjectId and a leftover-µs timestamptz reverse through toMongoCodec",
      ),
    ],
  },
  {
    id: "fidelity.pg-native-compare",
    group: "fidelity",
    plan: "PG-native µs timestamps and new ObjectIds → mirror → compare = 0",
    status: "pending",
    reason:
      "The reverse codec and ObjectId mint are covered: fidelity.pg-native-timestamps-objectids. Exact compare = 0 needs the nightly compare (#3017). Unit-tier leftover-µs (including a negative remainder) and newObjectId cases live in reverse-consumer.test.ts; D1 Date columns are timestamptz(3), so leftover microseconds are proven on in-memory ReadRows, not a binder write.",
  },

  // ------------------------------------------------------------------- ops
  {
    id: "ops.sigstop-page",
    group: "ops",
    plan: "SIGSTOP → page within 10 min",
    status: "covered",
    scope:
      "The bridge side of the plan §7.5 drill with every time divided by 30, against a loopback HTTPS dead-man and pager stub whose test CA the child trusts (certificates checked): SIGSTOP pages within 20 s (10 min) with no ping while stopped, SIGCONT resumes the pings, and a halt pages value-free and silences the dead-man.",
    tests: [
      e2e(
        "deadman-drill",
        "the dead-man drill: SIGSTOP pages within the scaled 10 minutes, SIGCONT resumes the pings, a halt pages value-free and stays silent",
      ),
      e2e("deadman-drill", "control: a stop that leaves the dead-man beating fails the drill"),
      e2e("deadman-drill", "the stub's certificate is checked: a child that does not trust its CA never reaches it and reports the failed ping"),
    ],
  },
  {
    id: "ops.sigstop-page-provider",
    group: "ops",
    plan: "SIGSTOP → page within 10 min",
    status: "pending",
    reason:
      "The real-time drill on the chosen dead-man provider, with its period plus grace set to page within 10 minutes and phone escalation, done by the G8 person and recorded as a drill ledger entry (plan G8, §7.5). The provider and the paging route are Railway steps outside this workspace (README, Out of scope). The in-process gate is covered too: the dead-man stays silent behind a backlog over 60 s (lag.rs0).",
  },
  {
    id: "ops.reseed-runbooks",
    group: "ops",
    plan: "the re-seed runbooks end to end",
    status: "covered",
    scope:
      "Pre-flip re-seed automation on a new target: load archive bounds, stream from the archive start, exact verify with 0 diffs; the Hyperdrive switch stays PENDING for the founder (never called from this workspace). Trigger covered: the §7.3 drill marks RESEED_REQUIRED and opens no stream (fallback.rs0). Post-flip staging path: capture-apply.reseed-after-w1-staging.",
    tests: [
      rs0(
        "reseed-runbook",
        "re-seed runbook: load, stream and exact verify on a new target; Hyperdrive switch stays PENDING",
      ),
    ],
  },
  {
    id: "ops.canary-manifest",
    group: "ops",
    plan: "canary manifest matched",
    status: "covered",
    scope:
      "The withheld-event hook: one planted sync_canary event per mode is held back (insert missing-in-target, update v stays 0, delete extra-in-target), a control write still applies, and a withheld-only group still checkpoints (canary.rs0). Unit-tier plan loading is canary-withhold.test.ts.",
    tests: [
      rs0(
        "canary",
        "the withheld-event hook holds back one sync_canary event per mode; a control write still applies",
      ),
    ],
  },
  {
    id: "ops.canary-manifest-nightly",
    group: "ops",
    plan: "canary manifest matched",
    status: "pending",
    reason:
      "Planting canaries and matching the nightly compare's diff set to the signed manifest are #3017 (founder 3017-F-canary). The withheld-event hook is covered: ops.canary-manifest. The plant/revert CLI is not in this workspace (the compare image excludes mongodb).",
  },

  // ------------------------------------------------------------ model test
  {
    id: "model.seeded-randomized-mix",
    group: "model",
    plan: "a seeded randomized mix of transactions, bulk writes and failures",
    status: "covered",
    tests: [
      rs0("soak", "a 40 s kill-and-resume soak: at least 3 kills, every kill restarted, and the mirror equals the source with 0 diffs"),
      rs0("soak", "the soak's oracle is not vacuous: a tampered raw.docs byte, a dropped raw.docs row and a dropped typed row FAIL"),
    ],
  },
];