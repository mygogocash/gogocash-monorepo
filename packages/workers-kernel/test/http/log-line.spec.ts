import { afterEach, describe, expect, it, vi } from "vitest";
import * as edgeKit from "@gogocash/edge-kit";

import { unauthorizedException } from "../../src/admin/nest-exception.ts";
import { DriverRefusal } from "../../src/bson/decode.ts";
import { StoredValueError } from "../../src/bson/extras.ts";
import { HttpError } from "../../src/http/errors.ts";
import { exceptionResponse } from "../../src/http/response.ts";
import * as url from "../../src/http/url.ts";

const NOW = new Date("2026-10-01T03:04:05.678Z");
const REQUEST = new Request("https://worker.test/countries?market=TH");
// A Telegram bot token in the path. Its log line must never carry the secret.
const BOT = new Request("https://worker.test/bot123456:SECRET-T0KEN/x?token=abc");

/** The one console.error line exceptionResponse writes for `error`, and the response it answers. */
async function logged(error: unknown, request: Request = REQUEST): Promise<{ line: string; status: number; body: string }> {
  const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const response = await exceptionResponse(request, error, NOW);
    expect(spy).toHaveBeenCalledTimes(1);
    return { line: String(spy.mock.calls[0]![0]), status: response.status, body: await response.text() };
  } finally {
    spy.mockRestore();
  }
}

describe("the 500 log line carries no stored value or connection detail", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a foreign error's class name, never its message", async () => {
    const { line, status, body } = await logged(new Error("connect failed: host=db.internal user=admin_rw"));
    expect(line).toBe("GET /countries?market=[redacted] → 500: Error");
    expect(status).toBe(500);
    expect(body).toBe(
      '{"statusCode":500,"message":"Internal server error","timestamp":"2026-10-01T03:04:05.678Z","path":"/countries?market=[redacted]"}',
    );
  });

  it("adds a short code a driver sets, such as a SQLSTATE or ECONNREFUSED", async () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.0.0.7:5432"), { code: "ECONNREFUSED" });
    expect((await logged(refused)).line).toBe("GET /countries?market=[redacted] → 500: Error ECONNREFUSED");
    const sqlstate = Object.assign(new TypeError("relation app_config.x does not exist"), { code: "42P01" });
    expect((await logged(sqlstate)).line).toBe("GET /countries?market=[redacted] → 500: TypeError 42P01");
  });

  it("drops a code that is not a short token", async () => {
    const odd = Object.assign(new Error("x"), { code: "host=db.internal" });
    expect((await logged(odd)).line).toBe("GET /countries?market=[redacted] → 500: Error");
  });

  it("keeps the value-free detail of the error classes this codebase writes", async () => {
    expect((await logged(new DriverRefusal("invalid-utf8"))).line).toBe(
      "GET /countries?market=[redacted] → 500: the Mongo driver refuses to deserialize this document: invalid-utf8",
    );
    expect((await logged(new StoredValueError("market_home_layout.modules"))).line).toBe(
      "GET /countries?market=[redacted] → 500: market_home_layout.modules is not in any shape the bridge writes",
    );
    expect((await logged(new HttpError(503, "Service Unavailable", "catalog-not-ported"))).line).toBe(
      "GET /countries?market=[redacted] → 503: catalog-not-ported",
    );
  });

  it("names the type of a thrown value that is not an Error", async () => {
    expect((await logged("host=db.internal")).line).toBe("GET /countries?market=[redacted] → 500: string");
  });
});

describe("the Worker's URL sanitiser is edge-kit's, and its log lines redact bot paths (P1 item 7)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("url.ts re-exports edge-kit's sanitiser, not a copy", () => {
    expect(url.sanitiseLogUrl).toBe(edgeKit.sanitiseLogUrl);
    expect(url.redactUrl).toBe(edgeKit.redactUrl);
  });

  it("a 500's log line drops a bot token; the body keeps Nest's path", async () => {
    const { line, body } = await logged(new Error("boom"), BOT);
    expect(line).toBe("GET /bot[redacted]/x?token=[redacted] → 500: Error");
    expect(JSON.parse(body).path).toBe("/bot123456:SECRET-T0KEN/x?token=[redacted]");
  });

  it("a filter-answered exception's line is redacted the same way", async () => {
    const { line, body } = await logged(unauthorizedException("token not found"), BOT);
    expect(line).toBe("GET /bot[redacted]/x?token=[redacted] → 401: token not found");
    expect(JSON.parse(body).path).toBe("/bot123456:SECRET-T0KEN/x?token=[redacted]");
  });
});
