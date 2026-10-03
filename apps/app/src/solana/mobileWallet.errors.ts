import type {
  MobileWalletCopyKey,
  MobileWalletErrorKind,
} from "./mobileWallet.types";

/**
 * MWA error mapping, contract v0 §10.8. PROVISIONAL (GRAPH-17) until the
 * contract fixture `mwa-errors.provisional.json` lands in v0.1 (#3120). The
 * B0 emulator capture (#2993, evidence/dappstore/b0-emulator-2026-10-03.md)
 * confirmed -1, -2, -3, -6, -7, -32603 (other number), EUNSPECIFIED,
 * ERROR_WALLET_NOT_FOUND, the association-cancel string and the 90 s
 * response timeout, and changed two rows: EUNSPECIFIED is a reported cancel,
 * and -1 from sign_messages asks the member to connect again (signOnce, not
 * here).
 *
 * Classify on the raw `code` only, a number or an exact native string. Never
 * on `message`, and never on the library's named constants: MWA 2.3.0 names
 * -5 ERROR_TOO_MANY_PAYLOADS, which contradicts the MWA spec.
 */

export type MobileWalletHandling =
  /** Clear the cached token (§10.6 a); Session B: single-session fallback. */
  | "clear_token"
  /** Keep the token; no automatic retry. */
  | "keep_token"
  /** Bug or unexpected wallet answer: report it, show generic copy. */
  | "report"
  /** devnet: retry authorize once on solana:mainnet in the same session. */
  | "retry_mainnet_once"
  /** With a baseUri: retry the session once without it. */
  | "retry_without_base_uri"
  | "timeout"
  /** Use the result the callback captured before transact settled. */
  | "use_captured_result";

export type MobileWalletErrorRow = Readonly<{
  /** Raw code, or a placeholder for the catch-all rows. */
  code: number | string;
  origin: string;
  kind: MobileWalletErrorKind;
  handling: MobileWalletHandling;
  copyKey: MobileWalletCopyKey;
  report: boolean;
  provisional: true;
}>;

const row = (
  code: number | string,
  origin: string,
  kind: MobileWalletErrorKind,
  handling: MobileWalletHandling,
  copyKey: MobileWalletCopyKey,
  report: boolean,
): MobileWalletErrorRow => ({
  code,
  origin,
  kind,
  handling,
  copyKey,
  report,
  provisional: true,
});

const OTHER_NUMBER = "other_number";
const NO_CODE = "no_code";
const OTHER_STRING = "other_string";

export const MOBILE_WALLET_ERROR_TABLE: readonly MobileWalletErrorRow[] = [
  row(
    -1,
    "ERROR_AUTHORIZATION_FAILED",
    "authorization_failed",
    "clear_token",
    "declined",
    false,
  ),
  row(
    -2,
    "ERROR_INVALID_PAYLOADS",
    "invalid_payloads",
    "report",
    "generic",
    true,
  ),
  row(-3, "ERROR_NOT_SIGNED", "not_signed", "keep_token", "not_signed", false),
  row(-4, "ERROR_NOT_SUBMITTED", "not_submitted", "report", "generic", true),
  row(-5, "spec ERROR_NOT_CLONED", "not_cloned", "report", "generic", true),
  row(
    -6,
    "spec ERROR_TOO_MANY_PAYLOADS",
    "too_many_payloads",
    "report",
    "generic",
    true,
  ),
  row(
    -7,
    "spec ERROR_CHAIN_NOT_SUPPORTED",
    "chain_not_supported",
    "retry_mainnet_once",
    "wallet_not_supported",
    false,
  ),
  row(
    -100,
    "ERROR_ATTEST_ORIGIN_ANDROID (web-origin attestation, not DAL)",
    "attest_origin_failed",
    "report",
    "identity_unverified",
    true,
  ),
  row(
    OTHER_NUMBER,
    "wallet-specific JSON-RPC error",
    "wallet_error",
    "report",
    "generic",
    true,
  ),
  row(
    "ERROR_WALLET_NOT_FOUND",
    "ActivityNotFoundException: no MWA wallet",
    "wallet_not_found",
    "retry_without_base_uri",
    "install_wallet",
    false,
  ),
  row(
    "Session not established: Local association cancelled by user",
    "member backed out of the chooser; also a back-to-back session while the last wallet activity is still finishing (B2 waits for the hand-back before its one automatic retry)",
    "cancelled",
    "keep_token",
    "cancelled",
    false,
  ),
  row(
    "Timed out waiting for local association to be ready",
    "association not ready within 10 s",
    "association_timeout",
    "timeout",
    "timeout",
    false,
  ),
  row(
    "Timed out waiting for response",
    "no wallet response within 90 s",
    "response_timeout",
    "timeout",
    "timeout",
    false,
  ),
  row(
    "Failed to end session",
    "native endSession rejected in transact finally",
    "end_session_failed",
    "use_captured_result",
    "generic",
    true,
  ),
  row(
    "EUNSPECIFIED",
    "CancellationException: Back on the wallet's authorize or sign sheet, or the wallet process died (B0); reported: a wallet crash is indistinguishable from Back",
    "cancelled",
    "keep_token",
    "cancelled",
    true,
  ),
  row(
    "ERROR_SESSION_TIMEOUT",
    "browser build only",
    "session_timeout",
    "timeout",
    "timeout",
    false,
  ),
  row(
    "ERROR_SESSION_CLOSED",
    "browser build only",
    "session_closed",
    "keep_token",
    "cancelled",
    false,
  ),
  row(
    "ERROR_ASSOCIATION_CANCELLED",
    "browser build only",
    "association_cancelled",
    "keep_token",
    "cancelled",
    false,
  ),
  row(
    NO_CODE,
    "JS error, LINKING_ERROR or the non-Android Proxy",
    "unavailable",
    "report",
    "unavailable",
    true,
  ),
  row(
    OTHER_STRING,
    "any other native string (ticket: anything else)",
    "wallet_error",
    "report",
    "generic",
    true,
  ),
];

const ROWS_BY_CODE = new Map<number | string, MobileWalletErrorRow>(
  MOBILE_WALLET_ERROR_TABLE.map((entry) => [entry.code, entry]),
);

function rowFor(code: number | string): MobileWalletErrorRow {
  return ROWS_BY_CODE.get(code) as MobileWalletErrorRow;
}

/**
 * The raw MWA code. Outside the transact callback the library has already
 * turned `JSON_RPC_ERROR` into a numeric `code`; inside the callback the raw
 * React Native rejection still carries `userInfo.jsonRpcErrorCode`.
 */
export function readMobileWalletRawCode(
  error: unknown,
): number | string | null {
  if (!error || typeof error !== "object") return null;
  const { code, userInfo } = error as {
    code?: unknown;
    userInfo?: { jsonRpcErrorCode?: unknown } | null;
  };
  if (code === "JSON_RPC_ERROR") {
    const jsonRpcCode = userInfo?.jsonRpcErrorCode;
    return typeof jsonRpcCode === "number" && Number.isInteger(jsonRpcCode)
      ? jsonRpcCode
      : code;
  }
  if (typeof code === "number" && Number.isFinite(code)) return code;
  if (typeof code === "string" && code.length > 0) return code;
  return null;
}

export function classifyMobileWalletError(
  error: unknown,
): MobileWalletErrorRow {
  const code = readMobileWalletRawCode(error);
  if (code === null) return rowFor(NO_CODE);
  if (typeof code === "number") {
    return ROWS_BY_CODE.get(code) ?? rowFor(OTHER_NUMBER);
  }
  if (code === OTHER_NUMBER || code === NO_CODE || code === OTHER_STRING) {
    return rowFor(OTHER_STRING);
  }
  return ROWS_BY_CODE.get(code) ?? rowFor(OTHER_STRING);
}
