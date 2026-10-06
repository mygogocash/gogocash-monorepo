// Frozen counts in the D3 verify suite (#3022, plan section 6 step 3, and
// section 6.1: the counts recorded after the restore are asserted again at
// the end of the census, the ETL and the verify).
//
// Founder decision on #3022 (2026-10-04, option B, archive + target): per
// loaded namespace these must all be equal:
//   - the load report's archive_documents, recorded at load, and the parent
//     rows it says the load copied (`rows` of the parent table);
//   - the documents the verify reads from the archive a second time;
//   - the parent table's count(*) at verify start, read once the prelude has
//     named the tables and before the first document;
//   - the parent table's count(*) read again after the last verify check, so
//     a parent row inserted or deleted while the verify ran fails the check.
//     That proves only that no loaded namespace's parent-table row count
//     changed: an UPDATE, a delete balanced by an insert, and a write to any
//     other table (a child table, a table of a namespace nothing was loaded
//     from, the link-owner table, the anomaly register) are not seen;
//   - with --frozen-counts, the file's count: a value-free {ns: count} of
//     the archive's raw documents, for example rehearsal 3's mongod restored
//     from the same archive WITHOUT --oplogReplay, counted with mongosh. A
//     restore with --oplogReplay (migration-census.yml makes one) holds the
//     state at the dump's end, while the load writes the raw documents and
//     the stream replays the dump-window oplog later (section 6.1), so any
//     namespace written during the dump fails `frozen-file` against it. A
//     restore of an archive whose oplog is empty is the same either way.
// The restored-mongod countDocuments cross-check belongs to the census
// mongod slice (#3029), as decided for I6, and the rehearsal workflow does
// not change. Frozen-counts does not read census.json. That file now records
// an archive identity; the I3 comparison of it is the census cross-check
// (scripts/migration/lib/i3-census-cross-check.mjs, #3029).
//
// The loaded namespaces are the load report's contract and raw-only entries
// and every namespace the verify read a document of, as for I1. A namespace
// the file names that nothing was loaded from is compared with the archive's
// own documents in it, excluded and system namespaces included, so a file
// counted from another archive fails; a loaded namespace the file leaves out
// fails too.
//
// One failure per namespace, with an entry per difference: `load-report`,
// `load-rows`, `target-start`, `target-end` and `frozen-file`. A parent table
// that does not exist has no count, which equals no number. The report is
// value-free: namespaces, the parent table's qualified name, kinds and
// counts; id is null.

import { isReportableNamespace } from "../../../scripts/migration/lib/reporter.mjs";
import type { LoadReport } from "./load.ts";
import { qualifiedName, quoteTable, type LoaderPort, type QualifiedTable } from "./ports/types.ts";

/** A --frozen-counts file: namespace to documents. */
export type FrozenCounts = ReadonlyMap<string, number>;

/** What the check compared, value-free. */
export interface FrozenTotals {
  /** Loaded namespaces compared. */
  readonly namespaces: number;
  /** Their archive documents, which every count must equal. */
  readonly documents: number;
  /** True when a --frozen-counts file was compared too. */
  readonly file: boolean;
}

interface FrozenSample {
  readonly ns: string;
  readonly id: null;
  readonly path: string;
  readonly kind: string;
}

export interface FrozenInput {
  readonly loadReport: LoadReport;
  /** The documents the verify read per loaded namespace. */
  readonly archive: ReadonlyMap<string, number>;
  /** The archive's documents per namespace, loaded or not. */
  readonly seen: ReadonlyMap<string, number>;
  /** Each loaded namespace's parent table, where the plan has one. */
  readonly parents: ReadonlyMap<string, QualifiedTable>;
  /** count(*) at verify start and after the last check; null for a missing table. */
  readonly start: ReadonlyMap<string, number | null>;
  readonly end: ReadonlyMap<string, number | null>;
  readonly file: FrozenCounts | null;
}

const TABLES_SQL = `SELECT n.nspname::text AS schema_name, c.relname::text AS table_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relkind IN ('r', 'p')
   AND n.nspname IN (SELECT jsonb_array_elements_text($1::jsonb))`;

export async function countRows(port: LoaderPort, table: QualifiedTable): Promise<number> {
  const rows = await port.query(`SELECT count(*)::text AS n FROM ${quoteTable(table)}`);
  return Number(rows[0]?.n ?? Number.NaN);
}

/** count(*) of each namespace's parent table; null where the table does not exist. */
export async function countParents(
  port: LoaderPort,
  parents: ReadonlyMap<string, QualifiedTable>,
): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (parents.size === 0) return out;
  const schemas = JSON.stringify([...new Set([...parents.values()].map((table) => table.schema))].sort());
  const present = new Set<string>();
  for (const row of await port.query(TABLES_SQL, [schemas])) present.add(`${row.schema_name}.${row.table_name}`);
  for (const ns of [...parents.keys()].sort()) {
    const table = parents.get(ns)!;
    out.set(ns, present.has(qualifiedName(table)) ? await countRows(port, table) : null);
  }
  return out;
}

/**
 * A --frozen-counts file's JSON: an object of reportable namespaces to
 * non-negative safe integers. Null for anything else.
 */
export function parseFrozenCounts(text: string): FrozenCounts | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const out = new Map<string, number>();
  for (const [ns, count] of Object.entries(parsed)) {
    if (!isReportableNamespace(ns) || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      return null;
    }
    out.set(ns, count);
  }
  return out;
}

/** Compares every count; calls `fail` once per namespace that differs. */
export function compareFrozen(input: FrozenInput, fail: (entries: readonly FrozenSample[]) => void): FrozenTotals {
  const { archive, parents, start, end, file } = input;
  const reported = new Map(
    input.loadReport.namespaces
      .filter((entry) => entry.kind === "contract" || entry.kind === "raw-only")
      .map((entry) => [entry.ns, entry]),
  );
  const loaded = [...new Set([...reported.keys(), ...archive.keys()])].sort();
  let documents = 0;
  for (const ns of loaded) {
    const archived = archive.get(ns) ?? 0;
    documents += archived;
    const table = parents.get(ns);
    const path = table === undefined ? ns : qualifiedName(table);
    const kinds: string[] = [];
    const entry = reported.get(ns);
    if (entry === undefined || entry.archive_documents !== archived) kinds.push("load-report");
    if (entry !== undefined && (entry.rows?.[path] ?? 0) !== archived) kinds.push("load-rows");
    const atStart = start.get(ns) ?? null;
    if (atStart !== archived) kinds.push("target-start");
    if ((end.get(ns) ?? null) !== atStart) kinds.push("target-end");
    if (file !== null && file.get(ns) !== archived) kinds.push("frozen-file");
    if (kinds.length > 0) fail(kinds.map((kind) => ({ ns, id: null, path, kind })));
  }
  if (file !== null) {
    const isLoaded = new Set(loaded);
    for (const ns of [...file.keys()].sort()) {
      if (isLoaded.has(ns)) continue;
      if (file.get(ns) !== (input.seen.get(ns) ?? 0)) fail([{ ns, id: null, path: ns, kind: "frozen-file" }]);
    }
  }
  return { namespaces: loaded.length, documents, file: file !== null };
}
