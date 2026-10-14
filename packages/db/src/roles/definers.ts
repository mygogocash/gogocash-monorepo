// The functions the admin read model runs with its owner's privileges (W1
// S4a; W1 Gate-1 Q8, recommended answer: every admin_rw read goes through a
// SECURITY DEFINER function). Each module that creates such a function
// declares it next to its SQL: src/ddl/admin-session.ts (the session
// snapshot and its helper) and src/ddl/w1-reads.ts (the W1 admin reads).
//
// A declaration is the function's grant contract. Its owner role gets SELECT
// on exactly the columns listed in `reads`, and the roles in `callers` get
// EXECUTE on it, and nothing else does. test/definer-reads.pglite.spec.ts
// proves every declaration exact on the D1 draft: each entry point runs with
// only the declared columns granted, each declared column is needed, and the
// draft creates no SECURITY DEFINER function that is not declared.

/** A role that may EXECUTE an owned function. */
export type DefinerCaller = "admin_rw";

/**
 * The search_path every entry point pins (`SET search_path = pg_catalog,
 * pg_temp` in its CREATE FUNCTION), as pg_proc.proconfig spells it after
 * "search_path=". The ownership hand-off fails unless each entry point's
 * proconfig is exactly that one setting.
 */
export const DEFINER_SEARCH_PATH = "pg_catalog, pg_temp";

/** One function the admin read model's owner role owns. */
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
