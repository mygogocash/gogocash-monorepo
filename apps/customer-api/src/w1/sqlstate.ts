// The SQLSTATE a failed read reports, for the one line a registry fallback
// logs before it answers from the compiled seed (app-open-popups.ts,
// floating-widget.ts). Only the five-character code is ever logged: a driver's
// message can name a relation, a row or a host, so it never reaches the log.

/** The SQLSTATE of a database error (its five-character `code`), or "none" for any other failure. */
export function sqlstateOf(error: unknown): string {
  const code = (error as { readonly code?: unknown } | null | undefined)?.code;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : "none";
}
