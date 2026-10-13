// ddl/draft/w1-reads.sql: the W1 admin reads as SECURITY DEFINER functions
// (W1 S4a; W1 Gate-1 Q8, recommended answer). admin_rw holds no table or
// column privilege, so each statement the admin-api Worker's W1 reads ran
// inline becomes one function that runs that statement, verbatim, and
// returns exactly its rows, in its order:
//
// - LANGUAGE sql, STABLE, SECURITY DEFINER, SET search_path = pg_catalog,
//   pg_temp. Every relation in a body is schema-qualified, a body builds no
//   dynamic SQL (a SQL function cannot), and its arguments are values bound
//   by position ($1), never identifiers.
// - RETURNS TABLE with the statement's own output columns and types, so the
//   driver parses each cell as it parsed the inline statement's.
// - PUBLIC loses EXECUTE when the function is created. admin_rw's EXECUTE
//   and the owner role's column SELECTs follow each read's declaration
//   (src/roles/definers.ts; roles/roles.sql).
// - The Worker sends `call`: the function in FROM WITH ORDINALITY, ordered by
//   that ordinality, so the rows keep the order the body's ORDER BY gave them.
//
// Name: the table the read serves, two underscores, what it reads. A spec
// that picks out a table's statements by its name still finds the call.
// Apply after admin-session.sql. Source of the definitions: W1_READS_LIST.

import type { DefinerFunction } from "../roles/definers.ts";
import { quoteIdent } from "./identifiers.ts";

/** A W1 read's argument: a value bound by position. */
export type W1ReadArg = "text" | "text[]";

/** One statement a W1 admin read ran inline, as the function that replaces it. */
export interface W1Read extends DefinerFunction {
  /** "schema.table__what": lower-case identifiers. */
  readonly name: string;
  readonly args: readonly W1ReadArg[];
  /** The statement's output columns, in order, each with its exact type. */
  readonly columns: readonly (readonly [column: string, type: string])[];
  /** The statement, verbatim; $1, $2 are the arguments in order. */
  readonly body: string;
  /** The reader it serves, for the generated comment (value-free). */
  readonly source: string;
  /** What a Worker sends instead of the body. */
  readonly call: string;
}

const NAME = /^[a-z_][a-z0-9_]*\.[a-z_][a-z0-9_]*__[a-z0-9_]+$/;
const TYPE = /^[a-z][a-z0-9 ]*(?:\[\])?$/;

/** A W1 read from its parts: the signature, the definer flags and the call follow from them. */
export function w1Read(spec: {
  readonly name: string;
  readonly args: readonly W1ReadArg[];
  readonly columns: readonly (readonly [column: string, type: string])[];
  readonly body: string;
  readonly source: string;
  readonly reads: Readonly<Record<string, readonly string[]>>;
  readonly probe: readonly unknown[];
}): W1Read {
  if (!NAME.test(spec.name)) throw new Error(`w1Read: ${spec.name} is not schema.table__what in lower case`);
  if (spec.columns.length === 0) throw new Error(`w1Read: ${spec.name} returns no column`);
  for (const [, type] of spec.columns) {
    if (!TYPE.test(type)) throw new Error(`w1Read: ${spec.name} has a column type that is not a plain type name`);
  }
  if (spec.body.includes("$fn$")) throw new Error(`w1Read: ${spec.name}'s body holds the dollar-quote tag`);
  if (spec.probe.length !== spec.args.length) throw new Error(`w1Read: ${spec.name}'s probe does not match its arguments`);
  const columns = spec.columns.map(([column]) => `r.${quoteIdent(column)}`).join(", ");
  const args = spec.args.map((type, index) => `$${index + 1}::${type}`).join(", ");
  return {
    ...spec,
    signature: `${spec.name}(${spec.args.join(", ")})`,
    definer: true,
    callers: ["admin_rw"],
    call: `SELECT ${columns} FROM ${spec.name}(${args}) WITH ORDINALITY AS r ORDER BY r.ordinality`,
  };
}

/** The CREATE FUNCTION and REVOKE for one read. */
export function w1ReadSql(read: W1Read): string {
  const columns = read.columns.map(([column, type]) => `${quoteIdent(column)} ${type}`).join(", ");
  return `-- ${read.name}: ${read.source}
CREATE FUNCTION ${read.signature}
  RETURNS TABLE (${columns})
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
AS $fn$${read.body}$fn$;
REVOKE ALL ON FUNCTION ${read.signature} FROM PUBLIC;`;
}

/** Every W1 admin read, in the order the draft creates them. W1 S4a lane B adds them. */
const W1_READS_LIST: readonly W1Read[] = [];

/** The reads as owned functions, for the grant manifest and the exactness spec. */
export const W1_READ_DEFINERS: readonly DefinerFunction[] = W1_READS_LIST;

/** The body of ddl/draft/w1-reads.sql (generate-ddl.ts adds the header). */
export function w1ReadsSql(): string {
  return W1_READS_LIST.map(w1ReadSql).join("\n\n");
}
