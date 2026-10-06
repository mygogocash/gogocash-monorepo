import { describe, expect, it } from "vitest";

import {
  MOBILE_WALLET_ERROR_TABLE,
  classifyMobileWalletError,
  readMobileWalletRawCode,
} from "./mobileWallet.errors";

/*
 * Contract v0 §10.8 (PROVISIONAL until the B0 capture, #2993) plus the #2996
 * ticket table. Classification is on the raw `code` only: never the message,
 * never the library's named constants (2.3.0 names -5 ERROR_TOO_MANY_PAYLOADS,
 * which contradicts the MWA spec).
 */

/** What `transact` rejects with after its handleError (outside the callback). */
function protocolError(code: number, message = "wallet error") {
  return Object.assign(new Error(message), {
    name: "SolanaMobileWalletAdapterProtocolError",
    code,
    jsonRpcMessageId: 0,
  });
}

/** Any other native rejection: `code` is the native rejection string. */
function adapterError(code: string, message = "native error") {
  return Object.assign(new Error(message), {
    name: "SolanaMobileWalletAdapterError",
    code,
  });
}

/** The raw React Native rejection seen inside the transact callback. */
function rawJsonRpcRejection(jsonRpcErrorCode: number) {
  return Object.assign(new Error("remote error"), {
    code: "JSON_RPC_ERROR",
    userInfo: { jsonRpcErrorCode },
  });
}

type Expected = {
  kind: string;
  handling: string;
  copyKey: string;
  report: boolean;
};

const declined: Expected = {
  kind: "authorization_failed",
  handling: "clear_token",
  copyKey: "declined",
  report: false,
};
const bug = (kind: string): Expected => ({
  kind,
  handling: "report",
  copyKey: "generic",
  report: true,
});

describe("MWA error mapping (one test per §10.8 row)", () => {
  it("-1 ERROR_AUTHORIZATION_FAILED: clear the token, declined copy", () => {
    expect(classifyMobileWalletError(protocolError(-1))).toMatchObject(
      declined,
    );
  });

  it("-2 ERROR_INVALID_PAYLOADS: a bug, report with generic copy", () => {
    expect(classifyMobileWalletError(protocolError(-2))).toMatchObject(
      bug("invalid_payloads"),
    );
  });

  it("-3 ERROR_NOT_SIGNED: keep the token, no retry, not-signed copy", () => {
    expect(classifyMobileWalletError(protocolError(-3))).toMatchObject({
      kind: "not_signed",
      handling: "keep_token",
      copyKey: "not_signed",
      report: false,
    });
  });

  it("-4 ERROR_NOT_SUBMITTED: report with generic copy", () => {
    expect(classifyMobileWalletError(protocolError(-4))).toMatchObject(
      bug("not_submitted"),
    );
  });

  it("-5 is the spec's ERROR_NOT_CLONED, not the library's TOO_MANY_PAYLOADS", () => {
    expect(classifyMobileWalletError(protocolError(-5))).toMatchObject(
      bug("not_cloned"),
    );
  });

  it("-6 ERROR_TOO_MANY_PAYLOADS: a bug, report with generic copy", () => {
    expect(classifyMobileWalletError(protocolError(-6))).toMatchObject(
      bug("too_many_payloads"),
    );
  });

  it("-7 ERROR_CHAIN_NOT_SUPPORTED: retry once on solana:mainnet, else wallet-not-supported", () => {
    expect(classifyMobileWalletError(protocolError(-7))).toMatchObject({
      kind: "chain_not_supported",
      handling: "retry_mainnet_once",
      copyKey: "wallet_not_supported",
      report: false,
    });
  });

  it("-100 ERROR_ATTEST_ORIGIN_ANDROID: report with identity copy, never a DAL signal", () => {
    expect(classifyMobileWalletError(protocolError(-100))).toMatchObject({
      kind: "attest_origin_failed",
      handling: "report",
      copyKey: "identity_unverified",
      report: true,
    });
  });

  it("any other number is a wallet-specific wallet_error", () => {
    expect(classifyMobileWalletError(protocolError(-32603))).toMatchObject(
      bug("wallet_error"),
    );
    expect(classifyMobileWalletError(protocolError(4001))).toMatchObject(
      bug("wallet_error"),
    );
  });

  it("'ERROR_WALLET_NOT_FOUND': drop baseUri and retry once, else install copy", () => {
    expect(
      classifyMobileWalletError(adapterError("ERROR_WALLET_NOT_FOUND")),
    ).toMatchObject({
      kind: "wallet_not_found",
      handling: "retry_without_base_uri",
      copyKey: "install_wallet",
      report: false,
    });
  });

  it("association cancelled by the member: cancelled copy, keep the token", () => {
    expect(
      classifyMobileWalletError(
        adapterError(
          "Session not established: Local association cancelled by user",
        ),
      ),
    ).toMatchObject({
      kind: "cancelled",
      handling: "keep_token",
      copyKey: "cancelled",
      report: false,
    });
  });

  it("association not ready within 10 s: timeout copy", () => {
    expect(
      classifyMobileWalletError(
        adapterError("Timed out waiting for local association to be ready"),
      ),
    ).toMatchObject({
      kind: "association_timeout",
      handling: "timeout",
      copyKey: "timeout",
      report: false,
    });
  });

  it("no wallet response within 90 s: timeout copy", () => {
    expect(
      classifyMobileWalletError(adapterError("Timed out waiting for response")),
    ).toMatchObject({
      kind: "response_timeout",
      handling: "timeout",
      copyKey: "timeout",
      report: false,
    });
  });

  it("'Failed to end session': use the captured callback result, else generic", () => {
    expect(
      classifyMobileWalletError(adapterError("Failed to end session")),
    ).toMatchObject({
      kind: "end_session_failed",
      handling: "use_captured_result",
      copyKey: "generic",
      report: true,
    });
  });

  it("'EUNSPECIFIED' (Back on a wallet sheet, or the wallet died: B0) is a reported cancel that keeps the token", () => {
    expect(
      classifyMobileWalletError(adapterError("EUNSPECIFIED")),
    ).toMatchObject({
      kind: "cancelled",
      handling: "keep_token",
      copyKey: "cancelled",
      report: true,
    });
  });

  it("browser-only 'ERROR_SESSION_TIMEOUT' maps like the timeout rows", () => {
    expect(
      classifyMobileWalletError(adapterError("ERROR_SESSION_TIMEOUT")),
    ).toMatchObject({
      kind: "session_timeout",
      copyKey: "timeout",
      report: false,
    });
  });

  it("browser-only 'ERROR_SESSION_CLOSED' maps like the cancel row", () => {
    expect(
      classifyMobileWalletError(adapterError("ERROR_SESSION_CLOSED")),
    ).toMatchObject({
      kind: "session_closed",
      copyKey: "cancelled",
      report: false,
    });
  });

  it("browser-only 'ERROR_ASSOCIATION_CANCELLED' maps like the cancel row", () => {
    expect(
      classifyMobileWalletError(adapterError("ERROR_ASSOCIATION_CANCELLED")),
    ).toMatchObject({
      kind: "association_cancelled",
      copyKey: "cancelled",
      report: false,
    });
  });

  it("an error without code (JS error, LINKING_ERROR, non-Android Proxy) is unavailable", () => {
    expect(
      classifyMobileWalletError(new Error("doesn't seem to be linked")),
    ).toMatchObject({
      kind: "unavailable",
      handling: "report",
      copyKey: "unavailable",
      report: true,
    });
    expect(classifyMobileWalletError("boom")).toMatchObject({
      kind: "unavailable",
    });
    expect(classifyMobileWalletError(undefined)).toMatchObject({
      kind: "unavailable",
    });
  });

  it("an unknown string code is a wallet_error (ticket: anything else)", () => {
    expect(
      classifyMobileWalletError(
        adapterError("ERROR_FORBIDDEN_WALLET_BASE_URL"),
      ),
    ).toMatchObject(bug("wallet_error"));
  });
});

describe("raw code extraction", () => {
  it("reads the JSON-RPC number from a raw in-callback JSON_RPC_ERROR rejection", () => {
    expect(readMobileWalletRawCode(rawJsonRpcRejection(-7))).toBe(-7);
    expect(classifyMobileWalletError(rawJsonRpcRejection(-1))).toMatchObject(
      declined,
    );
  });

  it("classifies on the code, never on the message", () => {
    const misleading = protocolError(-3, "ERROR_WALLET_NOT_FOUND -1 cancelled");
    expect(classifyMobileWalletError(misleading)).toMatchObject({
      kind: "not_signed",
    });
  });

  it("a JSON_RPC_ERROR without a numeric jsonRpcErrorCode is a wallet_error", () => {
    const broken = Object.assign(new Error("x"), {
      code: "JSON_RPC_ERROR",
      userInfo: { jsonRpcErrorCode: "-1" },
    });
    expect(classifyMobileWalletError(broken)).toMatchObject(
      bug("wallet_error"),
    );
  });

  it("the table lists exactly the contract rows and is marked provisional", () => {
    expect(MOBILE_WALLET_ERROR_TABLE.map((row) => row.code)).toEqual([
      -1,
      -2,
      -3,
      -4,
      -5,
      -6,
      -7,
      -100,
      "other_number",
      "ERROR_WALLET_NOT_FOUND",
      "Session not established: Local association cancelled by user",
      "Timed out waiting for local association to be ready",
      "Timed out waiting for response",
      "Failed to end session",
      "EUNSPECIFIED",
      "ERROR_SESSION_TIMEOUT",
      "ERROR_SESSION_CLOSED",
      "ERROR_ASSOCIATION_CANCELLED",
      "no_code",
      "other_string",
    ]);
    expect(MOBILE_WALLET_ERROR_TABLE.every((row) => row.provisional)).toBe(
      true,
    );
  });
});
