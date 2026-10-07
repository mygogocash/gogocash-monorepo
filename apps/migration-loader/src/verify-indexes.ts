// I6, the constraint build and the sparse and partial unique counts, in the
// D3 verify suite (#3022, plan section 0 I6: "the constraint build is clean;
// for each sparse or partial unique, the Mongo indexed-document count equals
// the PG partial-index row count").
//
// The build: every load-report constraint that FAILed is `build-failed`, and
// every post-load step the plan builds (its sql is not null) without a PASS
// or FAIL entry in the load report is `build-missing`. A step the plan
// SKIPs (a unique whose partial filter the emitter cannot translate, say) is
// neither built nor compared, and is not a failure here: the load reports it.
//
// The counts: each built unique step whose CREATE UNIQUE INDEX has a WHERE
// (the sparse presence test, the translated partial filter, or both) is
// mapped to its contract index and compared. A unique over a Mixed or
// multi-typed path keys on the (type_class, canonical_value) expression
// (packages/db mongo-key.ts); only its predicate is counted, so it is
// compared like any other:
//   - the archive side is the #3029 census evaluator (uniqueMembership in
//     scripts/migration/lib/uniqueness.mjs: the census's own spec and
//     decision, so the census and this check cannot disagree on which
//     documents mongod indexes), run over each disposed archive document
//     whose toPg succeeded, that is exactly the documents the load wrote.
//     The count is taken after the disposition because the target holds
//     disposed rows. The plan's mongod count (hinted, on the ephemeral copy)
//     belongs to the census mongod slice (#3029);
//   - the target side looks the index up in pg_index by schema and name: no
//     such index on the parent table is `index-missing`, then
//     `index-not-unique`, `index-invalid`, or `index-not-partial` when it has
//     no predicate. Then count(*) runs over the parent table under the
//     index's own predicate (pg_get_expr of indpred), so a predicate that
//     drifted from the emitted one moves the count (`count`);
//   - an index the evaluator cannot evaluate (a filter operator or a key kind
//     it does not implement) is `not-evaluated`, which fails closed, and a
//     document whose key fields run through two different arrays, which
//     mongod refuses, makes its index `parallel-arrays`.
// Each step fails at most once, on the first of these in this order. Memory
// is two counters per compared index.
//
// The report stays value-free: the namespace, `<schema.table>:<index name>`
// (the contract index name for a compared unique) and a kind; id is null.

import type { ContractIndex } from "../../../packages/db/src/contract.ts";
import { pgName } from "../../../packages/db/src/ddl/identifiers.ts";
import { uniqueMembership } from "../../../scripts/migration/lib/uniqueness.mjs";
import type { LoadReport } from "./load.ts";
import { quoteTable, type LoaderPort, type QualifiedTable } from "./ports/types.ts";
import { indexStatementOf, type NamespaceTarget, type PostLoadStep, type TargetPlan } from "./target.ts";

export type IndexFailureKind =
  | "build-failed"
  | "build-missing"
  | "index-missing"
  | "index-not-unique"
  | "index-invalid"
  | "index-not-partial"
  | "not-evaluated"
  | "parallel-arrays"
  | "count";

interface IndexSample {
  readonly ns: string;
  readonly id: null;
  readonly path: string;
  readonly kind: IndexFailureKind;
}

/** A compared unique this check cannot map without guessing. Names only. */
export class IndexLayoutError extends Error {
  readonly code = "unsupported-layout";
  /** `<schema.table>:<step name>`. */
  readonly step: string;

  constructor(step: string) {
    super(`unsupported-layout: ${step}`);
    this.name = "IndexLayoutError";
    this.step = step;
  }
}

/** One sparse or partial unique, its evaluator and its archive-side counts. */
interface Compared {
  readonly step: PostLoadStep;
  readonly ns: string;
  readonly table: QualifiedTable;
  /** The Postgres index name. */
  readonly index: string;
  readonly path: string;
  readonly membership: ReturnType<typeof uniqueMembership>;
  indexed: number;
  parallel: number;
}

const stepKey = (kind: string, name: string, table: string | null) => `${kind}\u0000${name}\u0000${table ?? ""}`;
const pathOf = (table: string | null, name: string) => (table === null ? name : `${table}:${name}`);

const INDEX_SQL =
  "SELECT i.indisunique::text AS is_unique, i.indisvalid::text AS is_valid, " +
  "pg_get_expr(i.indpred, i.indrelid) AS pred " +
  "FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid " +
  "JOIN pg_namespace n ON n.oid = c.relnamespace " +
  "WHERE n.nspname = $1 AND c.relname = $2 AND i.indrelid = to_regclass($3)";

/**
 * The contract index a unique step builds: by name for a deferral-list
 * unique built as live (its step name is the contract index name), else by
 * the emitter's index name, `<parent>__<index name>` through pgName, for a
 * unique the contract already declares live.
 */
function contractIndexOf(target: NamespaceTarget, step: PostLoadStep, pgIndex: string): ContractIndex | undefined {
  const uniques = (target.contract?.indexes ?? []).filter((index) => index.unique);
  if (step.name !== pgIndex) return uniques.find((index) => index.name === step.name);
  return uniques.find((index) => pgName(`${target.table}__${index.name}`) === pgIndex);
}

export class IndexCheck {
  /** The sparse and partial uniques compared. */
  readonly indexes: number;
  private readonly fail: (entry: IndexSample) => void;
  /** Every step the plan builds. */
  private readonly built: readonly PostLoadStep[];
  private readonly compared: readonly Compared[];
  private readonly byNs = new Map<string, Compared[]>();
  /** schema.table of every parent table to its namespace. */
  private readonly nsOfTable = new Map<string, string>();

  /** Throws IndexLayoutError for a compared unique it cannot map to its contract index. */
  constructor(plan: Pick<TargetPlan, "postLoad" | "targets">, fail: (entry: IndexSample) => void) {
    this.fail = fail;
    const parents = new Map<string, NamespaceTarget>();
    for (const target of plan.targets) {
      parents.set(`${target.schema}.${target.table}`, target);
      this.nsOfTable.set(`${target.schema}.${target.table}`, target.ns);
    }
    this.built = plan.postLoad.filter((step) => step.sql !== null);
    const compared: Compared[] = [];
    for (const step of this.built) {
      if (step.kind !== "unique") continue;
      const statement = indexStatementOf(step.sql!);
      if (statement === null || !statement.unique || !statement.where) continue;
      const label = pathOf(step.table, step.name);
      const target = step.table === null ? undefined : parents.get(step.table);
      if (
        target === undefined ||
        target.contract === null ||
        `${statement.schema}.${statement.table}` !== step.table
      ) {
        throw new IndexLayoutError(label);
      }
      const index = contractIndexOf(target, step, statement.name);
      if (index === undefined) throw new IndexLayoutError(label);
      const entry: Compared = {
        step,
        ns: target.ns,
        table: { schema: statement.schema, table: statement.table },
        index: statement.name,
        path: pathOf(step.table, index.name),
        membership: uniqueMembership(index),
        indexed: 0,
        parallel: 0,
      };
      compared.push(entry);
      const list = this.byNs.get(target.ns) ?? [];
      list.push(entry);
      this.byNs.set(target.ns, list);
    }
    this.compared = compared;
    this.indexes = compared.length;
  }

  /** Counts one disposed archive document the load wrote (its toPg succeeded). */
  document(ns: string, disposed: Uint8Array): void {
    for (const entry of this.byNs.get(ns) ?? []) {
      if (entry.membership.reason !== null) continue;
      const status = entry.membership.indexes(disposed);
      if (status === "indexed") entry.indexed += 1;
      else if (status === "parallel") entry.parallel += 1;
    }
  }

  /** The build against the load report, then each compared index against the target. */
  async finish(port: LoaderPort, loadReport: LoadReport): Promise<void> {
    const nsOf = (table: string | null) => (table === null ? "*" : (this.nsOfTable.get(table) ?? "*"));
    const failed = new Set<string>();
    const reported = new Map<string, { result: string; reason: string | null }>();
    for (const constraint of loadReport.constraints) {
      const key = stepKey(constraint.kind, constraint.name, constraint.table);
      reported.set(key, { result: constraint.result, reason: constraint.reason });
      if (constraint.result === "FAIL") {
        failed.add(key);
        this.fail({
          ns: nsOf(constraint.table),
          id: null,
          path: pathOf(constraint.table, constraint.name),
          kind: "build-failed",
        });
        continue;
      }
      // Q4: a unique held until status --wait-past is not missing and is not compared.
      if (constraint.result === "SKIPPED" && constraint.reason === "deferred-empty-oplog") {
        failed.add(key);
      }
    }
    for (const step of this.built) {
      const key = stepKey(step.kind, step.name, step.table);
      const entry = reported.get(key);
      if (entry?.result === "PASS" || entry?.result === "FAIL") continue;
      if (failed.has(key)) continue;
      failed.add(key);
      this.fail({ ns: nsOf(step.table), id: null, path: pathOf(step.table, step.name), kind: "build-missing" });
    }

    for (const entry of this.compared) {
      if (failed.has(stepKey(entry.step.kind, entry.step.name, entry.step.table))) continue;
      const kind = await this.compare(port, entry);
      if (kind !== null) this.fail({ ns: entry.ns, id: null, path: entry.path, kind });
    }
  }

  private async compare(port: LoaderPort, entry: Compared): Promise<IndexFailureKind | null> {
    const rows = await port.query(INDEX_SQL, [entry.table.schema, entry.index, quoteTable(entry.table)]);
    const found = rows[0];
    if (found === undefined) return "index-missing";
    if (found.is_unique !== "true") return "index-not-unique";
    if (found.is_valid !== "true") return "index-invalid";
    // The predicate is Postgres's own deparse of the index on the target.
    const pred = found.pred;
    if (pred === null || pred === undefined || pred === "") return "index-not-partial";
    if (entry.membership.reason !== null) return "not-evaluated";
    if (entry.parallel > 0) return "parallel-arrays";
    const counted = await port.query(`SELECT count(*)::text AS n FROM ${quoteTable(entry.table)} WHERE ${pred}`);
    return Number(counted[0]?.n ?? Number.NaN) === entry.indexed ? null : "count";
  }
}
