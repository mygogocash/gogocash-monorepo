// The D3 load (#3022, plan §6): one mongodump archive into an empty Postgres
// target, never skipping a row.
//
//   1. The #3046 reader streams the archive; its prelude plans the target
//      (./target.ts). A target that already holds a planned table is refused
//      (LoaderUsageError target-not-empty). Extensions, then the pre-load
//      DDL, run; the catalog is read back.
//   2. Each document: admin, config and local are counted and skipped; a
//      view or an exclude-ephemeral collection is counted as excluded. Every
//      other document must pass validateDocument (malformed-source), the
//      disposition register (#3164; its DispositionError code or
//      unregistered-field) and D2 toPg (#3166; its TransformError code and
//      path). Its rows (parent, children, link owners, anomalies) are encoded
//      as COPY text against the catalog (unknown-cell, missing-cell,
//      copy-nul, cell-type) and spooled under their table's primary key.
//      Any of these stops the run at that document.
//      A document whose key D1's key CHECK refuses (keyPassesCheck false) is
//      not spooled; the run reads on, so a malformed document later in the
//      archive is still the reported failure, and fails with key-check
//      before any COPY.
//   3. T0 is the latest oplog ts in the archive (compareTs). With an empty
//      archive oplog, T0 is the archive key's stamp minus 10 minutes, as
//      { t, i: 0 } ('archive-key-minus-10m', plan §6.1), or none without a
//      key ('empty-oplog', which only a pglite run can reach: --target psql
//      requires --archive-key). Every parent row gets _src_ts = (t << 32) | i
//      of T0, or NULL when there is none; _migrated_at stays NULL.
//   4. Each table is COPYed in primary-key order (UTF-8 byte order, as
//      COLLATE "C"), one COPY per table; the first COPY failure stops the
//      run.
//   5. The post-load steps run in plan order (index, unique, trigger,
//      write-rules); every step runs and is reported, and any FAIL fails the
//      run.
//
// The report and every error are value-free: codes, namespaces, schema,
// table and column names, declared paths, archive offsets, SQLSTATEs and
// per-run HMAC ids (documentIds). Never a value or a server message.

import { performance } from "node:perf_hooks";

import {
  applyDisposition,
  type DispositionRegister,
} from "../../../packages/data-model/src/apply-disposition.ts";
import { archiveSource, compareTs, readArchive, type OplogTs, type Prelude } from "../../../packages/data-model/src/archive/index.ts";
import { validateDocument } from "../../../packages/data-model/src/bson-walk.ts";
import { RELATION_V1 } from "../../../packages/data-model/src/equivalence.ts";
import { documentIds } from "../../../packages/data-model/src/roundtrip/hmac-id.ts";
import type { PgCell, PgRows } from "../../../packages/data-model/src/transform/rows.ts";
import { keyPassesCheck, toPg } from "../../../packages/data-model/src/transform/to-pg.ts";
import type { Contract } from "../../../packages/db/src/contract.ts";
import type { Domains } from "../../../packages/db/src/ddl/domains.ts";
import { readCatalog } from "./catalog.ts";
import { encodeCopyLine } from "./copy-text.ts";
import { KEY_SEPARATOR, keyOf, rowKey } from "./keys.ts";
import { asPortError, PortError, qualifiedName, quoteIdent, type CatalogColumn, type LoaderPort, type PgColumnType, type QualifiedTable } from "./ports/types.ts";
import { createSortedSpool, type SortedSpool } from "./spool.ts";
import { ddlStatements, planTarget, type NamespaceTarget, type PlannedTable, type TargetPlan } from "./target.ts";

export interface LoadOptions {
  readonly archive: AsyncIterable<Uint8Array>;
  readonly port: LoaderPort;
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
  readonly register: DispositionRegister;
  readonly hmacKey?: Uint8Array;
  /** The application database; only its collections get their contracts. */
  readonly expectDb: string;
  /** Where the spool's private directory is made. */
  readonly spoolDir: string;
  /** At least 32 random bytes; the HMAC ids in the report are under it. */
  readonly runKey: Uint8Array;
  readonly scope?: "all" | "present";
  /**
   * Epoch milliseconds of the archive key's UTC stamp (archiveStampFromKey).
   * It sets T0 only when the archive has no oplog (plan §6.1).
   */
  readonly archiveTime?: number;
  /**
   * Q4 empty-oplog fallback: skip unique post-load steps as
   * `deferred-empty-oplog` so I6 does not compare them until
   * `apply-uniques` after `status --wait-past`.
   */
  readonly deferUniques?: boolean;
  /** Milliseconds, monotonic; default performance.now. */
  readonly clock?: () => number;
}

export type NamespaceKind = "contract" | "raw-only" | "excluded" | "system";

export interface NamespaceReport {
  readonly ns: string;
  readonly kind: NamespaceKind;
  /** The contract's collection_disposition; null without a contract. */
  readonly disposition: string | null;
  readonly archive_documents: number;
  /** schema.table to the rows this namespace loaded into it. */
  readonly rows: Record<string, number>;
}

export interface ConstraintReport {
  readonly kind: "index" | "unique" | "trigger" | "write-rules";
  readonly name: string;
  readonly table: string | null;
  readonly result: "PASS" | "FAIL" | "SKIPPED";
  readonly sqlstate: string | null;
  /** The skip code, or the port's error code for a FAIL; null for a PASS. */
  readonly reason: string | null;
}

export interface LoadFailure {
  readonly code: string;
  readonly ns: string | null;
  /** `hmac:<64 hex>` of the document's _id; null when there is no document or no readable _id. */
  readonly id: string | null;
  /** The document's byte offset in the decompressed archive. */
  readonly offset: number | null;
  /** A declared path, register path or column name; never a value. */
  readonly path: string | null;
  /** schema.table. */
  readonly table: string | null;
  readonly sqlstate: string | null;
  /** The post-load step's name for a constraint-failed; null otherwise. */
  readonly constraint: string | null;
}

export interface LoadReport {
  readonly version: 1;
  readonly result: "PASS" | "FAIL";
  readonly relation: typeof RELATION_V1;
  readonly archive: {
    readonly server_version: string | null;
    readonly tool_version: string | null;
    /** Namespaces listed in the prelude. */
    readonly namespaces: number;
  };
  readonly t0: OplogTs | null;
  readonly t0_source: "last-oplog-ts" | "archive-key-minus-10m" | "empty-oplog";
  readonly namespaces: readonly NamespaceReport[];
  readonly constraints: readonly ConstraintReport[];
  readonly deferred_to_flip: Record<string, number>;
  readonly failure: LoadFailure | null;
  readonly timings: {
    readonly t_etl_ms: number;
    readonly read_transform_ms: number;
    readonly copy_ms: number;
    readonly post_load_ms: number;
  };
}

/** The run was refused before any write: the CLI exits USAGE. */
export class LoaderUsageError extends Error {
  readonly code: "target-not-empty";

  constructor(code: "target-not-empty") {
    super(code);
    this.name = "LoaderUsageError";
    this.code = code;
  }
}

/** Internal: the first failure, carried to the report. */
class StopRun extends Error {
  readonly failure: LoadFailure;

  constructor(failure: LoadFailure) {
    super(failure.code);
    this.name = "StopRun";
    this.failure = failure;
  }
}

const stop = (failure: Partial<LoadFailure> & { code: string }): never => {
  throw new StopRun({
    ns: null,
    id: null,
    offset: null,
    path: null,
    table: null,
    sqlstate: null,
    constraint: null,
    ...failure,
  });
};

/** A coded error from another module, matched by name so no class identity is assumed. */
function coded(error: unknown, name: string): (Error & { code: string; path?: string; column?: string }) | null {
  return error instanceof Error && error.name === name && typeof (error as { code?: unknown }).code === "string"
    ? (error as Error & { code: string })
    : null;
}

const INT64_MAX = (1n << 63n) - 1n;
/** Plan §6.1: with an empty archive oplog, the start is the key's stamp minus 10 minutes. */
const EMPTY_OPLOG_LEAD_SECONDS = 600;

/** T0 for an archive without an oplog, from the key's stamp; a fixed code on a bad time. */
function startFromArchiveTime(archiveTime: number): OplogTs {
  const t = Number.isSafeInteger(archiveTime) ? Math.floor(archiveTime / 1000) - EMPTY_OPLOG_LEAD_SECONDS : -1;
  if (t < 0 || t > 0xffff_ffff) throw new RangeError("archive-time-invalid");
  return { t, i: 0 };
}
const PREFIX_WIDTH = 6;
const SRC_TS = "_src_ts";

interface TableInfo {
  readonly table: PlannedTable;
  readonly name: string;
  readonly prefix: string;
  /** Columns the line carries, in catalog order, without _src_ts. */
  readonly columns: readonly CatalogColumn[];
  readonly names: ReadonlySet<string>;
  readonly primaryKey: readonly string[];
  readonly types: ReadonlyMap<string, PgColumnType>;
  /** Parents get _src_ts appended at COPY time. */
  readonly stamped: boolean;
  spooled: number;
  copied: boolean;
}

interface NamespaceState {
  readonly ns: string;
  readonly kind: NamespaceKind;
  readonly disposition: string | null;
  readonly target: NamespaceTarget | null;
  documents: number;
  /** table -> rows spooled. */
  readonly spooled: Map<string, number>;
}

async function assertTargetEmpty(port: LoaderPort, plan: TargetPlan): Promise<void> {
  const existing = new Set(
    (
      await port.query(
        "SELECT schemaname::text AS schema_name, tablename::text AS table_name FROM pg_catalog.pg_tables",
      )
    ).map((row) => `${row.schema_name}.${row.table_name}`),
  );
  if (plan.tables.some((table) => existing.has(qualifiedName(table)))) {
    throw new LoaderUsageError("target-not-empty");
  }
}

const QUALIFIED_DDL =
  /^(CREATE TABLE|CREATE (?:OR REPLACE )?FUNCTION) ("(?:[^"]|"")+")\.("(?:[^"]|"")+")/;

function unquoteIdent(quoted: string): string {
  return quoted.slice(1, -1).replaceAll('""', '"');
}

/** Value-free DDL label: kind plus schema.table/function when the statement names one. */
export function ddlKind(sql: string): string {
  const qualified = QUALIFIED_DDL.exec(sql);
  if (qualified !== null) {
    const kind = qualified[1]!.startsWith("CREATE TABLE") ? "CREATE TABLE" : "CREATE FUNCTION";
    return `${kind} ${unquoteIdent(qualified[2]!)}.${unquoteIdent(qualified[3]!)}`;
  }
  if (sql.startsWith("CREATE SCHEMA")) return "CREATE SCHEMA";
  if (sql.startsWith("CREATE OR REPLACE FUNCTION") || sql.startsWith("CREATE FUNCTION")) return "CREATE FUNCTION";
  if (sql.startsWith("CREATE TABLE")) return "CREATE TABLE";
  return "DDL";
}

/**
 * The load-window GRANT CREATE on identity must still hold on this session
 * before the first CREATE TABLE. Docker-exec probes can succeed while the
 * host node-pg session does not.
 */
export async function assertSchemaCreate(port: LoaderPort): Promise<void> {
  const found = await port.query(
    "SELECT has_schema_privilege(current_user, 'identity', 'CREATE')::text AS can_create",
  );
  const can = found[0]?.can_create;
  if (can !== "t" && can !== "true") throw new PortError("exec-failed", "42501");
}

const portFailure = (error: unknown, failure: Partial<LoadFailure>): never => {
  const port = asPortError(error);
  if (port !== null) return stop({ ...failure, code: port.code, sqlstate: port.sqlstate });
  throw error;
};

/**
 * Founder/postgres creates the plan extensions first. The loader still
 * issues CREATE EXTENSION IF NOT EXISTS; on a least-privilege etl_loader
 * session that is 42501 even when the extension is already installed.
 * Missing extensions stay fail-closed.
 */
export async function ensurePlanExtension(port: LoaderPort, extension: string): Promise<void> {
  try {
    await port.exec(`CREATE EXTENSION IF NOT EXISTS ${quoteIdent(extension)};`);
    return;
  } catch (error) {
    const failed = asPortError(error);
    if (failed?.sqlstate !== "42501") throw error;
  }
  const found = await port.query("SELECT extname::text AS extname FROM pg_catalog.pg_extension");
  if (!found.some((row) => row.extname === extension)) throw new PortError("exec-failed", "42501");
}

const CREATE_SCHEMA = /^CREATE SCHEMA IF NOT EXISTS ("(?:[^"]|"")+")\s*;\s*$/;

/**
 * roles.sql already created the D1 schemas. CREATE SCHEMA IF NOT EXISTS as
 * etl_loader is still 42501 on Postgres 18 even when the schema exists
 * (privilege is checked first). Skip that when pg_namespace already has
 * the name. The skip matches a single CREATE SCHEMA statement only: a blob
 * that also CREATE TABLEs must not succeed as a schema skip. A missing
 * schema (raw__*) stays fail-closed.
 */
export async function ensurePlanSchema(port: LoaderPort, sql: string): Promise<void> {
  try {
    await port.exec(sql);
    return;
  } catch (error) {
    const failed = asPortError(error);
    if (failed?.sqlstate !== "42501") throw error;
  }
  const quoted = CREATE_SCHEMA.exec(sql)?.[1];
  if (quoted === undefined) throw new PortError("exec-failed", "42501");
  const name = quoted.slice(1, -1).replaceAll('""', '"');
  const found = await port.query("SELECT nspname::text AS nspname FROM pg_catalog.pg_namespace");
  if (!found.some((row) => row.nspname === name)) throw new PortError("exec-failed", "42501");
}

export async function loadArchive(options: LoadOptions): Promise<LoadReport> {
  const clock = options.clock ?? (() => performance.now());
  const started = clock();
  const { port, expectDb } = options;
  const idOf = documentIds(options.runKey);
  const keyStart = options.archiveTime === undefined ? null : startFromArchiveTime(options.archiveTime);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  let prelude: Prelude | null = null;
  let plan: TargetPlan | null = null;
  let spool: SortedSpool | null = null;
  let failure: LoadFailure | null = null;
  let latest: OplogTs | null = null;
  const constraints: ConstraintReport[] = [];
  const namespaces = new Map<string, NamespaceState>();
  const tables = new Map<string, TableInfo>();
  const byPrefix = new Map<string, TableInfo>();
  const timings = { read_transform_ms: 0, copy_ms: 0, post_load_ms: 0 };

  const contractDisposition = (db: string, collection: string): string | null => {
    if (db !== expectDb) return null;
    const contract = options.contracts.find(
      (found) =>
        found.namespace.collection === collection && (found.namespace.db === null || found.namespace.db === expectDb),
    );
    return contract?.collection_disposition ?? null;
  };

  const stateOf = (db: string, collection: string, isView: boolean): NamespaceState => {
    const ns = `${db}.${collection}`;
    const known = namespaces.get(ns);
    if (known !== undefined) return known;
    let resolved;
    try {
      resolved = plan!.resolve(db, collection);
    } catch (error) {
      const planError = coded(error, "TargetPlanError");
      if (planError === null) throw error;
      return stop({ code: planError.code, ns });
    }
    const target = resolved.kind === "contract" || resolved.kind === "raw-only" ? (resolved as NamespaceTarget) : null;
    const state: NamespaceState = {
      ns,
      kind: resolved.kind,
      disposition: isView || resolved.kind === "system" ? null : contractDisposition(db, collection),
      target,
      documents: 0,
      spooled: new Map(),
    };
    if (target !== null) {
      state.spooled.set(`${target.schema}.${target.table}`, 0);
      for (const slot of target.model.slots) {
        if (slot.shape.kind === "children") state.spooled.set(`${target.schema}.${slot.shape.child.table}`, 0);
      }
    }
    namespaces.set(ns, state);
    return state;
  };

  /** Encodes one row against its table and spools it under its key. */
  const spoolRow = async (
    state: NamespaceState,
    table: QualifiedTable,
    cells: Readonly<Record<string, PgCell>>,
    at: { id: string | null; offset: number },
    parentKey: string | null,
  ) => {
    const name = qualifiedName(table);
    const info = tables.get(name);
    const where = { ns: state.ns, id: at.id, offset: at.offset, table: name };
    if (info === undefined) return stop({ ...where, code: "table-unplanned" });
    for (const cell of Object.keys(cells)) {
      if (!info.names.has(cell)) stop({ ...where, code: "unknown-cell", path: cell });
    }
    for (const column of info.columns) {
      // COPY has no per-row DEFAULT: a NOT NULL column needs its cell.
      const cell = cells[column.name];
      if (column.notNull && (cell === undefined || cell === null)) stop({ ...where, code: "missing-cell", path: column.name });
    }
    let line: string;
    let key: string;
    try {
      line = encodeCopyLine(cells, info.columns);
      key = parentKey ?? keyOf(cells, info.primaryKey, info.types);
    } catch (error) {
      const known = coded(error, "CopyTextError") ?? coded(error, "KeyError");
      if (known === null) throw error;
      return stop({ ...where, code: known.code, path: known.column ?? null });
    }
    await spool!.add(`${info.prefix}${KEY_SEPARATOR}${key}`, encoder.encode(line));
    info.spooled += 1;
    state.spooled.set(name, (state.spooled.get(name) ?? 0) + 1);
  };

  const events = readArchive(archiveSource(options.archive))[Symbol.asyncIterator]();
  try {
    const next = async () => {
      try {
        return await events.next();
      } catch (error) {
        const archive = coded(error, "ArchiveError") as (Error & { code: string; offset?: number }) | null;
        if (archive !== null) return stop({ code: `archive-${archive.code}`, offset: archive.offset ?? null });
        if (coded(error, "BsonWalkError") !== null) return stop({ code: "archive-malformed-oplog" });
        const fsCode = (error as { code?: unknown } | null)?.code;
        if (typeof fsCode === "string" && /^E[A-Z]+$/.test(fsCode)) return stop({ code: "archive-unreadable" });
        throw error;
      }
    };

    const first = await next();
    if (first.done || first.value.kind !== "prelude") return stop({ code: "archive-no-prelude" });
    prelude = first.value.prelude;
    if (!prelude.namespaces.some((ns) => ns.db === expectDb)) stop({ code: "expect-db-absent" });

    try {
      plan = planTarget({
        contracts: options.contracts,
        domains: options.domains,
        expectDb,
        namespaces: prelude.namespaces,
        scope: options.scope ?? "all",
      });
    } catch (error) {
      const planError = coded(error, "TargetPlanError") ?? coded(error, "DomainError");
      if (planError === null) throw error;
      stop({ code: planError.code });
    }
    await assertTargetEmpty(port, plan!);
    for (const extension of plan!.extensions) {
      try {
        await ensurePlanExtension(port, extension);
      } catch (error) {
        portFailure(error, { table: `EXTENSION ${extension}` });
      }
    }
    let createWindowChecked = false;
    for (const chunk of plan!.preLoad) {
      for (const statement of ddlStatements(chunk)) {
        try {
          if (statement.startsWith("CREATE SCHEMA")) await ensurePlanSchema(port, statement);
          else {
            if (!createWindowChecked && statement.startsWith("CREATE TABLE")) {
              createWindowChecked = true;
              try {
                await assertSchemaCreate(port);
              } catch (error) {
                portFailure(error, { table: "identity CREATE" });
              }
            }
            await port.exec(statement);
          }
        } catch (error) {
          portFailure(error, { table: ddlKind(statement) });
        }
      }
    }
    const catalog = await readCatalog(port, plan!.tables).catch((error: unknown) => {
      const known = coded(error, "CatalogError") as (Error & { code: string; at: string }) | null;
      if (known === null) throw error;
      return stop({ code: known.code, table: known.at });
    });
    plan!.tables.forEach((table, index) => {
      const name = qualifiedName(table);
      const found = catalog.get(name)!;
      const stamped = table.role === "parent";
      if (stamped && !found.columns.some((column) => column.name === SRC_TS)) stop({ code: "src-ts-missing", table: name });
      const columns = found.columns.filter((column) => !stamped || column.name !== SRC_TS);
      const info: TableInfo = {
        table,
        name,
        prefix: String(index).padStart(PREFIX_WIDTH, "0"),
        columns,
        names: new Set(columns.map((column) => column.name)),
        primaryKey: found.primaryKey,
        types: new Map(found.columns.map((column) => [column.name, column.type])),
        stamped,
        spooled: 0,
        copied: false,
      };
      tables.set(name, info);
      byPrefix.set(info.prefix, info);
    });
    for (const ns of prelude.namespaces) stateOf(ns.db, ns.collection, ns.type === "view");

    // Read, check, transform and spool every document.
    spool = await createSortedSpool(options.spoolDir);
    const readStart = clock();
    let keyCheck: LoadFailure | null = null;
    for (;;) {
      const item = await next();
      if (item.done) break;
      const event = item.value;
      if (event.kind === "oplog") {
        if (latest === null || compareTs(event.markers.ts, latest) > 0) latest = event.markers.ts;
        continue;
      }
      if (event.kind !== "document") continue;
      const state = stateOf(event.db, event.collection, false);
      state.documents += 1;
      const target = state.target;
      if (target === null) continue;
      const { ns } = state;
      const { offset } = event;
      try {
        validateDocument(event.bytes);
      } catch {
        stop({ code: "malformed-source", ns, offset });
      }
      const id = idOf(event.bytes);
      let disposed: Uint8Array;
      try {
        disposed = applyDisposition(event.bytes, options.register, {
          collection: event.collection,
          ...(options.hmacKey === undefined ? {} : { hmacKey: options.hmacKey }),
        });
      } catch (error) {
        const disposition = coded(error, "DispositionError");
        if (disposition !== null) return stop({ code: disposition.code, ns, id, offset, path: disposition.path ?? null });
        // Its paths can hold a schema-like data name, so only the code leaves.
        if (coded(error, "UnregisteredFieldError") !== null) return stop({ code: "unregistered-field", ns, id, offset });
        if (error instanceof TypeError) return stop({ code: "collection-name-unsupported", ns, id, offset });
        if (coded(error, "BsonWalkError") !== null) return stop({ code: "malformed-source", ns, id, offset });
        throw error;
      }
      let rows: PgRows;
      try {
        rows = toPg(target.model, disposed);
      } catch (error) {
        const transform = coded(error, "TransformError");
        if (transform === null) throw error;
        return stop({ code: transform.code, ns, id, offset, path: transform.path === "" ? null : (transform.path ?? null) });
      }
      if (!keyPassesCheck(target.model, rows)) {
        keyCheck ??= {
          code: "key-check",
          ns,
          id,
          offset,
          path: "_id",
          table: `${target.schema}.${target.table}`,
          sqlstate: null,
          constraint: null,
        };
        continue;
      }
      const at = { id, offset };
      let parentKey: string;
      try {
        parentKey = rowKey(target.model, rows);
      } catch (error) {
        const known = coded(error, "KeyError");
        if (known === null) throw error;
        return stop({ code: known.code, ns, id, offset, path: known.column ?? null });
      }
      await spoolRow(state, { schema: target.schema, table: target.table }, rows.parent.cells, at, parentKey);
      for (const child of rows.children) {
        await spoolRow(state, { schema: target.schema, table: child.table }, child.cells, at, null);
      }
      for (const owner of rows.linkOwners) {
        await spoolRow(state, plan!.linkOwner, { mycashback_id: owner.mycashback_id, user_id: owner.user_id }, at, null);
      }
      for (const anomaly of rows.anomalies) {
        await spoolRow(
          state,
          plan!.anomalies,
          {
            collection: anomaly.collection,
            _id: anomaly._id,
            path: anomaly.path,
            f8_bits: anomaly.f8_bits,
            shortest_decimal: anomaly.shortest_decimal,
            proposed_minor: anomaly.proposed_minor,
            residue_class: anomaly.residue_class,
          },
          at,
          null,
        );
      }
    }
    timings.read_transform_ms = clock() - readStart;
    if (keyCheck !== null) stop(keyCheck);

    // COPY every table in key order.
    const copyStart = clock();
    let srcTs = "\\N";
    const t0 = latest ?? keyStart;
    if (t0 !== null) {
      const packed = (BigInt(t0.t) << 32n) | BigInt(t0.i);
      if (packed > INT64_MAX) stop({ code: "src-ts-range" });
      srcTs = packed.toString();
    }
    const owners = (table: string): string | null => {
      const found = [...namespaces.values()].filter((state) => (state.spooled.get(table) ?? 0) > 0);
      return found.length === 1 ? found[0]!.ns : null;
    };
    const iterator = spool.sorted()[Symbol.asyncIterator]();
    let current = await iterator.next();
    while (!current.done) {
      const prefix = current.value.key.slice(0, PREFIX_WIDTH);
      const info = byPrefix.get(prefix)!;
      const head = `${prefix}${KEY_SEPARATOR}`;
      const lines = async function* (): AsyncGenerator<string> {
        while (!current.done && current.value.key.startsWith(head)) {
          const line = decoder.decode(current.value.payload);
          yield info.stamped ? `${line}\t${srcTs}` : line;
          current = await iterator.next();
        }
      };
      const columns = [...info.columns.map((column) => column.name), ...(info.stamped ? [SRC_TS] : [])];
      let loaded = 0;
      try {
        loaded = await port.copyIn(info.table, columns, lines());
      } catch (error) {
        portFailure(error, { ns: owners(info.name), table: info.name });
      }
      if (!current.done && current.value.key.startsWith(head)) stop({ code: "copy-incomplete", table: info.name });
      if (loaded !== info.spooled) stop({ code: "copy-count", ns: owners(info.name), table: info.name });
      info.copied = true;
    }
    timings.copy_ms = clock() - copyStart;

    // The post-load steps: every one runs and is reported. `--defer-uniques`
    // holds unique builds under the empty-oplog fallback (Q4).
    const postStart = clock();
    for (const step of plan!.postLoad) {
      const base = { kind: step.kind, name: step.name, table: step.table };
      if (step.sql === null) {
        constraints.push({ ...base, result: "SKIPPED", sqlstate: null, reason: step.skip });
        continue;
      }
      if (options.deferUniques === true && step.kind === "unique") {
        constraints.push({ ...base, result: "SKIPPED", sqlstate: null, reason: "deferred-empty-oplog" });
        continue;
      }
      try {
        await port.exec(step.sql);
        constraints.push({ ...base, result: "PASS", sqlstate: null, reason: null });
      } catch (error) {
        const port = asPortError(error);
        if (port === null) throw error;
        constraints.push({ ...base, result: "FAIL", sqlstate: port.sqlstate, reason: port.code });
        failure ??= {
          code: "constraint-failed",
          ns: null,
          id: null,
          offset: null,
          path: null,
          table: step.table,
          sqlstate: port.sqlstate,
          constraint: step.name,
        };
      }
    }
    timings.post_load_ms = clock() - postStart;
  } catch (error) {
    if (!(error instanceof StopRun)) throw error;
    failure = error.failure;
  } finally {
    await spool?.dispose();
    // Best effort: release the archive source when the run stopped early.
    await events.return?.(undefined).catch(() => undefined);
  }

  return {
    version: 1,
    result: failure === null ? "PASS" : "FAIL",
    relation: RELATION_V1,
    archive: {
      server_version: prelude?.serverVersion ?? null,
      tool_version: prelude?.toolVersion ?? null,
      namespaces: prelude?.namespaces.length ?? 0,
    },
    t0: latest ?? keyStart,
    t0_source: latest !== null ? "last-oplog-ts" : keyStart !== null ? "archive-key-minus-10m" : "empty-oplog",
    namespaces: [...namespaces.values()].map((state) => ({
      ns: state.ns,
      kind: state.kind,
      disposition: state.disposition,
      archive_documents: state.documents,
      rows: Object.fromEntries(
        [...state.spooled].map(([table, spooled]) => [table, tables.get(table)?.copied === true ? spooled : 0]),
      ),
    })),
    constraints,
    deferred_to_flip: plan?.deferredToFlip ?? {},
    failure,
    timings: { t_etl_ms: clock() - started, ...timings },
  };
}
