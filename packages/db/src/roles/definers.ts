// The functions a read model runs with its owner's privileges (W1 Gate-1 Q8,
// recommended answer: every read an app role makes goes through a SECURITY
// DEFINER function). Each module that creates such a function declares it
// next to its SQL: src/ddl/admin-session.ts (the session snapshot and its
// helper) and src/ddl/w1-reads.ts (the W1 admin reads) for the admin read
// model (W1 S4a), and src/ddl/w1-public-reads.ts (the W1 public reads) for
// the public one (W1 S4b).
//
// A declaration is the function's grant contract. Its read model's owner
// role gets SELECT on exactly the columns listed in `reads`, and the roles in
// `callers` get EXECUTE on it, and nothing else does. A read model has one
// caller: admin_rw for the admin read model, customer_rw for the public one.
// test/definer-reads.pglite.spec.ts proves every declaration exact on the D1
// draft, each read model under its own owner: each entry point runs with only
// its read model's declared columns granted, each declared column is needed,
// and the draft creates no SECURITY DEFINER function that is not declared.

/** A role that may EXECUTE an owned function: admin_rw (admin read model) or customer_rw (W1 public reads). */
export type DefinerCaller = "admin_rw" | "customer_rw";

/**
 * The search_path every entry point pins (`SET search_path = pg_catalog,
 * pg_temp` in its CREATE FUNCTION), as pg_proc.proconfig spells it after
 * "search_path=". The ownership hand-off fails unless each entry point's
 * proconfig is exactly that one setting.
 */
export const DEFINER_SEARCH_PATH = "pg_catalog, pg_temp";

/** The procedural language an owned function is written in, as pg_language.lanname spells it. */
export type DefinerLanguage = "sql" | "plpgsql";

/** One function a read model's owner role owns. */
export interface DefinerFunction {
  /**
   * The function as to_regprocedure and pg_get_function_identity_arguments
   * spell it: schema-qualified name and bare argument types, e.g.
   * "identity.admin_session_snapshot(text)". Unquoted: every name is lower case.
   */
  readonly signature: string;
  /** SECURITY DEFINER with search_path pinned to DEFINER_SEARCH_PATH (an entry point); false for a helper only entry points call. */
  readonly definer: boolean;
  /** The roles granted EXECUTE; empty for a helper. */
  readonly callers: readonly DefinerCaller[];
  /**
   * The language the function is written in: sql for the W1 reads, plpgsql for
   * the admin session snapshot and its helper (src/ddl/admin-session.ts). The
   * hand-off's closing check fails on any other.
   */
  readonly language: DefinerLanguage;
  /**
   * The body exactly as CREATE FUNCTION stores it in pg_proc.prosrc: the text
   * between the function's dollar quotes, its leading and trailing newlines
   * included. The hand-off's closing check compares the md5 of this text with
   * the live body, so a body replaced in place fails it.
   */
  readonly body: string;
  /**
   * Every column the function reads, keyed by "schema.table", each column
   * spelled as pg_attribute spells it (case kept, unquoted). The owner role
   * gets SELECT on exactly these columns.
   */
  readonly reads: Readonly<Record<string, readonly string[]>>;
  /**
   * Arguments that run every statement of the function, one per argument
   * type in `signature`; the exactness spec calls it with them. Absent for a
   * helper, which is only ever called by an entry point.
   */
  readonly probe?: readonly unknown[];
}
