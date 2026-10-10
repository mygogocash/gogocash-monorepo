import * as contracts from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { ALLOWED_ERROR_CODES, sanitisedErrorBody } from "../../src/admin/envelope.ts";
import { forbiddenException, NestHttpException, serviceUnavailableException, unauthorizedException } from "../../src/admin/nest-exception.ts";
import { nestSource } from "./nest-source.ts";

// Cases follow apps/api/src/common/sanitised-exception.filter.ts.
const FILTER = "common/sanitised-exception.filter.ts";

describe("sanitisedErrorBody (SanitisedExceptionFilter)", () => {
  it("given a built-in exception with a message > then {statusCode, message, path}, nothing else", () => {
    expect(sanitisedErrorBody(unauthorizedException("token not found"), "/admin/countries")).toEqual({
      statusCode: 401,
      message: "token not found",
      path: "/admin/countries",
    });
    expect(sanitisedErrorBody(serviceUnavailableException("down"), "/a")).toEqual({ statusCode: 503, message: "down", path: "/a" });
  });

  it("given a timestamp > then it sits between the extras and path, as the filter writes it", () => {
    expect(Object.keys(sanitisedErrorBody(forbiddenException("no"), "/a", "2026-10-10T00:00:00.000Z"))).toEqual([
      "statusCode",
      "message",
      "timestamp",
      "path",
    ]);
  });

  it("given an object body with a code the filter does not allowlist > then the code is dropped", () => {
    const error = new NestHttpException({ statusCode: 403, code: "ADMIN_MCP_READ_NOT_ALLOWLISTED", message: "This admin MCP read is not allowlisted." }, 403);
    expect(sanitisedErrorBody(error, "/admin/countries")).toEqual({
      statusCode: 403,
      message: "This admin MCP read is not allowlisted.",
      path: "/admin/countries",
    });
  });

  it("given a string body, an array message or no message > then the filter's message rules", () => {
    expect(sanitisedErrorBody(new NestHttpException("plain", 409), "/a").message).toBe("plain");
    expect(sanitisedErrorBody(new NestHttpException({ message: ["a must be a string", "b is required"] }, 400), "/a").message).toBe(
      "a must be a string, b is required",
    );
    expect(sanitisedErrorBody(new NestHttpException({ detail: "x" }, 400), "/a").message).toBe("Http Exception");
  });

  it("given an allowlisted code > then only its validated extras pass", () => {
    const body = (response: Record<string, unknown>, status = 429) => sanitisedErrorBody(new NestHttpException(response, status), "/a");
    expect(body({ code: "RATE_LIMITED", message: "m", retry_after_seconds: 1.2, bucket: "principal", secret: "s" })).toEqual({
      statusCode: 429,
      message: "m",
      code: "RATE_LIMITED",
      retry_after_seconds: 2,
      bucket: "principal",
      path: "/a",
    });
    expect(body({ code: "RATE_LIMITED", message: "m", retry_after_seconds: 99999, bucket: "Bad Bucket" })).toMatchObject({ retry_after_seconds: 3600 });
    expect(body({ code: "RATE_LIMITED", message: "m", retry_after_seconds: 0 })).not.toHaveProperty("retry_after_seconds");
    expect(body({ code: "MAINTENANCE", message: "m", retry_after_seconds: "300" }, 503)).not.toHaveProperty("retry_after_seconds");
    expect(body({ code: "GOGOPASS_PILOT_FULL", message: "m", retry_after_seconds: 5 }, 409)).toEqual({
      statusCode: 409,
      message: "m",
      code: "GOGOPASS_PILOT_FULL",
      path: "/a",
    });
    expect(body({ code: "POLICY_CATEGORY_REFERENCED", message: "m", reference_counts: { offers: 3 } }, 409)).toMatchObject({
      reference_counts: { offers: 3 },
    });
    expect(body({ code: "POLICY_CATEGORY_REFERENCED", message: "m", reference_counts: { offers: "3" } }, 409)).not.toHaveProperty("reference_counts");
    expect(body({ code: "PLAY_INTEGRITY_FAILED", message: "m", remediation: "GET_INTEGRITY" }, 403)).toMatchObject({ remediation: "GET_INTEGRITY" });
    expect(body({ code: "PLAY_INTEGRITY_FAILED", message: "m", remediation: "OTHER" }, 403)).not.toHaveProperty("remediation");
    expect(body({ code: "MISSING_ORDER_ALREADY_TRACKED", message: "m", tracked_status: "pending" }, 409)).toMatchObject({ tracked_status: "pending" });
  });

  it("given a Solana rail error with an extra > then its code and status pass and the extra does not (not ported)", () => {
    // The API's filter also copies the validated extra (solanaWithdrawErrorExtras). The kernel does not port it,
    // so a Worker must not serve a Solana rail op. The answer is still the rail's status, never a 500.
    expect(
      sanitisedErrorBody(
        new NestHttpException({ code: "SOLANA_AMOUNT_OUT_OF_RANGE", message: "m", reason: "below_minimum", min_payout_atomic: "100" }, 400),
        "/a",
      ),
    ).toEqual({ statusCode: 400, message: "m", code: "SOLANA_AMOUNT_OUT_OF_RANGE", path: "/a" });
  });

  it("given an Express middleware 4xx > then its fixed text; anything else that is not an HttpException is a 500", () => {
    expect(sanitisedErrorBody({ status: 413, expose: true, type: "entity.too.large", message: "secret body" }, "/a")).toEqual({
      statusCode: 413,
      message: "Request body too large.",
      path: "/a",
    });
    expect(sanitisedErrorBody({ status: 400, expose: true }, "/a").message).toBe("Malformed request body.");
    expect(sanitisedErrorBody({ status: 418, expose: true }, "/a").message).toBe("Request rejected.");
    expect(sanitisedErrorBody({ status: 413, expose: false }, "/a")).toEqual({ statusCode: 500, message: "Internal server error", path: "/a" });
    expect(sanitisedErrorBody(new Error("Mongo topology destroyed"), "/a")).toEqual({ statusCode: 500, message: "Internal server error", path: "/a" });
  });

  it("given a query string > then every value is redacted and the names stay", () => {
    expect(sanitisedErrorBody(forbiddenException("no"), "/admin/flash-sales?market=TH&token=abc&flag").path).toBe(
      "/admin/flash-sales?market=[redacted]&token=[redacted]&flag=[redacted]",
    );
    expect(sanitisedErrorBody(forbiddenException("no"), "/admin/countries?").path).toBe("/admin/countries");
  });
});

/**
 * Resolves the filter's ALLOWED_ERROR_CODES from its source: string literals,
 * spreads of the file's own Sets or of @gogocash/contracts arrays, and
 * constants imported from other API files.
 */
function nestAllowedErrorCodes(): string[] {
  const source = nestSource(FILTER);
  const withoutComments = source.replace(/\/\/[^\n]*/g, "");
  const localSets = new Map<string, string>();
  for (const match of withoutComments.matchAll(/const (\w+) = new Set<string>\(\[([\s\S]*?)\]\);/g)) localSets.set(match[1], match[2]);
  const importedFrom = new Map<string, string>();
  for (const match of source.matchAll(/import \{([^}]*)\} from '(\.[^']+)';/g)) {
    for (const name of match[1].split(",").map((part) => part.trim()).filter(Boolean)) importedFrom.set(name, match[2]);
  }

  const resolve = (name: string): string[] => {
    if (localSets.has(name)) return elements(localSets.get(name)!);
    const fromContracts = (contracts as Record<string, unknown>)[name];
    if (typeof fromContracts === "string") return [fromContracts];
    if (Array.isArray(fromContracts)) return fromContracts as string[];
    const module = importedFrom.get(name);
    if (!module) throw new Error(`cannot resolve ${name}`);
    const file = nestSource(new URL(`${module}.ts`, new URL(FILTER, "file:///")).pathname.slice(1));
    const value = new RegExp(`export const ${name} =\\s*'([^']+)'`).exec(file);
    if (!value) throw new Error(`cannot read ${name} from ${module}`);
    return [value[1]];
  };
  const elements = (list: string): string[] =>
    list
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .flatMap((entry) => {
        const literal = /^'([^']*)'$/.exec(entry);
        if (literal) return [literal[1]];
        return resolve(entry.replace(/^\.\.\./, ""));
      });

  return elements(localSets.get("ALLOWED_ERROR_CODES")!);
}

describe("ALLOWED_ERROR_CODES", () => {
  it("given the filter's source > then the same codes in the same order", () => {
    const nest = nestAllowedErrorCodes();
    expect(nest).toContain("MAINTENANCE");
    expect(nest).toContain("ADD_CONVERSION_FROZEN");
    expect(nest.length).toBeGreaterThan(40);
    expect([...ALLOWED_ERROR_CODES]).toEqual([...new Set(nest)]);
  });

  it("given the admin guards' 403 codes > then none is allowlisted, so their bodies carry no code", () => {
    for (const code of [
      "ADMIN_MCP_READ_NOT_ALLOWLISTED",
      "ADMIN_NATIVE_WRITES_DISABLED",
      "ADMIN_NATIVE_WRITE_NOT_APPROVED",
      "ADMIN_MCP_WRITES_DISABLED",
      "ADMIN_MCP_WRITE_NOT_ALLOWLISTED",
    ]) {
      expect(ALLOWED_ERROR_CODES.has(code)).toBe(false);
    }
  });
});
