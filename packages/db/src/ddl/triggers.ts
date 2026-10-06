// The §4.2 write-rule triggers for the D1 draft (#3026):
//
// - presenceTrigger: every table's BEFORE INSERT OR UPDATE trigger that drops
//   a field from _null_present once its column holds a value. §4.1 allows it.
// - appendOnlyTrigger: the BEFORE UPDATE OR DELETE trigger that replaces a
//   Mongoose pre-hook rejecting every mutation (terms_decisions,
//   pdpa-consent), with role exemptions looked up at run time.
// - immutablePropTrigger: the trigger for `immutable: true` props. Whether it
//   rejects or silently preserves (Mongoose strips the change) is undecided,
//   so the mode is required and the draft records it as deferred instead.
//
// Every generated statement names a role only as data: an exemption is
// holding the privileges (pg_has_role USAGE) of a role found in pg_roles, so a
// missing role is no exemption, and a REVOKE is emitted only for roles the
// caller passes in. Every generated function pins search_path to pg_catalog,
// so a caller cannot shadow the catalog on its own path to fake an exemption
// or to run its own array_remove as the writer.

import type { Contract } from "../contract.ts";
import type { ColumnLayout, EmitResult } from "./emit.ts";
import { pgName, quoteIdent } from "./identifiers.ts";

/** A fail-closed generator error, shared by the write-rule, money and deferral generators. */
export class DraftRuleError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) {
    super(`${code} ${detail}`);
    this.name = "DraftRuleError";
    this.code = code;
  }
}

/** Role names the draft assumes; every one is a parameter of the generators. */
export const DEFAULT_ROLES = {
  /** The Mongo-to-Postgres mirror, exempt while Mongo owns the table (§4.2). */
  bridge: "bridge_rw",
  /** The erasure orchestrator, which may detach ACCOUNT_LINK consent rows. */
  erasure: "erasure_orchestrator",
} as const;

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;
const target = (schema: string, table: string) =>
  `${quoteIdent(schema)}.${quoteIdent(table)}`;

/** A dollar-quote tag that cannot occur in the body it wraps. */
function dollarQuote(body: string): string {
  let tag = "$fn$";
  while (body.includes(tag)) tag = `${tag.slice(0, -1)}_$`;
  return `${tag}\n${body}\n${tag}`;
}

/**
 * Every generated function pins its search_path, so a caller cannot shadow
 * pg_roles, pg_has_role or array_remove with objects on its own path.
 */
const PINNED = " SET search_path = pg_catalog, pg_temp";

function triggerFunction(
  schema: string,
  name: string,
  body: string[],
  options: { declare?: string[]; pinned?: boolean } = {},
): string {
  const declare = options.declare ?? [];
  const source = [
    ...(declare.length > 0 ? ["DECLARE", ...declare] : []),
    "BEGIN",
    ...body,
    "END;",
  ].join("\n");
  return `CREATE FUNCTION ${target(schema, name)}() RETURNS trigger LANGUAGE plpgsql${options.pinned === true ? PINNED : ""} AS ${dollarQuote(source)};`;
}

function createTrigger(
  schema: string,
  table: string,
  name: string,
  events: string,
): string {
  return `CREATE TRIGGER ${quoteIdent(name)} BEFORE ${events} ON ${target(schema, table)} FOR EACH ROW EXECUTE FUNCTION ${target(schema, name)}();`;
}

/**
 * True when current_user holds the privileges of one of the roles that exist:
 * it is the role (after SET ROLE) or inherits from it. USAGE, not MEMBER:
 * since PostgreSQL 16 a CREATEROLE role that creates a role is granted it with
 * ADMIN OPTION only (INHERIT FALSE, SET FALSE), which MEMBER counts although
 * the holder can neither use the role's privileges nor SET ROLE to it.
 */
function holdsRole(roles: readonly string[]): string {
  const names =
    roles.length === 0
      ? "ARRAY[]::text[]"
      : `ARRAY[${roles.map(literal).join(", ")}]::text[]`;
  return `EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = ANY(${names}) AND pg_has_role(current_user, r.oid, 'USAGE'))`;
}

const RETURN_ROW = "IF TG_OP = 'DELETE' THEN RETURN OLD; END IF; RETURN NEW;";

/**
 * Presence (§4.2): a field whose presence is not kept in a <f>_state column is
 * listed in _null_present only while its column is NULL, so the trigger drops
 * its Mongo name once the column (the value, or <f>_text for a money string)
 * holds a value. `_id` is the primary key and never listed.
 */
export function presenceTrigger(options: {
  readonly schema: string;
  readonly table: string;
  /** Function and trigger name, at most 63 bytes (the emitter's allocator). */
  readonly name: string;
  readonly layout: readonly ColumnLayout[];
  /**
   * Presence arrays to clear a name from. Default: the combined
   * `_null_present`. A split parent also lists `_null_present_<group>`.
   */
  readonly presenceBags?: readonly {
    readonly column: string;
    readonly names: readonly string[];
  }[];
}): string {
  const tracked = options.layout.filter(
    (entry) =>
      entry.table === options.table &&
      entry.state === null &&
      entry.mongoPath !== "_id",
  );
  const ident = (column: string) =>
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(column) ? column : quoteIdent(column);
  const bags = options.presenceBags ?? [
    {
      column: "_null_present",
      names: tracked.map((entry) => entry.presenceName),
    },
  ];
  const body = [
    ...tracked.flatMap((entry) =>
      bags
        .filter((bag) => bag.names.includes(entry.presenceName))
        .map(
          (bag) =>
            `  IF NEW.${quoteIdent(entry.column)} IS NOT NULL THEN NEW.${ident(bag.column)} := array_remove(NEW.${ident(bag.column)}, ${literal(entry.presenceName)}); END IF;`,
        ),
    ),
    "  RETURN NEW;",
  ];
  return [
    triggerFunction(options.schema, options.name, body, { pinned: true }),
    createTrigger(
      options.schema,
      options.table,
      options.name,
      "INSERT OR UPDATE",
    ),
  ].join("\n");
}

export interface AppendOnlyOptions {
  readonly schema: string;
  readonly table: string;
  /** Function and trigger name, at most 63 bytes. */
  readonly name: string;
  /** The collection named in the error message. */
  readonly label: string;
  /** Holders of these roles' privileges may UPDATE and DELETE (default: bridge_rw). */
  readonly exemptRoles?: readonly string[];
  /** Holders of these roles' privileges may DELETE rows whose column equals the value. */
  readonly erasure?: {
    readonly roles: readonly string[];
    readonly column: string;
    readonly value: string;
  };
  /** An UPDATE that changes only these columns is allowed (default: none). */
  readonly updatableColumns?: readonly string[];
  /** Roles to REVOKE UPDATE, DELETE from (default: none). */
  readonly revokeFrom?: readonly string[];
}

/**
 * Append-only (§4.2): BEFORE UPDATE OR DELETE raises 42501 unless current_user
 * holds an exempt role's privileges, or the erasure rule or the updatable-column
 * allow-list lets this one row through. The comparison for the allow-list is
 * on the row's text with the allowed columns reset to OLD, so json fidelity
 * columns compare exactly.
 */
export function appendOnlyTrigger(options: AppendOnlyOptions): string {
  const exempt = options.exemptRoles ?? [DEFAULT_ROLES.bridge];
  const updatable = options.updatableColumns ?? [];
  const relation = target(options.schema, options.table);
  const body = [`  IF ${holdsRole(exempt)} THEN ${RETURN_ROW} END IF;`];
  if (options.erasure !== undefined) {
    const { roles, column, value } = options.erasure;
    body.push(
      `  IF TG_OP = 'DELETE' AND OLD.${quoteIdent(column)} = ${literal(value)} AND ${holdsRole(roles)} THEN RETURN OLD; END IF;`,
    );
  }
  const declare: string[] = [];
  if (updatable.length > 0) {
    declare.push(`  candidate ${relation}%ROWTYPE;`);
    body.push(
      "  IF TG_OP = 'UPDATE' THEN",
      "    candidate := NEW;",
      ...updatable.map(
        (column) =>
          `    candidate.${quoteIdent(column)} := OLD.${quoteIdent(column)};`,
      ),
      "    IF row_to_json(candidate)::text = row_to_json(OLD)::text THEN RETURN NEW; END IF;",
      "  END IF;",
    );
  }
  body.push(
    `  RAISE EXCEPTION '% is append-only: % is not allowed', ${literal(options.label)}, TG_OP USING ERRCODE = 'insufficient_privilege';`,
  );
  return [
    triggerFunction(options.schema, options.name, body, {
      declare,
      pinned: true,
    }),
    createTrigger(
      options.schema,
      options.table,
      options.name,
      "UPDATE OR DELETE",
    ),
    ...(options.revokeFrom ?? []).map(
      (role) =>
        `REVOKE UPDATE, DELETE ON ${relation} FROM ${quoteIdent(role)};`,
    ),
  ].join("\n");
}

export type ImmutableMode = "reject" | "preserve";

/**
 * `immutable: true` props: 'reject' raises 42501 when an UPDATE changes one of
 * the columns; 'preserve' keeps OLD's value as Mongoose does, while the other
 * columns still change. Columns compare as text, so json compares exactly.
 * Holders of the exempt roles' privileges (default: bridge_rw) pass unchanged.
 */
export function immutablePropTrigger(options: {
  readonly schema: string;
  readonly table: string;
  readonly name: string;
  readonly columns: readonly string[];
  readonly mode: ImmutableMode;
  readonly exemptRoles?: readonly string[];
}): string {
  if (options.mode !== "reject" && options.mode !== "preserve") {
    throw new DraftRuleError(
      "IMMUTABLE_MODE_REQUIRED",
      `${options.table}: mode must be reject or preserve`,
    );
  }
  if (options.columns.length === 0) {
    throw new DraftRuleError("IMMUTABLE_COLUMNS_REQUIRED", options.table);
  }
  const exempt = options.exemptRoles ?? [DEFAULT_ROLES.bridge];
  const body = [`  IF ${holdsRole(exempt)} THEN RETURN NEW; END IF;`];
  for (const column of options.columns) {
    const name = quoteIdent(column);
    body.push(
      options.mode === "reject"
        ? `  IF NEW.${name}::text IS DISTINCT FROM OLD.${name}::text THEN RAISE EXCEPTION '%.% is immutable', ${literal(options.table)}, ${literal(column)} USING ERRCODE = 'insufficient_privilege'; END IF;`
        : `  NEW.${name} := OLD.${name};`,
    );
  }
  body.push("  RETURN NEW;");
  return [
    triggerFunction(options.schema, options.name, body, { pinned: true }),
    createTrigger(options.schema, options.table, options.name, "UPDATE"),
  ].join("\n");
}

/** One collection the write rules apply to, as the draft emits it. */
export interface RuleTarget {
  readonly schema: string;
  readonly contract: Contract;
  readonly emitted: Pick<EmitResult, "relations" | "layout">;
}

export interface WriteRuleOptions {
  /** Default: bridge_rw. */
  readonly exemptRoles?: readonly string[];
  /** Default: erasure_orchestrator. */
  readonly erasureRoles?: readonly string[];
  /** Default: none, so the draft emits no REVOKE. */
  readonly revokeFrom?: readonly string[];
  /**
   * Top-level pdpa-consent fields an UPDATE may change, resolved to their
   * columns. Default: none. Whether the Mongoose timestamps plugin's
   * updatedAt-only $set is allowed is an open question.
   */
  readonly pdpaUpdatableColumns?: readonly string[];
}

/** ACCOUNT_LINK_METHOD in apps/api/src/pdpa/account-link-identity.ts. */
const ACCOUNT_LINK_METHOD = "ACCOUNT_LINK";

function tableOf(targets: ReadonlyMap<string, RuleTarget>, collection: string) {
  const found = targets.get(collection);
  const table = found?.emitted.relations[0];
  if (found === undefined || table === undefined) {
    throw new DraftRuleError("WRITE_RULE_TARGET_MISSING", collection);
  }
  return { ...found, table };
}

function fieldEntry(
  found: ReturnType<typeof tableOf>,
  field: string,
  collection: string,
): ColumnLayout {
  const entry = found.emitted.layout.find(
    (candidate) =>
      candidate.table === found.table && candidate.mongoPath === field,
  );
  if (entry === undefined) {
    throw new DraftRuleError(
      "WRITE_RULE_COLUMN_MISSING",
      `${collection}.${field} has no column`,
    );
  }
  return entry;
}

/** The column of a top-level field the contract declares as one string type. */
function stringColumn(
  found: ReturnType<typeof tableOf>,
  field: string,
  collection: string,
): string {
  const entry = fieldEntry(found, field, collection);
  const declared = found.contract.paths
    .find(
      (candidate) =>
        candidate.segments.length === 1 && candidate.segments[0] === field,
    )
    ?.declared_types.filter((type) => type !== "null");
  if (
    entry.kind !== "scalar" ||
    declared?.length !== 1 ||
    declared[0] !== "string"
  ) {
    throw new DraftRuleError(
      "WRITE_RULE_COLUMN_MISSING",
      `${collection}.${field} is not a single-type string column`,
    );
  }
  return entry.column;
}

/**
 * ddl/draft/write-rules.sql: the append-only triggers for terms_decisions and
 * pdpa-consent, applied after the schema files. Fails closed when a target
 * collection, its table or a column the rule reads is missing.
 */
export function writeRules(
  targets: ReadonlyMap<string, RuleTarget>,
  options: WriteRuleOptions = {},
): string {
  const exemptRoles = options.exemptRoles ?? [DEFAULT_ROLES.bridge];
  const terms = tableOf(targets, "terms_decisions");
  const consent = tableOf(targets, "pdpa-consent");
  const updatable = (options.pdpaUpdatableColumns ?? []).flatMap(
    (field) => fieldEntry(consent, field, "pdpa-consent").columns,
  );
  return [
    appendOnlyTrigger({
      schema: terms.schema,
      table: terms.table,
      name: pgName(`${terms.table}__append_only`),
      label: "terms_decisions",
      exemptRoles,
      revokeFrom: options.revokeFrom,
    }),
    appendOnlyTrigger({
      schema: consent.schema,
      table: consent.table,
      name: pgName(`${consent.table}__append_only`),
      label: "pdpa-consent",
      exemptRoles,
      erasure: {
        roles: options.erasureRoles ?? [DEFAULT_ROLES.erasure],
        column: stringColumn(consent, "method", "pdpa-consent"),
        value: ACCOUNT_LINK_METHOD,
      },
      updatableColumns: updatable,
      revokeFrom: options.revokeFrom,
    }),
  ].join("\n\n");
}
