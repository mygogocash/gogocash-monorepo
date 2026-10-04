// The stray-write classifier (#3016 V5a; plan sections 8.1 "Echoes" and
// 8.2): for one forward event on a namespace with PG-owned field groups,
// whether it is the echo of a reverse write, a stray write, or none of the
// detector's business. Pure: no I/O and no clock. The caller passes the
// event, the namespace's PG-owned groups (sync.ownership owner 'pg', read in
// the forward group's transaction), the namespace's spec paths, and
// matchEcho, which marks the echo of one group in the write ledger
// (../echo/ledger.ts matchEcho over the group's hash of the event's
// post-image or delete) and says whether it found one.
//
// Route A, per-group mode (§8.2: "an event on a PG-owned path that matches
// no sync.mirror_writes row is a stray write"):
// - The groups that decide. An update's are the PG-owned groups of the
//   fields its updateDescription changed. An insert's, a replace's or a
//   folded upsert's (op null) are the PG-owned groups whose fields differ
//   from the stored row (the forward OwnedEvent's paths), since without a
//   pre-image nothing else says what it changed. A delete's are every
//   PG-owned group: a delete removes them all.
// - The groups asked. An update asks matchEcho for its deciding groups. A
//   whole-document event asks for every PG-owned group, so the ledger marks
//   each group a whole-document reverse write recorded (../echo/ledger.ts:
//   "the forward side matches every group of the event").
// - The verdict. A deciding group without an echo makes the event a stray,
//   reported with its PG-owned paths (a delete's: every declared path of the
//   unmatched groups). Otherwise any echo makes it an echo, and an event
//   with neither is not-pg-owned: it changed no PG-owned path, as an update
//   of Mongo-owned fields only, or a whole-document write that leaves every
//   PG-owned group as Postgres holds it, does.
//
// Route B, whole-store mode (§8.2: "after cutover, any Mongo write event not
// produced by the mirror is a stray write"): every group of a PG-owned
// namespace decides and is asked, whatever the op, so a write the mirror did
// not make is a stray even when it changes nothing (a script rewriting a
// document exactly as Postgres holds it). Route B moves the whole store at
// once, so a namespace only partly PG-owned in this mode is a contradiction
// and fails closed (ownership-partial); one with no PG-owned group (before
// the cutover) is not-pg-owned.
//
// - Undeclared fields. A field the spec does not declare belongs to the
//   group holding the extras columns, as in forward ownership
//   (../../apply/ownership.ts), and is reported as the fixed name
//   `$undeclared`, never by its own name: a document may use a value as a
//   key, and a stray row must not store it. Declared paths are checked
//   against the stored shape (letters, digits and underscores, at most 64)
//   when the specs compile.
// - What it cannot see. The ledger hashes a group's declared paths only, so
//   a stray that changes nothing but an undeclared field while a reverse
//   write of the extras group with an equal hash is still unechoed passes as
//   that write's echo, as a stray that writes exactly a pending reverse
//   write's values does (ledger: "A, a stray B, A").
// - Fail closed. An ownership row for a group the spec lacks, a malformed
//   event, whole-store mode on a partly PG-owned namespace, or a matchEcho
//   answer that is not a boolean throws a StrayError (a code and a
//   namespace, never a value); a matchEcho failure propagates. The forward
//   sink's throw halts the group (../../apply/ownership.ts OwnedEventSink),
//   so nothing is guessed. Report mode never halts for a stray; these are
//   contradictions in the configuration or the ledger, and they do halt the
//   forward group until an operator fixes the ownership rows, the spec or
//   the mode.

import type { ChangeOp } from "../../../../../packages/data-model/src/index.ts";
import type { MirrorSpec } from "../enqueue-trigger.ts";

/** Route A matches per field group; Route B treats every write on a PG-owned namespace as the mirror's or a stray. */
export type StrayMode = "per-group" | "whole-store";

export type StrayErrorCode =
  /** A namespace outside the `db.collection` shape. */
  | "ns-invalid"
  /** Two specs for one namespace. */
  | "ns-duplicate"
  /** A group with no paths, paths for a group the spec lacks, a path outside the stored shape or in two groups, or over 511 paths. */
  | "paths-invalid"
  /** Not exactly one group holds the extras columns. */
  | "extras-invalid"
  /** The id HMAC key is not a Uint8Array of at least 32 bytes. */
  | "key-invalid"
  /** An event, a lost write's recheck or an exit count for a namespace the detector has no spec for. */
  | "ns-unconfigured"
  /** An event whose document key, token, op or paths are outside their shape. */
  | "event-invalid"
  /** sync.ownership makes a group PG-owned that the namespace's spec does not define. */
  | "ownership-group-unknown"
  /** Whole-store mode on a namespace only some of whose groups are PG-owned. */
  | "ownership-partial"
  /** A scan limit that is not an integer from 1 to 10_000. */
  | "limit-invalid"
  /** An exit count for a group the namespace's spec does not define. */
  | "group-unknown"
  /** An exit count's window start that is not a valid Date. */
  | "since-invalid"
  /** A mode other than per-group or whole-store. */
  | "mode-invalid"
  /** matchEcho resolved with something other than a boolean. */
  | "match-invalid"
  /** The pager's sink threw on a page, so the scan rolled back and its rows stay unpaged. */
  | "page-failed";

/** `db.collection`, the shape the ledger, the pager and sync.stray_writes accept. */
export const NAMESPACE = /^[A-Za-z0-9_-]{1,63}\.[A-Za-z0-9_.-]{1,200}$/;

/** A value-free stray-detector failure: the code and, when it is shaped like one, a namespace. */
export class StrayError extends Error {
  // Plain fields, not parameter properties, so Node's type stripping can run
  // this file directly.
  readonly code: StrayErrorCode;
  readonly ns: string | null;

  constructor(code: StrayErrorCode, ns: string | null = null) {
    const shown = typeof ns === "string" && NAMESPACE.test(ns) ? ns : null;
    super(shown === null ? code : `${code} ${shown}`);
    this.name = "StrayError";
    this.code = code;
    this.ns = shown;
  }
}

/** How a stray row names the fields the spec does not declare. */
export const UNDECLARED_PATH = "$undeclared";
/** A declared path a stray row can store: sync.stray_writes's CHECK takes this shape and UNDECLARED_PATH only. */
const STORED_PATH = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
/** The names one stray row stores at most (sync.stray_writes's CHECK): every declared path and UNDECLARED_PATH must fit. */
const MAX_STORED_PATHS = 512;
/** The columns that carry a document's undeclared keys (D1 extras), as the consumer lists them. */
const EXTRAS_COLUMNS: ReadonlySet<string> = new Set(["_extra_ejson", "_extra", "_extra_bson"]);
const OPS: ReadonlySet<string> = new Set<ChangeOp>(["insert", "update", "replace", "delete"]);
const MODES: ReadonlySet<string> = new Set<StrayMode>(["per-group", "whole-store"]);

/** One mirrored namespace as the consumer's ReverseNamespace describes it: its V1 spec and each group's top-level paths. */
export interface StrayNamespace {
  readonly mirror: Pick<MirrorSpec, "ns" | "groups">;
  readonly paths: Readonly<Record<string, readonly string[]>>;
}

/** A namespace's spec, checked. */
export interface StraySpec {
  readonly ns: string;
  /** Every group, in spec order. */
  readonly groups: readonly string[];
  /** Each group's declared top-level paths, as given. */
  readonly paths: ReadonlyMap<string, readonly string[]>;
  readonly groupOfPath: ReadonlyMap<string, string>;
  /** The group that holds the extras columns, and so every undeclared field. */
  readonly extrasGroup: string;
}

/** One forward event on a namespace with a withheld group, as the forward run's OwnedEventSink will hand it over (V5b). */
export interface StrayEvent {
  readonly ns: string;
  /** The document key's text, as the outbox and the ledger store it (the ledger's doc_id). */
  readonly docId: string;
  /** The change's operation; null for a group that carried folded documents only. */
  readonly op: ChangeOp | null;
  /** The resume token of the group the event belongs to, raw BSON. */
  readonly token: Uint8Array;
  /** The top-level fields of withheld groups the event changed (OwnedEvent.paths). */
  readonly paths: readonly string[];
}

/** Marks the echo of one group of the event in the write ledger; true when it found one. */
export type MatchEcho = (group: string, paths: readonly string[]) => Promise<boolean>;

export type StrayVerdict =
  /** The event changed no PG-owned path and matched no reverse write. */
  | { readonly kind: "not-pg-owned" }
  /** Every deciding group matched a reverse write; `groups` are the ones that matched. */
  | { readonly kind: "echo"; readonly groups: readonly string[] }
  /** A deciding group matched no reverse write; `paths` are what a stray row stores. */
  | { readonly kind: "stray"; readonly groups: readonly string[]; readonly paths: readonly string[] };

export interface StrayInput {
  readonly mode: StrayMode;
  readonly spec: StraySpec;
  /** The namespace's groups sync.ownership marks owner 'pg'. */
  readonly pgOwned: ReadonlySet<string>;
  readonly event: Pick<StrayEvent, "op" | "paths">;
  readonly matchEcho: MatchEcho;
}

const NOT_PG_OWNED: StrayVerdict = Object.freeze({ kind: "not-pg-owned" });

/** Checks the specs as the consumer and forward ownership do, and the paths against the stored shape. */
export function compileStrayNamespaces(namespaces: readonly StrayNamespace[]): ReadonlyMap<string, StraySpec> {
  const byNs = new Map<string, StraySpec>();
  for (const { mirror, paths } of namespaces) {
    const ns = mirror.ns;
    if (typeof ns !== "string" || !NAMESPACE.test(ns)) throw new StrayError("ns-invalid");
    if (byNs.has(ns)) throw new StrayError("ns-duplicate", ns);
    const groups = mirror.groups.map((group) => group.name);
    for (const group of Object.keys(paths)) if (!groups.includes(group)) throw new StrayError("paths-invalid", ns);
    const byGroup = new Map<string, readonly string[]>();
    const groupOfPath = new Map<string, string>();
    for (const group of groups) {
      const list = Object.hasOwn(paths, group) ? paths[group]! : [];
      if (!Array.isArray(list) || list.length === 0) throw new StrayError("paths-invalid", ns);
      for (const path of list) {
        if (typeof path !== "string" || !STORED_PATH.test(path) || path === "_id") throw new StrayError("paths-invalid", ns);
        if (groupOfPath.has(path)) throw new StrayError("paths-invalid", ns);
        groupOfPath.set(path, group);
      }
      byGroup.set(group, [...list]);
    }
    // A delete's row stores every declared path of its unmatched groups, and
    // an update's at most every declared path and $undeclared: a namespace
    // that could exceed the table's CHECK fails here, not as a 23514 that
    // halts the forward group.
    if (groupOfPath.size + 1 > MAX_STORED_PATHS) throw new StrayError("paths-invalid", ns);
    const extras = mirror.groups.filter((group) => group.columns.some((column) => EXTRAS_COLUMNS.has(column)));
    if (extras.length !== 1) throw new StrayError("extras-invalid", ns);
    byNs.set(ns, { ns, groups, paths: byGroup, groupOfPath, extrasGroup: extras[0]!.name });
  }
  return byNs;
}

/** Throws mode-invalid for anything but the two modes. */
export function checkMode(mode: unknown): asserts mode is StrayMode {
  if (typeof mode !== "string" || !MODES.has(mode)) throw new StrayError("mode-invalid");
}

/** Throws event-invalid for an op outside ChangeOp or null, or paths that are not an array of strings. */
export function checkEventShape(event: Pick<StrayEvent, "op" | "paths">, ns: string): void {
  const { op, paths } = event;
  if (op !== null && (typeof op !== "string" || !OPS.has(op))) throw new StrayError("event-invalid", ns);
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) throw new StrayError("event-invalid", ns);
}

const unique = (list: readonly string[]) => [...new Set(list)].sort();

export async function classifyStray(input: StrayInput): Promise<StrayVerdict> {
  const { mode, spec, pgOwned, event, matchEcho } = input;
  checkMode(mode);
  checkEventShape(event, spec.ns);
  for (const group of pgOwned) if (!spec.paths.has(group)) throw new StrayError("ownership-group-unknown", spec.ns);
  const owned = spec.groups.filter((group) => pgOwned.has(group));
  if (owned.length === 0) return NOT_PG_OWNED;
  if (mode === "whole-store" && owned.length !== spec.groups.length) throw new StrayError("ownership-partial", spec.ns);

  // The changed fields as a stray row would store them, with their groups.
  const changed = event.paths.map((path) => {
    const group = spec.groupOfPath.get(path);
    return group === undefined ? { path: UNDECLARED_PATH, group: spec.extrasGroup } : { path, group };
  });
  const changedGroups = new Set(changed.map((entry) => entry.group));
  const removal = event.op === "delete";
  const deciding = mode === "whole-store" || removal ? owned : owned.filter((group) => changedGroups.has(group));
  const asked = mode === "per-group" && event.op === "update" ? deciding : owned;

  const matched = new Set<string>();
  for (const group of asked) {
    const found: unknown = await matchEcho(group, spec.paths.get(group)!);
    if (typeof found !== "boolean") throw new StrayError("match-invalid", spec.ns);
    if (found) matched.add(group);
  }

  const unmatched = deciding.filter((group) => !matched.has(group));
  if (unmatched.length > 0) {
    const hit = new Set(unmatched);
    const own = removal ? [] : changed.filter((entry) => hit.has(entry.group));
    if (own.length > 0) {
      const groups = new Set(own.map((entry) => entry.group));
      return { kind: "stray", groups: unmatched.filter((group) => groups.has(group)), paths: unique(own.map((entry) => entry.path)) };
    }
    // Nothing the event names: a delete, or a whole-store write that changed
    // no path. Every declared path of the unmatched groups stands for it.
    return { kind: "stray", groups: unmatched, paths: unique(unmatched.flatMap((group) => spec.paths.get(group)!)) };
  }
  if (matched.size > 0) return { kind: "echo", groups: asked.filter((group) => matched.has(group)) };
  return NOT_PG_OWNED;
}
