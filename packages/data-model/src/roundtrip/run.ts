// The D2 roundtrip check over a mongodump archive (#3025, plan section 14):
// every source document must satisfy equivalentV1(raw, toMongo(toPg(raw))).
//
// The archive is streamed through the #3046 reader, so documents stay raw
// bytes. The admin, config and local databases are skipped and counted by
// namespace. Each other namespace gets its code contract
// (packages/db/contracts/code, keyed by namespace.collection and checked with
// validateContract) or, when no contract names it, the raw-only model; a
// contract whose collection disposition is exclude-ephemeral is counted as
// excluded and not transformed. No disposition is applied yet (#3027 has no
// applyDisposition), and the report says so. Oplog entries are counted, not
// transformed.
//
// A failure names its kind, namespace, archive offset, the document's
// per-run HMAC id (./hmac-id.ts) and paths with diff kinds, never a value:
//   - malformed-source: the source document fails validateDocument; it has
//     no HMAC id, only its offset;
//   - transform-error: toPg or toMongo threw; a TransformError gives its code
//     and path, anything else is reported as `unexpected` with no detail;
//   - not-equivalent: relation v1's diffs. In a namespace whose code
//     contract declares paths, a name is printed only where the contract
//     declares it and every other name becomes `<key:undeclared>`
//     (./report-path.ts, the census rule): relation v1 alone prints any name
//     that reads like schema, and a handle stored as a field name does.
// The sample keeps the first `sampleCap` failures; every count is total.
//
// `key_check_rejects` counts documents that round-trip but whose row key the
// D1 DDL refuses at load: an _id of another type in a table keyed by a
// declared ObjectId is carried through the envelope, yet its key text fails
// CHECK (id ~ '^[0-9a-f]{24}$'). It is not a relation failure (#3025 open
// question 1 decides it), so it is reported beside the failures, not in them.
//
// `canary` takes the W0 canary documents (#3029, scripts/migration/lib/
// canary-scan.mjs): synthetic documents carrying a per-run token. They are
// checked after the archive, exactly like archive documents, in their own
// namespace sync_canary.roundtrip_w0, which no code contract names, so they
// take the raw-only model and count in every total; `canary_documents` names
// how many. An archive that already holds that namespace is refused. The
// workflow then scans every sink for the token.

import type { Contract } from "../../../db/src/contract.ts";
import { archiveSource, readArchive } from "../archive/index.ts";
import { validateDocument } from "../bson-walk.ts";
import { equivalentV1, RELATION_V1 } from "../equivalence.ts";
import {
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../transform/model.ts";
import type { PgRows } from "../transform/rows.ts";
import { toMongo } from "../transform/to-mongo.ts";
import { toPg } from "../transform/to-pg.ts";
import { keyPassesCheck } from "../transform/to-pg.ts";
import { documentIds } from "./hmac-id.ts";
import {
  CODE_CONTRACTS,
  loadCodeContracts,
  resolveNamespace,
  type NamespaceModelKind,
} from "./namespaces.ts";
import { reportPath, type DeclaredNames } from "./report-path.ts";

const SYSTEM_DATABASES: ReadonlySet<string> = new Set([
  "admin",
  "config",
  "local",
]);
const DEFAULT_SAMPLE_CAP = 100;
/** Where the W0 canary documents are checked; no code contract names it. */
const CANARY_DB = "sync_canary";
const CANARY_COLLECTION = "roundtrip_w0";
/** Diffs kept per sampled failure; `diff_count` is the total. */
const DIFF_CAP = 20;

export interface RoundtripNamespace {
  readonly db: string;
  readonly collection: string;
  /** The collection's code contract, or null for the raw-only model. */
  readonly contract: Contract | null;
}

/**
 * The transforms under test. `model` runs once per namespace; `toMongo` must
 * return the raw BSON of the document it rebuilds. `keyCheck`, when given,
 * says whether the target's key constraint accepts the rows.
 */
export interface RoundtripTransform<Model = unknown, Row = unknown> {
  model(ns: RoundtripNamespace): Model;
  toPg(raw: Uint8Array, model: Model): Row;
  toMongo(row: Row, model: Model): Uint8Array;
  keyCheck?(row: Row, model: Model): boolean;
}

/**
 * The D2 transforms: the collection's contract model, or the raw-only model
 * for a namespace no contract names.
 */
export const D2_TRANSFORM: RoundtripTransform<TransformModel, PgRows> =
  Object.freeze({
    model: (ns: RoundtripNamespace) =>
      ns.contract === null
        ? rawOnlyModel({ db: ns.db, collection: ns.collection })
        : modelFor(ns.contract),
    toPg: (raw: Uint8Array, model: TransformModel) => toPg(model, raw),
    toMongo: (rows: PgRows, model: TransformModel) => toMongo(model, rows),
    keyCheck: (rows: PgRows, model: TransformModel) =>
      keyPassesCheck(model, rows),
  });

export interface RoundtripOptions<Model = unknown, Row = unknown> {
  readonly relation: typeof RELATION_V1;
  /** Directory of code contracts; default packages/db/contracts/code. */
  readonly contractsDir?: string | URL;
  /** Default: the D2 transforms. */
  readonly transform?: RoundtripTransform<Model, Row>;
  /** Failures kept in the sample; default 100. */
  readonly sampleCap?: number;
  /** The W0 canary documents, checked after the archive (see the header). */
  readonly canary?: readonly Uint8Array[];
}

export type RoundtripFailureKind =
  "malformed-source" | "transform-error" | "not-equivalent";

export interface RoundtripFailure {
  readonly kind: RoundtripFailureKind;
  readonly ns: string;
  /** `hmac:<64 hex>` of the source `_id`; null when there is none to read. */
  readonly id: string | null;
  /**
   * The document's byte offset in the decompressed archive; for a canary
   * document, its index in the canary file.
   */
  readonly offset: number;
  /** A transform error's code; null for the other kinds. */
  readonly code: string | null;
  readonly diffs: readonly { readonly path: string; readonly kind: string }[];
  readonly diff_count: number;
}

export type RoundtripModelKind = NamespaceModelKind;

export interface RoundtripNamespaceReport {
  readonly ns: string;
  readonly model: RoundtripModelKind;
  readonly documents: number;
  readonly failures: number;
  readonly key_check_rejects: number;
}

export interface RoundtripReport {
  readonly relation: typeof RELATION_V1;
  /** No disposition is applied before the check (#3027). */
  readonly disposition: "none";
  readonly contracts: number;
  /** Documents outside the system databases. */
  readonly documents: number;
  /** Documents compared under the relation. */
  readonly checked: number;
  readonly equal: number;
  readonly excluded: number;
  readonly failures: number;
  readonly failure_kinds: Readonly<Record<RoundtripFailureKind, number>>;
  /** Documents whose row key the D1 DDL's key CHECK refuses; not failures. */
  readonly key_check_rejects: number;
  /** W0 canary documents checked; they are in every other count too. */
  readonly canary_documents: number;
  readonly oplog_entries: number;
  readonly namespaces: readonly RoundtripNamespaceReport[];
  readonly system_skipped: readonly {
    readonly ns: string;
    readonly documents: number;
  }[];
  readonly sample_cap: number;
  readonly sample: readonly RoundtripFailure[];
}

export type RoundtripInputErrorCode =
  | "relation-unsupported"
  | "sample-cap-invalid"
  | "contracts-unreadable"
  | "contract-unreadable"
  | "contract-invalid"
  | "contract-duplicate"
  | "canary-namespace-in-archive";

/** A bad option or contract. The message holds a code and a file name only. */
export class RoundtripInputError extends Error {
  readonly code: RoundtripInputErrorCode;

  constructor(code: RoundtripInputErrorCode, file?: string) {
    super(file === undefined ? code : `${code}: ${file}`);
    this.name = "RoundtripInputError";
    this.code = code;
  }
}

/**
 * A TransformError's code and path. It is matched by name so a transform
 * built against another copy of the class still reports its code.
 */
function transformErrorOf(
  error: unknown,
): { code: string; path: string } | null {
  if (!(error instanceof Error) || error.name !== "TransformError") return null;
  const { code, path } = error as Error & { code?: unknown; path?: unknown };
  if (typeof code !== "string") return null;
  return { code, path: typeof path === "string" ? path : "" };
}

interface NamespaceState {
  readonly ns: string;
  readonly kind: RoundtripModelKind;
  readonly namespace: RoundtripNamespace;
  /** What the contract declares, for value-free paths; null keeps v1's paths. */
  readonly declared: DeclaredNames | null;
  documents: number;
  failures: number;
  keyCheckRejects: number;
  model?: { ok: true; value: unknown } | { ok: false; error: unknown };
}

export async function runRoundtrip<Model, Row>(
  input: AsyncIterable<Uint8Array>,
  options: RoundtripOptions<Model, Row>,
): Promise<RoundtripReport> {
  if (options.relation !== RELATION_V1) {
    throw new RoundtripInputError("relation-unsupported");
  }
  const sampleCap = options.sampleCap ?? DEFAULT_SAMPLE_CAP;
  if (!Number.isSafeInteger(sampleCap) || sampleCap < 0) {
    throw new RoundtripInputError("sample-cap-invalid");
  }
  const transform = (options.transform ?? D2_TRANSFORM) as RoundtripTransform<
    Model,
    Row
  >;
  const contracts = loadCodeContracts(
    options.contractsDir ?? CODE_CONTRACTS,
    (code, file) => new RoundtripInputError(code, file),
  );
  const idOf = documentIds();

  const namespaces = new Map<string, NamespaceState>();
  const systemSkipped = new Map<string, number>();
  const failureKinds: Record<RoundtripFailureKind, number> = {
    "malformed-source": 0,
    "transform-error": 0,
    "not-equivalent": 0,
  };
  const sample: RoundtripFailure[] = [];
  let documents = 0;
  let checked = 0;
  let equal = 0;
  let excluded = 0;
  let failures = 0;
  let keyCheckRejects = 0;
  let oplogEntries = 0;

  const stateOf = (db: string, collection: string): NamespaceState => {
    const ns = `${db}.${collection}`;
    let state = namespaces.get(ns);
    if (state === undefined) {
      const { kind, contract, declared } = resolveNamespace(
        contracts,
        db,
        collection,
      );
      state = {
        ns,
        kind,
        namespace: { db, collection, contract },
        declared,
        documents: 0,
        failures: 0,
        keyCheckRejects: 0,
      };
      namespaces.set(ns, state);
    }
    return state;
  };

  const modelOf = (state: NamespaceState): Model => {
    if (state.model === undefined) {
      try {
        state.model = { ok: true, value: transform.model(state.namespace) };
      } catch (error) {
        state.model = { ok: false, error };
      }
    }
    if (!state.model.ok) throw state.model.error;
    return state.model.value as Model;
  };

  const record = (state: NamespaceState, failure: RoundtripFailure) => {
    failures += 1;
    state.failures += 1;
    failureKinds[failure.kind] += 1;
    if (sample.length < sampleCap) sample.push(failure);
  };

  const check = (
    db: string,
    collection: string,
    raw: Uint8Array,
    offset: number,
  ) => {
    const state = stateOf(db, collection);
    state.documents += 1;
    documents += 1;
    if (state.kind === "excluded") {
      excluded += 1;
      return;
    }
    const { ns } = state;
    try {
      validateDocument(raw);
    } catch {
      record(state, {
        kind: "malformed-source",
        ns,
        id: null,
        offset,
        code: null,
        diffs: [],
        diff_count: 0,
      });
      return;
    }
    const id = idOf(raw);
    let rebuilt: Uint8Array;
    try {
      const model = modelOf(state);
      const rows = transform.toPg(raw, model);
      if (
        transform.keyCheck !== undefined &&
        !transform.keyCheck(rows, model)
      ) {
        keyCheckRejects += 1;
        state.keyCheckRejects += 1;
      }
      rebuilt = transform.toMongo(rows, model);
      if (!(rebuilt instanceof Uint8Array)) throw new TypeError("not bytes");
    } catch (error) {
      const known = transformErrorOf(error) ?? {
        code: "unexpected",
        path: "",
      };
      record(state, {
        kind: "transform-error",
        ns,
        id,
        offset,
        code: known.code,
        diffs: [{ path: known.path, kind: known.code }],
        diff_count: 1,
      });
      return;
    }
    checked += 1;
    const result = equivalentV1(raw, rebuilt);
    if (result.equal) {
      equal += 1;
      return;
    }
    const { declared } = state;
    record(state, {
      kind: "not-equivalent",
      ns,
      id,
      offset,
      code: null,
      diffs: result.diffs.slice(0, DIFF_CAP).map((diff) => ({
        path: declared === null ? diff.path : reportPath(declared, diff.path),
        kind: diff.kind,
      })),
      diff_count: result.diffs.length,
    });
  };

  const canary = options.canary ?? null;
  const isCanary = (db: string, collection: string) =>
    canary !== null && db === CANARY_DB && collection === CANARY_COLLECTION;

  for await (const event of readArchive(archiveSource(input))) {
    if (event.kind === "prelude") {
      if (event.prelude.namespaces.some((n) => isCanary(n.db, n.collection))) {
        throw new RoundtripInputError("canary-namespace-in-archive");
      }
      continue;
    }
    if (event.kind === "oplog") {
      oplogEntries += 1;
      continue;
    }
    if (event.kind !== "document") continue;
    if (isCanary(event.db, event.collection)) {
      throw new RoundtripInputError("canary-namespace-in-archive");
    }
    if (SYSTEM_DATABASES.has(event.db)) {
      const ns = `${event.db}.${event.collection}`;
      systemSkipped.set(ns, (systemSkipped.get(ns) ?? 0) + 1);
      continue;
    }
    check(event.db, event.collection, event.bytes, event.offset);
  }
  for (const [index, raw] of (canary ?? []).entries()) {
    check(CANARY_DB, CANARY_COLLECTION, raw, index);
  }

  return {
    relation: RELATION_V1,
    disposition: "none",
    contracts: contracts.size,
    documents,
    checked,
    equal,
    excluded,
    failures,
    failure_kinds: failureKinds,
    key_check_rejects: keyCheckRejects,
    canary_documents: canary?.length ?? 0,
    oplog_entries: oplogEntries,
    namespaces: [...namespaces.values()].map((state) => ({
      ns: state.ns,
      model: state.kind,
      documents: state.documents,
      failures: state.failures,
      key_check_rejects: state.keyCheckRejects,
    })),
    system_skipped: [...systemSkipped].map(([ns, count]) => ({
      ns,
      documents: count,
    })),
    sample_cap: sampleCap,
    sample,
  };
}
