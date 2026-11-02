import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { tryMockHeldConversionsRequest } from "@/lib/mockHeldConversions";
import { BOARD_ROWS, boardList, emptyList } from "@/redesign/held/heldFixtures";

const PATH = "admin/money-operations/held-conversions";

function call(method = "GET", path = PATH) {
  return tryMockHeldConversionsRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(),
    body: undefined,
    role: "viewer",
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockHeldConversions (#4202)", () => {
  it("stays out of the way unless the switch names it, so the dashboard keeps its list", () => {
    expect(call()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "missing-orders:empty");
    expect(call()).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:board");
    expect(call()).toBeNull();
  });

  it("draws the boards' rows, nothing held, could not load and the HQ-only refusal", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(call()).toEqual({ status: 200, body: boardList });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:empty");
    expect(call()).toEqual({ status: 200, body: emptyList });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:error");
    expect(call()).toEqual({
      status: 500,
      body: {
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${PATH}`,
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(call()).toEqual({
      status: 403,
      body: {
        statusCode: 403,
        message: "Money and attribution decisions are HQ-only.",
        timestamp: expect.any(String),
        path: `/${PATH}`,
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused,held-conversions:board");
    expect(call()?.status).toBe(200);
  });

  it("answers only the list read", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(call("POST", `${PATH}/preview`)).toBeNull();
    expect(call("POST", `${PATH}/decide`)).toBeNull();
    expect(call("GET", "admin/money-operations/unclaimed")).toBeNull();
  });

  it("the board's counts and payout totals add up to its rows", () => {
    const count = (key: "flag_reason" | "evidence", value: string) =>
      BOARD_ROWS.filter((row) => row[key] === value).length;
    expect(boardList.total).toBe(BOARD_ROWS.length);
    for (const [reason, n] of Object.entries(boardList.by_reason)) {
      expect(count("flag_reason", reason)).toBe(n);
    }
    for (const [bucket, n] of Object.entries(boardList.evidence)) {
      expect(count("evidence", bucket)).toBe(n);
    }
    for (const [currency, total] of Object.entries(
      boardList.payout_by_currency,
    )) {
      // Every board payout has exactly two decimals, so whole cents add exactly.
      const cents = BOARD_ROWS.filter((row) => row.currency === currency)
        .map((row) => Number(String(row.payout).replace(".", "")))
        .reduce((sum, value) => sum + value, 0);
      expect(
        `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`,
      ).toBe(total);
    }
  });

  it("is wired into mockApiCore: the switch reaches the page, and unset keeps the four THB rows", async () => {
    const get = () =>
      handleMockApiRequest({
        method: "GET",
        path: PATH.split("/"),
        searchParams: new URLSearchParams(),
        body: undefined,
        role: "viewer",
      });
    expect(((await get()).body as { total: number }).total).toBe(4);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:board");
    expect(((await get()).body as { total: number }).total).toBe(10);
  });
});
