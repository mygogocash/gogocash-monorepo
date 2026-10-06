// Forward ownership (#3016 F1, #3014; plan sections 7.1, 7.2, 8 and 8.1,
// ADR-0002): which field groups of a document the forward applier writes.
//
// After a flip, Postgres owns some field groups of a namespace and the
// reverse mirror copies their changes back to Mongo. Forward apply then
// writes only the groups Mongo owns (plan §7.1, "Field groups"). The
// applier, given one V1 split spec per namespace
// (../reverse/enqueue-trigger.ts MirrorSpec), reads the state once per group
// transaction, after the checkpoint row lock, in one statement:
//
// - sync.ownership. owner 'pg' withholds the group. owner 'mongo' with a
//   since_token is a flip back at T_rb: the group stays withheld until the
//   bridge has committed the group whose resume token is T_rb, so no event at
//   or before T_rb is applied and none after it is lost, whatever the restart
//   point (rollback step 8, "never resume a pre-flip token"). The rollback
//   sets T_rb to a token the bridge commits (its checkpoint once the last
//   mirror write is applied). A T_rb that is no group's token (an event's
//   inside a group, say) would withhold the group for good, so a group later
//   than T_rb's clusterTime while T_rb is uncommitted halts
//   (ownership-since-token-missed). A token without a readable clusterTime
//   (not a server token) cannot be placed and stays withheld.
// - sync.forward_pause (applyForwardPauseSchema). A paused group is
//   withheld while Mongo still owns it: plan §8.1 flip step 3, "stop forward
//   apply for the flipped groups", which comes before the trigger and outbox
//   check and the flip. pauseForward takes the checkpoint row lock first, so
//   it waits for the group transaction in flight, and every later group reads
//   the pause.
//
// A withheld group's columns and child tables are left as stored, and so is
// its fields' _null_present membership (./bind.ts WriteScope). When every
// group of a namespace is withheld, no typed row is written and raw.docs is
// left as it was: plan §7.2 freezes raw.docs when a namespace's last group
// flips, and §4 keeps a split namespace's raw.docs forward-written until then.
// A delete still erases the document from a frozen raw.docs and logs it in
// sync.delete_log (§11.2: raw.docs erasure is "Delete events + scan").
// A delete of a split document whose parent row Postgres still holds halts
// (owned-group-delete): applying it would delete the PG-owned groups, and
// skipping it would keep the Mongo-owned ones. A delete whose row is already
// gone (the echo of a Postgres delete) applies to raw.docs as before.
//
// An OwnedEventSink, when given, hears every event on a namespace with a
// withheld group, inside the group's transaction: its key, the group's token
// and the withheld fields it changed (from the updateDescription for an
// update, by comparing the image with the stored row for an insert or a
// replace, every withheld field for a delete). That is the port the echo
// matcher (#3016 V4) and the stray-write detector (V5) consume.
//
// With no ownership option the applier reads none of this. With the option
// and no ownership or pause rows, it writes exactly what it wrote before.
// Errors are HaltErrors carrying a code and the namespace only.

import { BSON } from "mongodb";

import type { ChangeOp, PgRows, TransformModel } from "../../../../packages/data-model/src/index.ts";
import { readEnvelope } from "../../../../packages/data-model/src/transform/codec.ts";
import { decodeElementsFidelity, type FidelityCell } from "../../../../packages/data-model/src/transform/fidelity.ts";
import { EXTRA_BSON, negZeroCell, subtypeCell } from "../../../../packages/data-model/src/transform/model.ts";
import type { MirrorSpec } from "../reverse/enqueue-trigger.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { HaltError, type Binder, type FieldColumns, type TypedTarget, type WriteScope } from "./bind.ts";
import type { NsResolution } from "./transform-registry.ts";

/**
 * The forward pause (plan §8.1 flip step 3), one statement per entry, each
 * idempotent. Value-free: names and a time. The applier's role needs SELECT
 * on it and on sync.ownership; nobody else needs anything.
 */
const FORWARD_PAUSE_STATEMENTS: readonly string[] = [
  "CREATE SCHEMA IF NOT EXISTS sync",
  `CREATE TABLE IF NOT EXISTS sync.forward_pause (
  ns text COLLATE "C" NOT NULL,
  field_group text COLLATE "C" NOT NULL,
  paused_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns, field_group)
)`,
  "REVOKE ALL ON sync.forward_pause FROM PUBLIC",
];

/** Creates sync.forward_pause when it is missing; safe to run at every start. */
export async function applyForwardPauseSchema(sql: SqlClient): Promise<void> {
  await sql.transaction(async (tx) => {
    for (const statement of FORWARD_PAUSE_STATEMENTS) await tx.query(statement);
  });
}

/**
 * Pauses forward apply of `groups` of `ns`. The checkpoint row lock comes
 * first, so this waits for a group transaction in flight (which holds that
 * lock), and every group that commits after it returns reads the pause.
 */
export async function pauseForward(sql: SqlClient, ns: string, groups: readonly string[]): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SELECT id FROM sync.checkpoint WHERE id = 1 FOR UPDATE");
    await tx.query(
      `INSERT INTO sync.forward_pause (ns, field_group)
       SELECT $1::text, g FROM unnest($2::text[]) AS g ON CONFLICT DO NOTHING`,
      [ns, groups],
    );
  });
}

/**
 * Lifts the pause, under the same lock. Events the pause withheld stay
 * unapplied: a pause lifted without a flip needs the per-group re-seed
 * (plan §7.3), as a rollback outside the T_rb window does.
 */
export async function resumeForward(sql: SqlClient, ns: string, groups: readonly string[]): Promise<void> {
  await sql.transaction(async (tx) => {
    await tx.query("SELECT id FROM sync.checkpoint WHERE id = 1 FOR UPDATE");
    await tx.query("DELETE FROM sync.forward_pause WHERE ns = $1::text AND field_group = ANY ($2::text[])", [
      ns,
      groups,
    ]);
  });
}

/** One event on a namespace that has a field group forward apply does not write. */
export interface OwnedEvent {
  readonly ns: string;
  /**
   * The document key as the stream gave it, raw BSON `{ _id }`. V5 names the
   * document by the echo ledger's docRef (../reverse/echo/ledger.ts
   * createDocRefHasher), taken over the namespace and the doc_id: the key
   * column's cell in toPg(model, documentKey).parent, the text the capture
   * trigger enqueues. Never an HMAC of these bytes, so a lost write and a
   * stray write of one document carry one reference.
   */
  readonly documentKey: Uint8Array;
  /** The change's operation; null when the group carried folded documents only. */
  readonly op: ChangeOp | null;
  /** The resume token of the group the event belongs to. */
  readonly token: Uint8Array;
  readonly clusterTime: bigint;
  /** The top-level Mongo fields of withheld groups the event changed, sorted. */
  readonly paths: readonly string[];
  /** The withheld groups those fields belong to, sorted. */
  readonly groups: readonly string[];
  /**
   * The raw post-image, or null for a delete and for an update whose image
   * the group did not keep. The stray sink hashes it. It is never logged.
   */
  readonly postImage: Uint8Array | null;
}

/**
 * Where owned events go (#3016 V4 echo matching, V5 stray detection). Called
 * inside the group's transaction, in stream order, so what it writes through
 * `tx` commits or rolls back with the group, and a re-delivered group calls
 * it no second time. A throw halts the group.
 */
export interface OwnedEventSink {
  record(tx: SqlQueryable, event: OwnedEvent): Promise<void>;
}

/** The applier's ownership option. */
export interface ForwardOwnership {
  /** One V1 capture spec per split namespace (../reverse/enqueue-trigger.ts). */
  readonly mirrors: readonly MirrorSpec[];
  /** Default none: nothing hears the events of withheld groups. */
  readonly sink?: OwnedEventSink;
}

/** One top-level field of a split namespace and the group that owns it. */
interface FieldOwner {
  readonly name: string;
  readonly group: string;
  /** Its parent columns: the slot's, and the codec columns (-0 flag, subtype) the spec lists for them. */
  readonly columns: readonly string[];
  /** The child table of an array kept in rows. */
  readonly child: string | null;
  /** Whether a <f>_state column carries its presence: NULL there is no D1 state. */
  readonly stateful: boolean;
}

/** A split spec checked against its contract's model. */
export interface ForwardSpec {
  readonly ns: string;
  readonly target: TypedTarget;
  readonly groups: readonly string[];
  readonly columnGroup: ReadonlyMap<string, string>;
  /**
   * The codec columns no group lists, by the group that owns them: the
   * extras' group for _extra_bson, the group of the column it is named after
   * for a -0 flag or a subtype. D1 has carried the codec columns since
   * #3026, and V1's column-unassigned check makes an installed spec list
   * every live column, so a name here is one the table lacks, unless the
   * applier's mirrors differ from the installed trigger spec.
   */
  readonly codecGroup: ReadonlyMap<string, string>;
  /** The declared fields, _id excepted, in layout order. */
  readonly fields: readonly FieldOwner[];
  readonly fieldByName: ReadonlyMap<string, FieldOwner>;
  /** The group of _extra_ejson, _extra and _extra_bson: undeclared fields live there. */
  readonly extrasGroup: string;
  /** The group whose date field _ttl_expires_at is derived from. */
  readonly ttlGroup: string | null;
}

const TTL_COLUMN = "_ttl_expires_at";
/** The undeclared fields' columns: their EJSON, its derived jsonb, and the envelope (irregular extras, key order). */
const EXTRAS = ["_extra_ejson", "_extra", EXTRA_BSON];

type Slot = TransformModel["slots"][number];

/** Whether _null_present records the slot's explicit null (as the D1 codec's nullTrackedColumn reads it). */
function nullTracked(slot: Slot): boolean {
  const shape = slot.shape;
  return (
    shape.kind === "scalar" ||
    shape.kind === "tagged" ||
    shape.kind === "money-text" ||
    (shape.kind === "structured" && shape.state === null)
  );
}

/**
 * Checks `spec` against the model the registry resolves its namespace to, so
 * a forward write can never miss a column: every column of a field must be in
 * one group, an array kept in rows must belong to the group of its state
 * column, the extras must share a group, and a group's presence names must be
 * its own fields and include every one of them _null_present records. The D2
 * codec's columns (packages/data-model transform/model.ts) go with what they
 * carry: a -0 flag or a subtype with the column it is named after, and
 * _extra_bson with the extras. One the spec lists elsewhere is refused, and
 * one it does not list is given that group (codecGroup), so no codec column
 * is ever unowned or written by the side that does not own its value. The
 * names are the codec's rule over every model column, as the binder clears
 * them; a name a Mongo field holds is that field's own column. Throws a
 * HaltError coded ownership-spec-*.
 */
function compileForwardSpec(spec: MirrorSpec, resolved: NsResolution): ForwardSpec {
  const ns = spec.ns;
  const fail = (code: string): never => {
    throw new HaltError(`ownership-spec-${code}`, ns);
  };
  if (typeof resolved === "string" || resolved.schema !== spec.schema || resolved.model.table !== spec.table) {
    return fail("target");
  }
  const model: TransformModel = resolved.model;
  const columnGroup = new Map<string, string>();
  const groups: string[] = [];
  for (const group of spec.groups) {
    if (groups.includes(group.name)) fail("duplicate");
    groups.push(group.name);
    for (const column of group.columns) {
      if (columnGroup.has(column)) fail("duplicate");
      columnGroup.set(column, group.name);
    }
  }
  const childGroup = new Map<string, string>();
  for (const child of spec.children ?? []) {
    if (childGroup.has(child.table) || !groups.includes(child.group)) fail("child");
    childGroup.set(child.table, child.group);
  }

  const fields: FieldOwner[] = [];
  const modelChildren = new Set<string>();
  const modelColumns = new Set(model.slots.flatMap((slot) => slot.columns));
  const codecGroup = new Map<string, string>();
  for (const slot of model.slots) {
    const owners = new Set(slot.columns.map((column) => columnGroup.get(column)));
    if (owners.has(undefined)) fail("column-unassigned");
    if (owners.size !== 1) fail("field-split");
    const group = [...owners][0]!;
    const listed: string[] = [];
    for (const codec of slot.columns.flatMap((column) => [negZeroCell(column), subtypeCell(column)])) {
      if (modelColumns.has(codec)) continue;
      const at = columnGroup.get(codec);
      if (at === undefined) codecGroup.set(codec, group);
      else if (at === group) listed.push(codec);
      else fail("field-split");
    }
    if (slot.shape.kind === "id") continue;
    let child: string | null = null;
    if (slot.shape.kind === "children") {
      child = slot.shape.child.table;
      modelChildren.add(child);
      if (childGroup.get(child) !== group) fail("child");
    }
    const stateful =
      slot.shape.kind === "children" || (slot.shape.kind === "structured" && slot.shape.state !== null);
    fields.push({ name: slot.name, group, columns: [...slot.columns, ...listed], child, stateful });
  }
  for (const table of childGroup.keys()) if (!modelChildren.has(table)) fail("child");
  const fieldByName = new Map(fields.map((field) => [field.name, field]));

  const extras = new Set(EXTRAS.flatMap((column) => (columnGroup.has(column) ? [columnGroup.get(column)!] : [])));
  if (extras.size !== 1) fail("extras");
  const extrasGroup = [...extras][0]!;
  if (!columnGroup.has(EXTRA_BSON)) codecGroup.set(EXTRA_BSON, extrasGroup);

  const claimed = new Set<string>();
  for (const group of spec.groups) {
    for (const name of group.presenceNames ?? []) {
      if (fieldByName.get(name)?.group !== group.name) fail("presence");
      claimed.add(name);
    }
  }
  // A null-tracked field no group claims would make V1 enqueue every
  // PG-owned group whenever its null-ness changes, Mongo-owned or not.
  for (const slot of model.slots) {
    if (nullTracked(slot) && !claimed.has(slot.name)) fail("presence");
  }

  let ttlGroup: string | null = null;
  if (model.ttl?.kind === "field") {
    ttlGroup = fieldByName.get(model.ttl.segments[0]!)?.group ?? extrasGroup;
  }
  return { ns, target: resolved, groups, columnGroup, codecGroup, fields, fieldByName, extrasGroup, ttlGroup };
}

/** How the forward applier writes one namespace in one group transaction. */
export type Forward =
  | { readonly kind: "all" }
  | { readonly kind: "split" | "frozen"; readonly spec: ForwardSpec; readonly withheld: ReadonlySet<string> };

const ALL: Forward = { kind: "all" };

/** The ownership state one group transaction read. */
export interface GroupOwnership {
  of(ns: string): Forward;
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/**
 * The applier's side of ownership: the checked specs, the per-transaction
 * read and the T_rb memo. A T_rb found in sync.checkpoint_history stays
 * passed (the history only grows). One not found is pending until this
 * process commits the group that carries it; resumeFrom() drops pending
 * entries, since another process may have committed meanwhile.
 */
export function createForwardOwner(options: ForwardOwnership, resolve: (ns: string) => NsResolution) {
  const specs = new Map<string, ForwardSpec>();
  for (const mirror of options.mirrors) {
    if (specs.has(mirror.ns)) throw new HaltError("ownership-spec-duplicate", mirror.ns);
    specs.set(mirror.ns, compileForwardSpec(mirror, resolve(mirror.ns)));
  }
  const passed = new Set<string>();
  const pending = new Set<string>();
  const scopes = new Map<string, WriteScope>();

  async function sincePassed(tx: SqlQueryable, tokens: readonly Uint8Array[]): Promise<ReadonlySet<string>> {
    const unknown = [...new Set(tokens.map(hex))].filter((token) => !passed.has(token) && !pending.has(token));
    if (unknown.length > 0) {
      // No index serves this lookup: it runs once per T_rb per process.
      const { rows } = await tx.query<{ token: string }>(
        `SELECT DISTINCT encode(resume_token, 'hex') AS token FROM sync.checkpoint_history
         WHERE resume_token IN (SELECT decode(t, 'hex') FROM unnest($1::text[]) AS t)`,
        [unknown],
      );
      const found = new Set(rows.map((row) => row.token));
      for (const token of unknown) (found.has(token) ? passed : pending).add(token);
    }
    return passed;
  }

  return {
    sink: options.sink,

    /**
     * Reads the withheld groups of `namespaces` for the group at
     * `clusterTime`; halts on a withheld group no spec places, and on a T_rb
     * the bridge has passed without committing it.
     */
    async read(tx: SqlQueryable, namespaces: readonly string[], clusterTime: bigint): Promise<GroupOwnership> {
      const { rows } = await tx.query<{
        ns: string;
        field_group: string;
        owner: string | null;
        since_token: Uint8Array | null;
      }>(
        `SELECT o.ns, o.field_group, o.owner, o.since_token FROM sync.ownership o WHERE o.ns = ANY ($1::text[])
         UNION ALL
         SELECT p.ns, p.field_group, NULL, NULL FROM sync.forward_pause p WHERE p.ns = ANY ($1::text[])`,
        [namespaces],
      );
      const since = rows.flatMap((row) =>
        row.owner === "mongo" && row.since_token !== null ? [row.since_token] : [],
      );
      const done = since.length === 0 ? passed : await sincePassed(tx, since);
      const withheld = new Map<string, Set<string>>();
      for (const row of rows) {
        const before = row.owner === "mongo" && row.since_token !== null && !done.has(hex(row.since_token));
        // owner NULL is a pause row.
        const held = row.owner !== "mongo" || before;
        if (!held) continue;
        const spec = specs.get(row.ns);
        if (spec === undefined) throw new HaltError("ownership-unconfigured", row.ns);
        if (!spec.groups.includes(row.field_group)) throw new HaltError("ownership-group-unknown", row.ns);
        if (before) {
          // A group later than T_rb while T_rb is not committed: T_rb is no
          // group's token, and withholding would lose every later event.
          const at = tokenClusterTime(row.since_token!);
          if (at !== null && clusterTime > at) throw new HaltError("ownership-since-token-missed", row.ns);
        }
        let set = withheld.get(row.ns);
        if (set === undefined) withheld.set(row.ns, (set = new Set()));
        set.add(row.field_group);
      }
      return {
        of(ns) {
          const set = withheld.get(ns);
          if (set === undefined) return ALL;
          const spec = specs.get(ns)!;
          return { kind: set.size === spec.groups.length ? "frozen" : "split", spec, withheld: set };
        },
      };
    },

    /** The WriteScope of a split namespace under `withheld`. */
    scopeOf(spec: ForwardSpec, withheld: ReadonlySet<string>): WriteScope {
      const key = `${spec.ns}\u0000${[...withheld].sort().join("\u0000")}`;
      const cached = scopes.get(key);
      if (cached !== undefined) return cached;
      const columns = new Set<string>();
      const held = new Set<string>();
      for (const [column, group] of [...spec.columnGroup, ...spec.codecGroup]) {
        (withheld.has(group) ? held : columns).add(column);
      }
      if (spec.ttlGroup !== null) (withheld.has(spec.ttlGroup) ? held : columns).add(TTL_COLUMN);
      const children = new Set(
        spec.fields.flatMap((field) => (field.child !== null && !withheld.has(field.group) ? [field.child] : [])),
      );
      const scope: WriteScope = {
        columns,
        withheld: held,
        keptPresence: spec.fields.filter((field) => withheld.has(field.group)).map((field) => field.name),
        children,
        anomaly: (path) => !withheld.has(groupOfPath(spec, path)),
      };
      scopes.set(key, scope);
      return scope;
    },

    /** A group committed (or was found committed): a pending T_rb it carries has passed. */
    committed(token: Uint8Array): void {
      const key = hex(token);
      if (pending.delete(key)) passed.add(key);
    },

    reset(): void {
      pending.clear();
    },
  };
}

/**
 * The clusterTime a server resume token carries, as tsToInt64 encodes it:
 * the token's _data is a keystring whose first value is that Timestamp
 * (type byte 0x82, then seconds and increment as 8 bytes big-endian). Null
 * for a token not in that form.
 */
export function tokenClusterTime(token: Uint8Array): bigint | null {
  let data: unknown;
  try {
    data = BSON.deserialize(token, RAW)._data;
  } catch {
    return null;
  }
  if (typeof data !== "string" || !/^82[0-9A-Fa-f]{16}/.test(data)) return null;
  return BigInt(`0x${data.slice(2, 18)}`);
}

/** The group of a Mongo path: its longest declared top-level field, else the extras. */
function groupOfPath(spec: ForwardSpec, path: string): string {
  let best: FieldOwner | undefined;
  for (const field of spec.fields) {
    const under = path === field.name || path.startsWith(`${field.name}.`);
    if (under && (best === undefined || field.name.length > best.name.length)) best = field;
  }
  return best?.group ?? spec.extrasGroup;
}

/**
 * Halts a split write that would leave its row undecodable or wrong. A
 * withheld field's Mongo value that D1 keeps in the extras (a type it cannot
 * type, or a repeated name) would be written into the owned _extra_ejson, or
 * into the verbatim extras of the owned envelope (_extra_bson), beside
 * Postgres's typed value: owned-field-in-extras. The other way round, an
 * owned field's value that D1 keeps in withheld extras would be left out
 * with them, and Postgres would stop matching Mongo for a field Mongo owns:
 * field-in-withheld-extras. A row this write would create leaves every
 * withheld column NULL, and a NULL <f>_state is no D1 state:
 * owned-group-insert. Who creates documents in a split namespace is a
 * founder question; until it is answered, that insert halts.
 */
export async function checkSplitWrite(
  tx: SqlQueryable,
  binder: Binder,
  spec: ForwardSpec,
  withheld: ReadonlySet<string>,
  rows: PgRows,
  documentKey: Uint8Array,
): Promise<void> {
  const cells = rows.parent.cells;
  const extrasHeld = withheld.has(spec.extrasGroup);
  const names = [
    ...extrasByName(ejsonCell(cells._extra_ejson)).keys(),
    ...extrasByName(envelopeExtras(cells[EXTRA_BSON])).keys(),
  ];
  for (const name of names) {
    const field = spec.fieldByName.get(name);
    if (field === undefined || withheld.has(field.group) === extrasHeld) continue;
    throw new HaltError(extrasHeld ? "field-in-withheld-extras" : "owned-field-in-extras", spec.ns);
  }
  if (spec.fields.some((field) => field.stateful && withheld.has(field.group))) {
    if (!(await binder.rowExists(tx, spec.ns, spec.target, documentKey))) {
      throw new HaltError("owned-group-insert", spec.ns);
    }
  }
}

/** The group of a top-level field name. */
const groupOfField = (spec: ForwardSpec, name: string) => spec.fieldByName.get(name)?.group ?? spec.extrasGroup;

/** Sorted, distinct paths and their sorted, distinct groups. */
export function changedOf(spec: ForwardSpec, paths: Iterable<string>): { paths: string[]; groups: string[] } {
  const sorted = [...new Set(paths)].sort();
  return { paths: sorted, groups: [...new Set(sorted.map((name) => groupOfField(spec, name)))].sort() };
}

/** Every declared field of the withheld groups: a delete, or an event nothing else can describe. */
export function withheldFields(spec: ForwardSpec, withheld: ReadonlySet<string>): string[] {
  return spec.fields.filter((field) => withheld.has(field.group)).map((field) => field.name);
}

const RAW = { promoteValues: false, promoteBuffers: false, promoteLongs: false, bsonRegExp: true } as const;

/**
 * The withheld top-level fields an updateDescription names: updatedFields,
 * removedFields and truncatedArrays, each path's first component taken from
 * disambiguatedPaths when present. Null when the description cannot be read.
 */
export function descriptionFields(
  spec: ForwardSpec,
  withheld: ReadonlySet<string>,
  description: Uint8Array,
): string[] | null {
  let parsed: Record<string, unknown>;
  try {
    parsed = BSON.deserialize(description, RAW);
  } catch {
    return null;
  }
  const disambiguated = (parsed.disambiguatedPaths ?? {}) as Record<string, unknown>;
  const top = (path: unknown): string | null => {
    if (typeof path !== "string") return null;
    const parts = Object.hasOwn(disambiguated, path) ? disambiguated[path] : undefined;
    if (Array.isArray(parts) && typeof parts[0] === "string") return parts[0];
    return path.split(".")[0]!;
  };
  const paths: unknown[] = [
    ...Object.keys((parsed.updatedFields ?? {}) as object),
    ...(Array.isArray(parsed.removedFields) ? parsed.removedFields : []),
    ...(Array.isArray(parsed.truncatedArrays)
      ? parsed.truncatedArrays.map((entry: unknown) => (entry as { field?: unknown } | null)?.field)
      : []),
  ];
  const names: string[] = [];
  for (const path of paths) {
    const name = top(path);
    if (name === null) return null;
    if (name !== "_id" && withheld.has(groupOfField(spec, name))) names.push(name);
  }
  return names;
}

/** An _extra_ejson cell's text as a fidelity cell; null when there is none. */
const ejsonCell = (cell: unknown): FidelityCell | null =>
  typeof cell === "string" ? { ejson: cell, bson: null } : null;

/** The verbatim extras of an _extra_bson envelope (toPg's own) as a fidelity cell; null when it holds none. */
function envelopeExtras(cell: unknown): FidelityCell | null {
  const extras = cell instanceof Uint8Array ? readEnvelope(cell, "").extras : undefined;
  return extras === undefined ? null : { ejson: null, bson: extras };
}

/** The extras' elements by field name (raw element bytes, as hex). */
function extrasByName(cell: FidelityCell | null): Map<string, string[]> {
  const byName = new Map<string, string[]>();
  if (cell === null) return byName;
  for (const element of decodeElementsFidelity(cell)) {
    const end = element.indexOf(0, 1);
    const name = Buffer.from(element.subarray(1, end)).toString("utf8");
    const list = byName.get(name) ?? [];
    list.push(hex(element));
    byName.set(name, list);
  }
  return byName;
}

/**
 * The withheld top-level fields in which an image's rows differ from the
 * stored row (Binder.changedFields), undeclared fields through the extras.
 */
export async function imageFields(
  tx: SqlQueryable,
  binder: Binder,
  spec: ForwardSpec,
  withheld: ReadonlySet<string>,
  rows: PgRows,
): Promise<string[]> {
  const declared = spec.fields.filter((field) => withheld.has(field.group));
  const asked: FieldColumns[] = declared.map((field) => ({
    columns: field.columns,
    presence: field.name,
    child: field.child,
  }));
  const extrasHeld = withheld.has(spec.extrasGroup);
  if (extrasHeld) {
    asked.push({ columns: EXTRAS.filter((column) => spec.columnGroup.has(column)), presence: null, child: null });
  }
  const { changed, extras } = await binder.changedFields(tx, spec.ns, spec.target, rows, asked);
  const names = declared.filter((_, k) => changed[k] === true).map((field) => field.name);
  if (extrasHeld && changed[declared.length] === true) {
    const cell = rows.parent.cells._extra_ejson;
    const before = extrasByName(ejsonCell(extras));
    const after = extrasByName(ejsonCell(cell));
    for (const name of new Set([...before.keys(), ...after.keys()])) {
      if ((before.get(name) ?? []).join() !== (after.get(name) ?? []).join()) names.push(name);
    }
  }
  return names;
}
