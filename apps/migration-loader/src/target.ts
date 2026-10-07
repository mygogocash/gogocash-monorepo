// The target plan (#3022): what the loader creates before the load and what
// it builds after it, from the same emitter that writes the D1 draft DDL
// (packages/db generate-ddl buildDraft), so the loader and the draft cannot
// disagree on a table, a column or an index.
//
// Before the load, `extensions`: the extensions the planned contracts'
// indexes need (pg_trgm for a text index, plan §4), which load.ts creates
// with CREATE EXTENSION IF NOT EXISTS before any DDL, since a restored branch
// does not carry them. Then preLoad:
//   - CREATE SCHEMA for every planned schema, each followed by the
//     (type_class, canonical_value) key functions (packages/db mongo-key.ts):
//     a unique over a Mixed or multi-typed path, built after the load, keys
//     on them;
//   - each contract's CREATE TABLE statements (parent and child tables) from
//     emitContract().sql, with the primary key inline. Building the key after
//     the load would be faster, but D1 declares it inline and COPY then
//     refuses a duplicate key the moment it arrives; this is a documented
//     deviation from "every constraint after the load". D1 carries the D2
//     codec columns itself (#3026): _extra_bson on every table, <c>_neg_zero
//     and <c>__subtype beside the columns the codec writes them for;
//   - identity.mycashback_link_owner and sync.money_conversion_anomalies;
//   - a raw-only table in schema raw__<db> for every namespace no contract
//     covers in the expected database, keyed (id__t, id) like rawOnlyModel.
// After the load (postLoad), in this order:
//   - 'index': emitContract's CREATE INDEX statements;
//   - 'unique': emitContract's CREATE UNIQUE INDEX statements and its
//     keyIndexes (the class-key unique on a multi-typed _id among them,
//     raw-only tables included), then every [unique-not-live] index of the
//     deferral list, built as if live: the contract is emitted again with
//     that one index's source set to 'live' and the CREATE UNIQUE INDEX it
//     then produces is the step. An index the emitter still defers (a
//     partial filter it cannot translate, say) is SKIPPED with that reason
//     code;
//   - 'trigger': each contract's presence triggers;
//   - 'write-rules': the append-only triggers, which need both
//     terms_decisions and pdpa-consent.
// Every other deferral-list recipe (required, enum, min, max, match, ref,
// default-null, immutable, ttl) waits for the flip: it is counted in
// deferredToFlip and never applied.
//
// Scope 'all' plans every contract (the rehearsal target). Scope 'present'
// plans only the contracts whose namespace the archive's prelude lists,
// which keeps tests small; write rules are then SKIPPED unless both of their
// tables are planned.

import {
  OPLOG_COLLECTION,
  OPLOG_DB,
  type NamespaceMetadata,
} from "../../../packages/data-model/src/archive/read-archive.ts";
import {
  modelFor,
  rawOnlyModel,
  type TransformModel,
} from "../../../packages/data-model/src/transform/model.ts";
import type { Contract } from "../../../packages/db/src/contract.ts";
import { deferralDocument, type DeferralSource } from "../../../packages/db/src/ddl/deferral.ts";
import { resolveDomain, type Domains } from "../../../packages/db/src/ddl/domains.ts";
import { emitContract, type EmitResult } from "../../../packages/db/src/ddl/emit.ts";
import { pgName } from "../../../packages/db/src/ddl/identifiers.ts";
import { keyFunctions } from "../../../packages/db/src/ddl/mongo-key.ts";
import { anomaliesRegister, LINK_OWNER, linkOwnerTable } from "../../../packages/db/src/ddl/money.ts";
import { writeRules, type RuleTarget } from "../../../packages/db/src/ddl/triggers.ts";
import { quoteIdent, type QualifiedTable } from "./ports/types.ts";

export const RAW_ONLY_SCHEMA_PREFIX = "raw__";

export const SYSTEM_DATABASES: ReadonlySet<string> = new Set(["admin", "config", "local"]);
/** mongodump --oplog's namespace: its entries are oplog events, never rows. */
const isOplog = (db: string, collection: string) => db === OPLOG_DB && collection === OPLOG_COLLECTION;
const isSystem = (db: string, collection: string) => SYSTEM_DATABASES.has(db) || isOplog(db, collection);
const ANOMALIES: QualifiedTable = { schema: "sync", table: "money_conversion_anomalies" };
const WRITE_RULE_COLLECTIONS = ["terms_decisions", "pdpa-consent"] as const;

export interface NamespaceTarget {
  readonly ns: string;
  readonly kind: "contract" | "raw-only";
  readonly schema: string;
  /** The parent table: the emitter's name for a contract, pgName(collection) for raw-only. */
  readonly table: string;
  readonly model: TransformModel;
  readonly contract: Contract | null;
}

export type ResolvedNamespace = NamespaceTarget | { readonly kind: "excluded" | "system" };

export interface PostLoadStep {
  readonly kind: "index" | "unique" | "trigger" | "write-rules";
  /** The contract index name (unique), the Postgres index name (index), a label otherwise. */
  readonly name: string;
  /** schema.table, or null for write rules. */
  readonly table: string | null;
  readonly sql: string | null;
  /** The reason code when the step is SKIPPED; null when it runs. */
  readonly skip: string | null;
}

export interface PlannedTable extends QualifiedTable {
  readonly role: "parent" | "child" | "link-owner" | "anomalies";
}

export interface TargetPlan {
  /** The extensions the planned indexes need (emitContract().extensions), sorted. */
  readonly extensions: readonly string[];
  readonly preLoad: readonly string[];
  readonly postLoad: readonly PostLoadStep[];
  /** Deferral-list recipe to entry count, for everything left to the flip. */
  readonly deferredToFlip: Record<string, number>;
  resolve(db: string, collection: string): ResolvedNamespace;
  readonly linkOwner: QualifiedTable;
  readonly anomalies: QualifiedTable;
  /** Every table preLoad creates, in creation order. */
  readonly tables: readonly PlannedTable[];
  /** Every planned namespace (contract, then raw-only), in plan order. */
  readonly targets: readonly NamespaceTarget[];
}

export interface PlanTargetInput {
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
  readonly expectDb: string;
  readonly namespaces: readonly NamespaceMetadata[];
  readonly scope?: "all" | "present";
}

type TargetPlanErrorCode =
  | "contract-duplicate"
  | "expect-db-system"
  | "schema-collision"
  | "relation-conflict"
  | "layout-drift"
  | "unexpected-statement"
  | "namespace-unplanned"
  | "draft-rule";

/** The message holds a code and schema, table, namespace or rule names only. */
class TargetPlanError extends Error {
  readonly code: TargetPlanErrorCode;

  constructor(code: TargetPlanErrorCode, detail: string) {
    super(`${code}: ${detail}`);
    this.name = "TargetPlanError";
    this.code = code;
  }
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const nsKey = (db: string, collection: string) => `${db}.${collection}`;
const unquote = (quoted: string) => quoted.slice(1, -1).replaceAll('""', '"');
const INDEX = /^CREATE (UNIQUE )?INDEX ("(?:[^"]|"")+") ON ("(?:[^"]|"")+")\.("(?:[^"]|"")+")/;
/** After the quoted names: the key list's closing parenthesis, then the predicate. */
const WHERE = /\)(?: NULLS NOT DISTINCT)? WHERE /;
const DEFERRED_CODE = /^\[([a-z0-9-]+)\]/;

/** The index one CREATE [UNIQUE] INDEX statement builds, names unquoted. */
export interface IndexStatement {
  readonly unique: boolean;
  /** The Postgres index name. */
  readonly name: string;
  readonly schema: string;
  readonly table: string;
  /** Whether it is a partial index (a sparse presence test, a partial filter or both). */
  readonly where: boolean;
}

/** The index `sql` builds, or null when it is not an emitted CREATE [UNIQUE] INDEX. */
export function indexStatementOf(sql: string): IndexStatement | null {
  const index = INDEX.exec(sql);
  if (index === null) return null;
  return {
    unique: index[1] !== undefined,
    name: unquote(index[2]!),
    schema: unquote(index[3]!),
    table: unquote(index[4]!),
    where: WHERE.test(sql.slice(index[0].length)),
  };
}

/** One CREATE per string: load.ts routes CREATE SCHEMA through a 42501 skip. */
export function ddlStatements(sql: string): string[] {
  const trimmed = sql.trim();
  return trimmed === "" ? [] : trimmed.split(/\n\n(?=CREATE )/).map((statement) => statement.trim());
}

/** emitContract().sql as single statements. */
function statementsOf(emitted: EmitResult): string[] {
  return ddlStatements(emitted.sql);
}

/** emitContract().keyIndexes as single statements: each a CREATE UNIQUE INDEX. */
function keyStatementsOf(emitted: EmitResult): string[] {
  return ddlStatements(emitted.keyIndexes);
}

/** A schema's CREATE SCHEMA and its key functions, which preLoad creates once. */
function schemaStatements(schema: string): string[] {
  return [`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)};`, ...keyFunctions(schema)];
}

/** The unique step of one key index statement, or null when it is not a CREATE UNIQUE INDEX. */
function keyStep(statement: string): PostLoadStep | null {
  const index = indexStatementOf(statement);
  if (index === null || !index.unique) return null;
  return { kind: "unique", name: index.name, table: `${index.schema}.${index.table}`, sql: statement, skip: null };
}

/** A contract for a namespace no code contract covers: no paths, so (id__t, id) plus metadata. */
function rawOnlyContract(db: string, collection: string): Contract {
  return {
    contract_version: 1,
    transform_version: 1,
    relation: "v1",
    namespace: { db, collection },
    source: "live",
    code_refs: [],
    options: {
      timestamps: false,
      autoIndex: false,
      versionKey: false,
      strict: false,
      collection_resolution: "explicit",
    },
    paths: [],
    indexes: [],
    collection_disposition: "migrate-as-fidelity",
  };
}

function countBy(lines: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return counts;
}

/**
 * The 'unique' step of one [unique-not-live] index: the contract emitted
 * again with that index live. The new CREATE UNIQUE INDEX is the step; when
 * the emitter defers the index for another reason, that reason's code is
 * the skip.
 */
function uniqueStep(
  contract: Contract,
  schema: string,
  parent: string,
  original: EmitResult,
  name: string,
): PostLoadStep {
  const live: Contract = {
    ...contract,
    indexes: contract.indexes.map((index) => (index.name === name ? { ...index, source: "live" } : index)),
  };
  const emitted = emitContract(live, { schema });
  const before = new Set([...statementsOf(original), ...keyStatementsOf(original)]);
  const fresh = [...statementsOf(emitted), ...keyStatementsOf(emitted)].filter(
    (statement) => !before.has(statement) && statement.startsWith("CREATE UNIQUE INDEX "),
  );
  const table = `${schema}.${parent}`;
  if (fresh.length === 1) return { kind: "unique", name, table, sql: fresh[0]!, skip: null };
  let skip = fresh.length > 1 ? "unique-ambiguous" : "unique-unmapped";
  if (fresh.length === 0) {
    const old = countBy(original.deferred);
    for (const line of emitted.deferred) {
      const left = old.get(line) ?? 0;
      if (left > 0) {
        old.set(line, left - 1);
        continue;
      }
      const code = DEFERRED_CODE.exec(line)?.[1];
      if (code !== undefined && code !== "key-width") {
        skip = code;
        break;
      }
    }
  }
  return { kind: "unique", name, table, sql: null, skip };
}

interface PlannedContract {
  readonly contract: Contract;
  readonly schema: string;
  readonly emitted: EmitResult;
  readonly model: TransformModel;
}

export function planTarget(input: PlanTargetInput): TargetPlan {
  const { domains, expectDb } = input;
  const scope = input.scope ?? "all";
  if (SYSTEM_DATABASES.has(expectDb)) throw new TargetPlanError("expect-db-system", expectDb);
  for (const schema of Object.keys(domains.schemas)) {
    if (schema.startsWith(RAW_ONLY_SCHEMA_PREFIX)) throw new TargetPlanError("schema-collision", schema);
  }

  // Contracts that apply in the expected database, by collection.
  const byCollection = new Map<string, Contract>();
  for (const contract of input.contracts) {
    const { db, collection } = contract.namespace;
    if (db !== null && db !== expectDb) continue;
    if (byCollection.has(collection)) throw new TargetPlanError("contract-duplicate", collection);
    byCollection.set(collection, contract);
  }

  const views = new Set<string>();
  const present = new Set<string>();
  const rawNamespaces = new Map<string, { db: string; collection: string }>();
  for (const { db, collection, type } of input.namespaces) {
    if (isSystem(db, collection)) continue;
    if (type === "view") {
      views.add(nsKey(db, collection));
      continue;
    }
    if (db === expectDb && byCollection.has(collection)) present.add(collection);
    else rawNamespaces.set(nsKey(db, collection), { db, collection });
  }

  const draftRule = (error: unknown): never => {
    if (error instanceof Error && error.name === "DraftRuleError") {
      throw new TargetPlanError("draft-rule", (error as Error & { code: string }).code);
    }
    throw error;
  };
  // An emitter rule (a codec column it cannot name as the codec does, say)
  // fails the plan as draft-rule, never with a partial plan.
  const emit = (contract: Contract, schema: string): EmitResult => {
    try {
      return emitContract(contract, { schema });
    } catch (error) {
      return draftRule(error);
    }
  };

  // Every contract in scope, emitted once, in the draft's order.
  const planned: PlannedContract[] = [];
  const sources: DeferralSource[] = [];
  const ruleTargets = new Map<string, RuleTarget>();
  for (const contract of [...byCollection.values()].sort((a, b) =>
    compareText(a.namespace.collection, b.namespace.collection),
  )) {
    const collection = contract.namespace.collection;
    if (scope === "present" && !present.has(collection)) continue;
    const schema = resolveDomain(contract, domains);
    const emitted = emit(contract, schema);
    sources.push({ schema, contract, emitted });
    if (contract.collection_disposition === "exclude-ephemeral") continue;
    const model = modelFor(contract);
    if (model.table !== emitted.relations[0]) throw new TargetPlanError("layout-drift", collection);
    planned.push({ contract, schema, emitted, model });
    ruleTargets.set(collection, { schema, contract, emitted });
  }

  const tables: PlannedTable[] = [];
  const seen = new Set<string>();
  const claim = (table: QualifiedTable, role: PlannedTable["role"]) => {
    const key = `${table.schema}.${table.table}`;
    if (seen.has(key)) throw new TargetPlanError("relation-conflict", key);
    seen.add(key);
    tables.push({ ...table, role });
  };

  const schemas = new Set<string>();
  const creates: string[] = [];
  const indexSteps: PostLoadStep[] = [];
  const uniqueSteps: PostLoadStep[] = [];
  const triggerSteps: PostLoadStep[] = [];
  const targets = new Map<string, NamespaceTarget>();

  for (const { contract, schema, emitted, model } of planned) {
    schemas.add(schema);
    const parent = model.table;
    claim({ schema, table: parent }, "parent");
    for (const slot of model.slots) {
      if (slot.shape.kind !== "children") continue;
      claim({ schema, table: slot.shape.child.table }, "child");
    }
    for (const statement of statementsOf(emitted)) {
      if (statement.startsWith("CREATE TABLE ")) {
        creates.push(statement);
        continue;
      }
      const index = indexStatementOf(statement);
      if (index === null) throw new TargetPlanError("unexpected-statement", contract.namespace.collection);
      const step: PostLoadStep = {
        kind: index.unique ? "unique" : "index",
        name: index.name,
        table: `${index.schema}.${index.table}`,
        sql: statement,
        skip: null,
      };
      (step.kind === "index" ? indexSteps : uniqueSteps).push(step);
    }
    for (const statement of keyStatementsOf(emitted)) {
      const step = keyStep(statement);
      if (step === null) throw new TargetPlanError("unexpected-statement", contract.namespace.collection);
      uniqueSteps.push(step);
    }
    for (const name of emitted.uniqueNotLive) {
      uniqueSteps.push(uniqueStep(contract, schema, parent, emitted, name));
    }
    if (emitted.triggers.trim() !== "") {
      triggerSteps.push({
        kind: "trigger",
        name: `${parent}__presence`,
        table: `${schema}.${parent}`,
        sql: emitted.triggers.trim(),
        skip: null,
      });
    }
    const ns = nsKey(expectDb, contract.namespace.collection);
    targets.set(ns, { ns, kind: "contract", schema, table: parent, model, contract });
  }

  // The link owner needs the users contract wherever the archive has users.
  const users = byCollection.get("users");
  let linkOwnerSql: string;
  try {
    linkOwnerSql = linkOwnerTable(
      users === undefined ? undefined : { schema: resolveDomain(users, domains), contract: users },
    );
  } catch (error) {
    linkOwnerSql = draftRule(error);
  }
  const linkOwner: QualifiedTable = { schema: LINK_OWNER.schema, table: LINK_OWNER.table };
  schemas.add(linkOwner.schema);
  claim(linkOwner, "link-owner");
  claim(ANOMALIES, "anomalies");

  const raw: string[] = [];
  const rawUniqueSteps: PostLoadStep[] = [];
  const rawSchemas = new Set<string>();
  for (const [ns, { db, collection }] of [...rawNamespaces].sort(([a], [b]) => compareText(a, b))) {
    const schema = pgName(`${RAW_ONLY_SCHEMA_PREFIX}${db}`);
    if (Object.prototype.hasOwnProperty.call(domains.schemas, schema)) {
      throw new TargetPlanError("schema-collision", schema);
    }
    const emitted = emit(rawOnlyContract(db, collection), schema);
    const table = emitted.relations[0]!;
    const model = rawOnlyModel({ db, collection });
    claim({ schema, table }, "parent");
    rawSchemas.add(schema);
    // The table, and the class-key unique on its multi-typed _id.
    const statements = statementsOf(emitted);
    const keys = keyStatementsOf(emitted);
    const unique = keys.length === 1 ? keyStep(keys[0]!) : null;
    if (statements.length !== 1 || !statements[0]!.startsWith("CREATE TABLE ") || unique === null) {
      throw new TargetPlanError("unexpected-statement", ns);
    }
    raw.push(statements[0]!);
    rawUniqueSteps.push(unique);
    targets.set(ns, { ns, kind: "raw-only", schema, table, model, contract: null });
  }

  let writeRuleStep: PostLoadStep;
  if (WRITE_RULE_COLLECTIONS.every((collection) => ruleTargets.has(collection))) {
    let sql: string;
    try {
      sql = writeRules(ruleTargets);
    } catch (error) {
      sql = draftRule(error);
    }
    writeRuleStep = { kind: "write-rules", name: "write-rules", table: null, sql, skip: null };
  } else if (scope === "present") {
    writeRuleStep = {
      kind: "write-rules",
      name: "write-rules",
      table: null,
      sql: null,
      skip: "write-rule-tables-absent",
    };
  } else {
    throw new TargetPlanError("draft-rule", "WRITE_RULE_TARGET_MISSING");
  }

  let deferral;
  try {
    deferral = deferralDocument(sources);
  } catch (error) {
    deferral = draftRule(error);
  }
  const deferredToFlip: Record<string, number> = {};
  for (const tablesOf of Object.values(deferral.schemas)) {
    for (const recipes of Object.values(tablesOf)) {
      for (const [recipe, entries] of Object.entries(recipes)) {
        if (recipe === "unique-not-live" || entries === undefined) continue;
        deferredToFlip[recipe] = (deferredToFlip[recipe] ?? 0) + entries.length;
      }
    }
  }

  const preLoad = [
    ...[...schemas].sort(compareText).flatMap(schemaStatements),
    ...creates,
    linkOwnerSql,
    ...ddlStatements(anomaliesRegister()),
    ...[...rawSchemas].sort(compareText).flatMap(schemaStatements),
    ...raw,
  ];

  const extensions = [...new Set(planned.flatMap(({ emitted }) => emitted.extensions))].sort(compareText);

  return {
    extensions,
    preLoad,
    postLoad: [...indexSteps, ...uniqueSteps, ...rawUniqueSteps, ...triggerSteps, writeRuleStep],
    deferredToFlip,
    linkOwner,
    anomalies: ANOMALIES,
    tables,
    targets: [...targets.values()],
    resolve(db, collection) {
      if (isSystem(db, collection)) return { kind: "system" };
      const ns = nsKey(db, collection);
      if (views.has(ns)) return { kind: "excluded" };
      if (db === expectDb && byCollection.get(collection)?.collection_disposition === "exclude-ephemeral") {
        return { kind: "excluded" };
      }
      const target = targets.get(ns);
      if (target === undefined) throw new TargetPlanError("namespace-unplanned", ns);
      return target;
    },
  };
}
