// The one-transaction applier (#3020 S2 and S4; plan section 7.1).
//
// A group is one source transaction (or one clusterTime) already folded per
// document by foldTransaction. It is applied in ONE Postgres transaction:
//   1. the WAL insert position before any write (checkpoint_history.lsn_before);
//   2. the group's place in the stream, read under the checkpoint row's lock
//      (#3018): the last committed group again is a no-op that writes
//      nothing, and a group older than the last committed one halts
//      (group-regressed) rather than replay;
//   3. per document: the clusterTime regression guard on raw.docs, then the
//      disposed post-image into raw.docs and its typed rows, or the delete
//      and its delete_log entry. A missing post-image is rebuilt from its
//      base and update descriptions (./delta-rebuild.ts), checked byte for
//      byte against the source's document at the group's clusterTime
//      (../capture/image-read.ts), written with _image_source 'delta' and
//      recorded in sync.image_rebuilds;
//   4. the group's other expanded events as metadata rows, listed on the
//      outcome so a page can fire once for that commit (a duplicate group
//      lists none);
//   5. the group's stream counts into sync.stream_counts;
//   6. the resume token into sync.checkpoint, refused unless STREAMING (and,
//      once the fence is armed, unless the writer epoch is the one this
//      process claimed and the stored token is the one it last saw), and one
//      checkpoint_history row.
// Any failure rolls the whole group back and surfaces as a HaltError: there
// is no per-row skip, and a halt never moves the checkpoint.
//
// Field-group ownership (#3016 F1, #3014; plan §7.1 and §8.1). With the
// `ownership` option, step 3 is preceded by one read of sync.ownership and
// sync.forward_pause for the group's namespaces, and a document of a
// namespace with a withheld group (PG-owned, paused, or flipped back at a
// T_rb not yet passed) is written only in the groups forward apply owns; when
// every group is withheld, no typed row is written and raw.docs is left as it
// was, but for deletes (./ownership.ts). The owned-event sink, when given,
// then hears each of those events in the same transaction. Without the option
// nothing of this runs; with it and no ownership rows, the writes are the
// same.
//
// The single-writer fences (#3020, #3012). main() takes the writer lock
// (../state/writer-lock.ts), whose acquisition claims writer_epoch + 1 on the
// lock's own session, then reads the checkpoint and arms the fences with
// resumeFrom(token, epoch). From then on a group commits only
//
// - while sync.checkpoint.writer_epoch is still the epoch this process
//   claimed (writer-epoch-fenced otherwise): once another process has claimed
//   the lock, this one cannot commit, even when the holder has committed
//   nothing yet;
// - on top of the checkpoint this process last saw (checkpoint-fenced
//   otherwise): the one it resumed from, then the one each of its groups
//   left. After a group that was already applied, the token it last saw is
//   the stored one as read under the row lock (after a rewound checkpoint
//   that is not the group's own token).
//
// Both are checked under the checkpoint row's lock before any write, the
// epoch first, and again by the checkpoint UPDATE's compare-and-set. A claim
// is an UPDATE of the same row, so it waits for an apply transaction that
// already holds the row lock: commits of two epochs never interleave, and the
// new holder, which reads the checkpoint after its claim, resumes on top of
// the old one's last commit.

import { createHash } from "node:crypto";

import { toPg } from "../../../../packages/data-model/src/index.ts";
import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import type { BridgeChange, BridgeFoldResult } from "../capture/fold.ts";
import type { OpCount } from "../capture/grouper.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../sql/client.ts";
import { StoreError, tsToInt64 } from "../state/store.ts";
import { EPOCH_FENCED, FENCED } from "../state/writer-lock.ts";
import { createBinder, HaltError, type ImageSource, type WriteScope } from "./bind.ts";
import { RebuildError, rebuildImage } from "./delta-rebuild.ts";
import {
  changedOf,
  checkSplitWrite,
  createForwardOwner,
  descriptionFields,
  imageFields,
  withheldFields,
  type Forward,
  type ForwardOwnership,
  type GroupOwnership,
} from "./ownership.ts";
import { haltOf, type NsResolution, type TransformRegistry } from "./transform-registry.ts";

export { HaltError };

export interface ApplyGroup {
  /** The group's commit clusterTime: every event of a transaction shares it. */
  readonly maxClusterTime: OplogTs;
  /** The resume token after the group's last event, as raw BSON. */
  readonly resumeToken: Uint8Array;
  readonly results: readonly BridgeFoldResult[];
  /** The group's events that change no document (create, drop, rename, ...). */
  readonly expanded: readonly {
    readonly operationType: string;
    readonly ns: string | null;
  }[];
  /** The group's CRUD events per (ns, op) before the fold; added to sync.stream_counts. */
  readonly opCounts?: readonly OpCount[];
  /**
   * The group's CRUD events before the fold, in stream order. Only the
   * owned-event sink reads them (each update's updateDescription); without
   * them it hears one event per folded document.
   */
  readonly changes?: readonly BridgeChange[];
}

/**
 * Reads a document as the source held it at a cluster time, read-only
 * (../capture/image-read.ts). Resolves to the document's raw bytes, or null
 * when no document matched; rejects on any failure.
 */
export interface SourceImageReader {
  read(ns: string, documentKey: Uint8Array, at: OplogTs): Promise<Uint8Array | null>;
}

/** Test-only fault injection points; production never passes them. */
export interface ApplierHooks {
  afterRowsWritten?(): Promise<void>;
  beforeCommit?(): Promise<void>;
}

export interface ApplyOutcome {
  /** The checkpoint_history row the group committed. */
  readonly seq: bigint;
  readonly upserts: number;
  readonly deletes: number;
  /** Documents of exclude-ephemeral collections, written nowhere. */
  readonly excluded: number;
  /**
   * Documents of namespaces whose every field group is withheld (PG-owned or
   * paused): no typed row, and raw.docs left as it was (plan §7.2), except
   * that a delete erases the document from raw.docs and logs it.
   */
  readonly frozen: number;
  /** The namespaces with a rebuilt post-image, sorted and distinct. */
  readonly rebuilt: readonly string[];
  /**
   * The expanded events this commit recorded, in stream order: namespace and
   * operation type only. Empty when the group was already applied, so a page
   * fired from this list happens once per event and not again on a replay.
   */
  readonly ddl: readonly { readonly operationType: string; readonly ns: string | null }[];
}

export interface Applier {
  apply(group: ApplyGroup): Promise<ApplyOutcome>;
  /**
   * Arms the single-writer fences at `token`, the checkpoint this process
   * resumed from (null before the first group), and `epoch`, the writer epoch
   * its lock acquisition claimed. Until it is called, the applier commits on
   * top of any checkpoint and epoch, as the clear-halt probe (always rolled
   * back) and the tests that build an applier directly need.
   */
  resumeFrom(token: Uint8Array | null, epoch: bigint): void;
}

/**
 * Expanded events that end or replace a namespace the bridge mirrors. Until
 * S4 decides the policy, they stop the stream before anything is written.
 */
const HALTING = new Set(["drop", "rename", "dropDatabase", "invalidate"]);

/** A HaltError for anything raised while applying, value-free. */
function haltFrom(error: unknown, ns: string | null): HaltError {
  if (error instanceof HaltError) return error;
  if (error instanceof SqlError) return new HaltError("sql-error", ns, error.sqlState);
  if (error instanceof StoreError) return new HaltError(error.code, ns);
  return haltOf(error, ns, "apply-failed");
}

const sha256 = (bytes: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.compare(a, b) === 0;
}

/** Equal tokens, with null (no group committed yet) equal only to null. */
function sameToken(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a === null || b === null ? a === b : sameBytes(a, b);
}

/** The fences once armed: the epoch this process claimed and the checkpoint token it last saw; undefined while unarmed. */
type Fence = { readonly epoch: bigint; readonly token: Uint8Array | null } | undefined;

/**
 * Where a group stands against the last committed one (#3018), read under the
 * checkpoint row's lock, so no other writer can move it until this
 * transaction ends:
 *
 * - `duplicate`: its resume token is the stored checkpoint token or the last
 *   checkpoint_history row's token (normally the same bytes). The group
 *   committed already: a retry after a COMMIT whose outcome was unknown, or a
 *   stream that delivered it again. Applying it again would add its
 *   stream_counts, unmapped_events and history row a second time. `stored`
 *   is the checkpoint token as read here, which the fence then expects.
 * - a HaltError `writer-epoch-fenced` (armed fence only, checked first, right
 *   after the row is found): the stored writer epoch is not the one this
 *   process claimed, so another process has taken the lock since. Nothing
 *   else about the row is this process's to report: not a duplicate, not a
 *   state, not a regression.
 * - a HaltError `checkpoint-fenced` (armed fence only): the stored token is
 *   not the one this process last saw, so another process committed since.
 *   It comes before the regression check: a process that lost the race must
 *   report the fence, never a regression main() would mark the store HALTED
 *   for, because the store is the lock holder's.
 * - a HaltError `group-regressed`: its clusterTime is below the last
 *   committed group's, so the stream is behind the checkpoint (a rewound or
 *   replaced token). It is never replayed silently, even when it touches no
 *   document a newer group touched.
 * - `new`: anything else. An equal clusterTime with another token is a new
 *   group: the grouper closes distinct groups at one clusterTime (an expanded
 *   event is a group of its own), so equality alone proves nothing.
 *
 * A store that is not STREAMING refuses here, before any write, as the
 * checkpoint UPDATE would refuse after them.
 */
async function placeOf(
  tx: SqlQueryable,
  token: Uint8Array,
  clusterTime: bigint,
  fence: Fence,
): Promise<
  { readonly kind: "new" } | { readonly kind: "duplicate"; readonly seq: bigint; readonly stored: Uint8Array | null }
> {
  const { rows } = await tx.query<{
    state: string;
    writer_epoch: bigint;
    resume_token: Uint8Array | null;
    last_seq: bigint | null;
    last_ct: bigint | null;
    last_token: Uint8Array | null;
  }>(
    `SELECT c.state, c.writer_epoch, c.resume_token, c.last_seq,
            h.group_max_cluster_time AS last_ct, h.resume_token AS last_token
     FROM sync.checkpoint c
     LEFT JOIN LATERAL (
       SELECT group_max_cluster_time, resume_token FROM sync.checkpoint_history
       ORDER BY seq DESC LIMIT 1
     ) h ON true
     WHERE c.id = 1
     FOR UPDATE OF c`,
  );
  const row = rows[0];
  if (row === undefined) throw new HaltError("checkpoint-missing", null);
  if (fence !== undefined && row.writer_epoch !== fence.epoch) throw new HaltError(EPOCH_FENCED, null);
  if (row.state !== "STREAMING") throw new HaltError("checkpoint-not-streaming", null);
  const stored = row.resume_token;
  const last = row.last_token;
  if ((stored !== null && sameBytes(stored, token)) || (last !== null && sameBytes(last, token))) {
    if (row.last_seq === null) throw new HaltError("checkpoint-missing", null);
    return { kind: "duplicate", seq: row.last_seq, stored: stored === null ? null : new Uint8Array(stored) };
  }
  if (fence !== undefined && !sameToken(stored, fence.token)) throw new HaltError(FENCED, null);
  if (row.last_ct !== null && clusterTime < row.last_ct) throw new HaltError("group-regressed", null);
  return { kind: "new" };
}

export function createApplier(deps: {
  readonly sql: SqlClient;
  readonly registry: TransformRegistry;
  /**
   * The source check of every rebuilt post-image. Without it a rebuild
   * cannot be proven exact, so every group that needs one halts.
   */
  readonly images?: SourceImageReader;
  readonly hooks?: ApplierHooks;
  /**
   * Field-group ownership: one split spec per namespace, checked against the
   * registry here (a HaltError coded ownership-spec-* otherwise), and the
   * owned-event sink. Absent, sync.ownership is never read.
   */
  readonly ownership?: ForwardOwnership;
}): Applier {
  const { sql, registry, images, hooks } = deps;
  const binder = createBinder();
  const owner =
    deps.ownership === undefined ? null : createForwardOwner(deps.ownership, (ns) => registry.resolve(ns));
  /** The fences: unarmed until resumeFrom(); then the claimed epoch and the checkpoint this process last saw. */
  let fence: Fence;

  /** The source post-image disposed into raw.docs and, when contracted, its typed rows. */
  async function writeImage(
    tx: SqlQueryable,
    ns: string,
    target: Exclude<NsResolution, "excluded">,
    documentKey: Uint8Array,
    postImage: Uint8Array,
    clusterTime: bigint,
    token: Uint8Array,
    imageSource: ImageSource,
    forward: Forward,
  ): Promise<void> {
    const doc = registry.dispose(ns, postImage);
    await tx.query(
      `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
       VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)
       ON CONFLICT (ns, id) DO UPDATE SET
         doc = EXCLUDED.doc,
         cluster_time = EXCLUDED.cluster_time,
         token = EXCLUDED.token,
         sha256 = EXCLUDED.sha256`,
      [ns, documentKey, doc, clusterTime, token, sha256(doc)],
    );
    if (target !== "raw-only") {
      const rows = toPg(target.model, doc);
      let scope: WriteScope | undefined;
      if (forward.kind === "split") {
        await checkSplitWrite(tx, binder, forward.spec, forward.withheld, rows, documentKey);
        scope = owner!.scopeOf(forward.spec, forward.withheld);
      }
      await binder.writeRows(tx, ns, target, rows, clusterTime, imageSource, scope);
    }
  }

  /**
   * The source post-image a missing one is rebuilt to (plan §7.1). The base
   * is the group's own earlier post-image when it has one, else the raw.docs
   * row as it stood before this group, which is the source image only when no
   * register disposes the namespace.
   */
  function rebuiltImage(
    ns: string,
    result: Extract<BridgeFoldResult, { kind: "image-missing" }>,
    stored: { readonly doc: Uint8Array; readonly clusterTime: bigint } | undefined,
    clusterTime: bigint,
  ): Uint8Array {
    const rebuild = result.rebuild;
    if (rebuild === undefined || rebuild === null) throw new HaltError("image-missing", ns);
    let base = rebuild.base;
    if (base === null) {
      // A row at this group's own clusterTime may already hold this
      // clusterTime's changes (another group at the same clusterTime, or a
      // row written outside the stream): applying the deltas to it could
      // apply them twice, so it is never a base.
      if (stored === undefined || stored.clusterTime === clusterTime) {
        throw new HaltError("image-rebuild-base-missing", ns);
      }
      // raw.docs holds applyDisposition's output, not the source.
      if (registry.disposes?.(ns) !== false) throw new HaltError("image-rebuild-disposed", ns);
      base = stored.doc;
    }
    try {
      return rebuildImage(base, rebuild.deltas);
    } catch (error) {
      if (error instanceof RebuildError) throw new HaltError(error.code, ns);
      throw error;
    }
  }

  /**
   * Proves a rebuilt image exact: the source's document at the group's
   * commit clusterTime must have the same bytes. A rebuild can be wrong in a
   * way no description shows (a pipeline that moves a field reads as an
   * in-place set), so a mismatch halts rather than writing the rebuild, and
   * a read that fails, or finds no document, halts because nothing proves
   * the image.
   */
  async function verifyRebuilt(ns: string, documentKey: Uint8Array, image: Uint8Array, at: OplogTs): Promise<void> {
    if (images === undefined) throw new HaltError("image-rebuild-unverified", ns);
    let source: Uint8Array | null;
    try {
      source = await images.read(ns, documentKey, at);
    } catch {
      // The driver's message can quote a value; the code is enough.
      throw new HaltError("image-rebuild-unverified", ns);
    }
    if (source === null) throw new HaltError("image-rebuild-unverified", ns);
    if (!sameBytes(source, image)) throw new HaltError("image-rebuild-mismatch", ns);
  }

  /** Deletes the document from raw.docs and logs the delete. */
  async function eraseRaw(tx: SqlQueryable, ns: string, documentKey: Uint8Array, clusterTime: bigint): Promise<void> {
    await tx.query("DELETE FROM raw.docs WHERE ns = $1::text AND id = $2::bytea", [ns, documentKey]);
    await tx.query(
      `INSERT INTO sync.delete_log (ns, id, cluster_time)
       VALUES ($1::text, $2::bytea, $3::bigint) ON CONFLICT DO NOTHING`,
      [ns, documentKey, clusterTime],
    );
  }

  /** Applies one folded document; returns how it was counted. */
  async function applyResult(
    tx: SqlQueryable,
    result: BridgeFoldResult,
    at: OplogTs,
    clusterTime: bigint,
    token: Uint8Array,
    owned: GroupOwnership | null,
  ): Promise<"upsert" | "rebuilt" | "delete" | "excluded" | "frozen"> {
    const { ns, documentKey } = result;
    const target = registry.resolve(ns);
    if (target === "excluded") return "excluded";
    const forward = owned?.of(ns) ?? { kind: "all" };

    // Only a rebuild reads the stored image back; every other result locks
    // the row and reads its time.
    const prior = await tx.query<{ cluster_time: bigint; doc?: Uint8Array }>(
      result.kind === "image-missing"
        ? "SELECT cluster_time, doc FROM raw.docs WHERE ns = $1::text AND id = $2::bytea FOR UPDATE"
        : "SELECT cluster_time FROM raw.docs WHERE ns = $1::text AND id = $2::bytea FOR UPDATE",
      [ns, documentKey],
    );
    const seen = prior.rows[0]?.cluster_time;
    // An equal clusterTime is another group at the same clusterTime (the same
    // group again never gets here: placeOf makes it a no-op); only an older
    // one is a regression.
    if (seen !== undefined && seen > clusterTime) {
      throw new HaltError("src-ts-regressed", ns);
    }

    // Every group withheld: no typed row is written and nothing needs the
    // image. A delete still erases the document from raw.docs and logs it
    // (plan §11.2, raw.docs erasure "Delete events + scan"): it cannot make
    // raw.docs a stale rebuild base, and a missing base halts.
    if (forward.kind === "frozen") {
      if (result.kind === "delete") await eraseRaw(tx, ns, documentKey, clusterTime);
      return "frozen";
    }

    switch (result.kind) {
      case "image-missing": {
        const row = prior.rows[0];
        const stored =
          row?.doc === undefined ? undefined : { doc: new Uint8Array(row.doc), clusterTime: row.cluster_time };
        const image = rebuiltImage(ns, result, stored, clusterTime);
        await verifyRebuilt(ns, documentKey, image, at);
        await writeImage(tx, ns, target, documentKey, image, clusterTime, token, "delta", forward);
        await tx.query(
          `INSERT INTO sync.image_rebuilds (ns, id, cluster_time)
           VALUES ($1::text, $2::bytea, $3::bigint) ON CONFLICT DO NOTHING`,
          [ns, documentKey, clusterTime],
        );
        return "rebuilt";
      }
      case "upsert": {
        await writeImage(tx, ns, target, documentKey, result.postImage, clusterTime, token, "post-image", forward);
        return "upsert";
      }
      case "delete": {
        if (forward.kind === "split") {
          // Deleting the row would delete the PG-owned groups; keeping it
          // keeps the Mongo-owned ones. Only an already-gone row applies,
          // and the owned groups' child rows go with it (D1 has no foreign
          // keys to take them).
          if (await binder.rowExists(tx, ns, forward.spec.target, documentKey)) {
            throw new HaltError("owned-group-delete", ns);
          }
          const { children } = owner!.scopeOf(forward.spec, forward.withheld);
          await binder.deleteChildRows(tx, ns, forward.spec.target, documentKey, children);
        } else if (target !== "raw-only") {
          await binder.deleteRows(tx, ns, target, documentKey);
        }
        await eraseRaw(tx, ns, documentKey, clusterTime);
        return "delete";
      }
    }
  }

  /** The withheld fields one change, or one folded document, changed. */
  async function ownedFields(
    tx: SqlQueryable,
    ns: string,
    forward: Exclude<Forward, { kind: "all" }>,
    change: {
      readonly op: string;
      readonly postImage: Uint8Array | null;
      readonly descriptions: readonly Uint8Array[] | null;
    },
  ): Promise<string[]> {
    const { spec, withheld } = forward;
    if (change.op === "delete") return withheldFields(spec, withheld);
    if (change.descriptions !== null) {
      const names: string[] = [];
      for (const description of change.descriptions) {
        const found = descriptionFields(spec, withheld, description);
        // A description that cannot be read changed anything.
        if (found === null) return withheldFields(spec, withheld);
        names.push(...found);
      }
      return names;
    }
    if (change.postImage === null) return withheldFields(spec, withheld);
    const rows = toPg(spec.target.model, registry.dispose(ns, change.postImage));
    return imageFields(tx, binder, spec, withheld, rows);
  }

  /** Hands every event on a namespace with a withheld group to the sink, in stream order. */
  async function recordOwned(
    tx: SqlQueryable,
    group: ApplyGroup,
    owned: GroupOwnership,
    clusterTime: bigint,
    token: Uint8Array,
  ): Promise<void> {
    const sink = owner!.sink!;
    const events =
      group.changes?.map((change) => ({
        ns: change.ns,
        documentKey: change.documentKey,
        op: change.op as BridgeChange["op"] | null,
        postImage: change.postImage,
        descriptions:
          change.op === "update" && change.updateDescription !== null ? [change.updateDescription] : null,
      })) ??
      group.results.map((result) => ({
        ns: result.ns,
        documentKey: result.documentKey,
        op:
          result.kind === "delete" ? ("delete" as const) : result.kind === "image-missing" ? ("update" as const) : null,
        postImage: result.kind === "upsert" ? result.postImage : null,
        descriptions: result.kind === "image-missing" ? (result.rebuild?.deltas ?? null) : null,
      }));
    for (const event of events) {
      const forward = owned.of(event.ns);
      if (forward.kind === "all") continue;
      try {
        const fields = await ownedFields(tx, event.ns, forward, { ...event, op: event.op ?? "upsert" });
        await sink.record(tx, {
          ns: event.ns,
          documentKey: new Uint8Array(event.documentKey),
          op: event.op,
          token: new Uint8Array(token),
          clusterTime,
          postImage: event.postImage === null ? null : new Uint8Array(event.postImage),
          ...changedOf(forward.spec, fields),
        });
      } catch (error) {
        throw haltFrom(error, event.ns);
      }
    }
  }

  return {
    resumeFrom(token, epoch) {
      fence = { epoch, token: token === null ? null : new Uint8Array(token) };
      owner?.reset();
    },

    async apply(group) {
      for (const event of group.expanded) {
        if (HALTING.has(event.operationType)) {
          throw new HaltError("expanded-halt", event.ns);
        }
      }
      let clusterTime: bigint;
      try {
        clusterTime = tsToInt64(group.maxClusterTime);
      } catch (error) {
        throw haltFrom(error, null);
      }
      const token = group.resumeToken;
      const armed = fence;
      /** The checkpoint token once this transaction commits: the group's, or the stored one for a duplicate. */
      let checkpointAfter: Uint8Array | null = token;

      try {
        const outcome = await sql.transaction(async (tx) => {
          const before = await tx.query<{ lsn: string }>(
            "SELECT pg_current_wal_insert_lsn()::text AS lsn",
          );
          const lsn = before.rows[0]!.lsn;

          const place = await placeOf(tx, token, clusterTime, armed);
          if (place.kind === "duplicate") {
            checkpointAfter = place.stored;
            return { seq: place.seq, upserts: 0, deletes: 0, excluded: 0, frozen: 0, rebuilt: [], ddl: [] };
          }

          const owned =
            owner === null || group.results.length === 0
              ? null
              : await owner.read(tx, [...new Set(group.results.map((result) => result.ns))], clusterTime);

          const counts = { upsert: 0, delete: 0, excluded: 0, frozen: 0 };
          const rebuilt = new Set<string>();
          for (const result of group.results) {
            try {
              const counted = await applyResult(tx, result, group.maxClusterTime, clusterTime, token, owned);
              if (counted === "rebuilt") {
                counts.upsert += 1;
                rebuilt.add(result.ns);
              } else {
                counts[counted] += 1;
              }
            } catch (error) {
              throw haltFrom(error, result.ns);
            }
          }
          if (owned !== null && owner!.sink !== undefined) await recordOwned(tx, group, owned, clusterTime, token);
          const ddl: { operationType: string; ns: string | null }[] = [];
          for (const event of group.expanded) {
            // Interim: S4 owns the final policy for each event type.
            await tx.query(
              `INSERT INTO sync.unmapped_events (ns, operation_type, cluster_time, token)
               VALUES ($1::text, $2::text, $3::bigint, $4::bytea)`,
              [event.ns, event.operationType, clusterTime, token],
            );
            ddl.push({ operationType: event.operationType, ns: event.ns });
          }

          for (const { ns, op, events } of group.opCounts ?? []) {
            await tx.query(
              `INSERT INTO sync.stream_counts (ns, op, events) VALUES ($1::text, $2::text, $3::bigint)
               ON CONFLICT (ns, op) DO UPDATE SET
                 events = sync.stream_counts.events + EXCLUDED.events,
                 updated_at = now()`,
              [ns, op, BigInt(events)],
            );
          }

          await hooks?.afterRowsWritten?.();

          // The compare-and-set: with the fences armed ($2), the token moves
          // only under the epoch this process claimed ($4) and from the token
          // it last saw ($3), whatever placeOf read.
          const advanced = await tx.query<{ last_seq: bigint }>(
            `UPDATE sync.checkpoint SET
               resume_token = $1::bytea,
               last_seq = nextval(pg_get_serial_sequence('sync.checkpoint_history', 'seq')),
               updated_at = now()
             WHERE id = 1 AND state = 'STREAMING'
               AND (NOT $2::boolean OR (writer_epoch = $4::bigint AND resume_token IS NOT DISTINCT FROM $3::bytea))
             RETURNING last_seq`,
            [token, armed !== undefined, armed?.token ?? null, armed?.epoch ?? null],
          );
          const seq = advanced.rows[0]?.last_seq;
          if (seq === undefined) {
            const now = await tx.query<{ state: string; writer_epoch: bigint }>(
              "SELECT state, writer_epoch FROM sync.checkpoint WHERE id = 1",
            );
            const row = now.rows[0];
            throw new HaltError(
              row === undefined
                ? "checkpoint-missing"
                : armed !== undefined && row.writer_epoch !== armed.epoch
                  ? EPOCH_FENCED
                  : row.state !== "STREAMING"
                    ? "checkpoint-not-streaming"
                    : FENCED,
              null,
            );
          }
          await tx.query(
            `INSERT INTO sync.checkpoint_history (seq, group_max_cluster_time, resume_token, lsn_before)
             VALUES ($1::bigint, $2::bigint, $3::bytea, $4::text::pg_lsn)`,
            [seq, clusterTime, token, lsn],
          );

          await hooks?.beforeCommit?.();
          return {
            seq,
            upserts: counts.upsert,
            deletes: counts.delete,
            excluded: counts.excluded,
            frozen: counts.frozen,
            rebuilt: [...rebuilt].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
            ddl,
          };
        });
        // Committed, or committed already: this process's stream goes on
        // after this group, on top of the checkpoint as it now stands.
        // A resumeFrom() that ran meanwhile wins.
        if (armed !== undefined && fence === armed) {
          fence = { epoch: armed.epoch, token: checkpointAfter === null ? null : new Uint8Array(checkpointAfter) };
        }
        owner?.committed(token);
        return outcome;
      } catch (error) {
        throw haltFrom(error, null);
      }
    },
  };
}
