// K5 (#3017): the fallback flag. Plan section 7.4 'Fallback': when the
// point-in-time compare cannot run, the night may instead recheck the diffs
// against production reads (bridge_cdc, two rechecks 5 minutes apart). That
// is a Gate-2 production read, so the flag needs the name of the signed
// ledger entry that authorizes it, and the recheck itself is NOT built: the
// CLI refuses an enabled flag (exit 4, 'fallback-not-built').
//
//   COMPARE_FALLBACK_RECHECK       unset, '' or '0': disabled; '1': enabled
//   COMPARE_FALLBACK_LEDGER_ENTRY  required with '1': a docs/migration/ledger
//                                  entry name, YYYY-MM-DD-kebab-case
//
// Errors carry a code only and never echo a value.

export type FallbackAuthority =
  | { readonly enabled: false }
  | { readonly enabled: true; readonly ledgerEntry: string };

export type FallbackErrorCode =
  | "flag-invalid"
  | "ledger-entry-missing"
  | "ledger-entry-invalid"
  | "gate2-required";

export class FallbackError extends Error {
  readonly code: FallbackErrorCode;

  constructor(code: FallbackErrorCode) {
    super(code);
    this.name = "FallbackError";
    this.code = code;
  }
}

/** A docs/migration/ledger entry name. */
const LEDGER_ENTRY = /^\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function fallbackAuthorityFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): FallbackAuthority {
  const flag = env.COMPARE_FALLBACK_RECHECK;
  if (flag === undefined || flag === "" || flag === "0") return { enabled: false };
  if (flag !== "1") throw new FallbackError("flag-invalid");
  const ledgerEntry = env.COMPARE_FALLBACK_LEDGER_ENTRY;
  if (ledgerEntry === undefined || ledgerEntry === "") {
    throw new FallbackError("ledger-entry-missing");
  }
  if (!LEDGER_ENTRY.test(ledgerEntry)) {
    throw new FallbackError("ledger-entry-invalid");
  }
  return { enabled: true, ledgerEntry };
}

/** The ledger entry that authorizes the fallback; throws gate2-required when disabled. */
export function requireFallbackAuthority(authority: FallbackAuthority): string {
  if (!authority.enabled) throw new FallbackError("gate2-required");
  return authority.ledgerEntry;
}
