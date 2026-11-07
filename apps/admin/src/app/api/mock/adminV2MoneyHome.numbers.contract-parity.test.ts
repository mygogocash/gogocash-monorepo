import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_DASHBOARD_INSIGHTS_PATH,
  ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
  ADMIN_V2_DASHBOARD_NUMBERS_PATH,
  ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
  ADMIN_V2_DASHBOARD_RANGE_PRESETS,
  ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
  adminV2DashboardNumbers,
  type AdminV2DashboardNumbersSource,
} from "@gogocash/contracts";
import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * #5708 S18 slice 1: the mock answers `GET /admin/dashboard/numbers` (the
 * read behind the WebMCP tool `get_dashboard_numbers`) as the API does: its
 * own insights answer for the same range and market, cut down by the
 * contract's `adminV2DashboardNumbers`, which the API's route calls too. So
 * the in-page agent reads the same shape in mock mode. The range and market
 * refusals use the contract's words, the role gate is the API's (`viewer`,
 * no custom role) and the `refused` and `error` states follow the insights
 * read's.
 */
const NUMBERS = ADMIN_V2_DASHBOARD_NUMBERS_PATH.replace(/^\//, "");
const INSIGHTS = ADMIN_V2_DASHBOARD_INSIGHTS_PATH.replace(/^\//, "");
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function get(
  path: string,
  query: Record<string, string> = {},
  role = "viewer",
) {
  return handleMockApiRequest({
    method: "GET",
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body: undefined,
    role,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("mock GET /admin/dashboard/numbers (#5708)", () => {
  it.each(ADMIN_V2_DASHBOARD_RANGE_PRESETS)(
    "answers range %s with the mock insights cut down by the contract",
    async (range) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-07-18T12:00:00.000Z"));

      const numbers = await get(NUMBERS, { range });
      const insights = await get(INSIGHTS, { range });

      expect(numbers.status).toBe(200);
      expect(insights.status).toBe(200);
      expect(numbers.body).toEqual(
        adminV2DashboardNumbers(
          insights.body as AdminV2DashboardNumbersSource,
          range,
          null,
        ),
      );
    },
  );

  it("reads 30 days when no range is sent, and names the market upper case", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-18T12:00:00.000Z"));

    const numbers = await get(NUMBERS, { market: "vn" });
    const insights = await get(INSIGHTS, { range: "30d", market: "VN" });

    expect(numbers.status).toBe(200);
    expect(numbers.body).toMatchObject({ range: "30d", market: "VN" });
    expect(numbers.body).toEqual(
      adminV2DashboardNumbers(
        insights.body as AdminV2DashboardNumbersSource,
        "30d",
        "VN",
      ),
    );
  });

  it("carries only the contract's blocks", async () => {
    const numbers = await get(NUMBERS);

    expect(Object.keys(numbers.body as object).sort()).toEqual(
      [
        "conversions",
        "last_updated",
        "market",
        "members",
        "period",
        "range",
        "withdrawals",
      ].sort(),
    );
  });

  it.each(["custom:2026-07-01:2026-07-02", "7D", "", "14d"])(
    "refuses range %p with the contract words, as the API's pipe does",
    async (range) => {
      const numbers = await get(NUMBERS, { range });

      expect(numbers.status).toBe(400);
      expect(numbers.body).toMatchObject({
        message: ADMIN_V2_DASHBOARD_NUMBERS_RANGE_MESSAGE,
      });
    },
  );

  it("refuses a market that is not two letters with the contract words", async () => {
    const numbers = await get(NUMBERS, { market: "VNM" });

    expect(numbers.status).toBe(400);
    expect(numbers.body).toMatchObject({
      message: ADMIN_V2_DASHBOARD_MARKET_MESSAGE,
    });
  });

  it("admits every built-in role and refuses a custom one, as the API's viewer floor does", async () => {
    for (const role of [
      "viewer",
      "accountant",
      "editor",
      "admin",
      "super_admin",
    ]) {
      expect((await get(NUMBERS, {}, role)).status, role).toBe(200);
    }
    const custom = await get(NUMBERS, {}, "marketing_ops");
    expect(custom.status).toBe(403);
    expect(custom.body).toMatchObject({ message: FORBIDDEN });
  });

  it("answers the refused state as a market outside the admin's countries, and the error state as 500", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "dashboard-numbers:refused");
    const refused = await get(NUMBERS);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      message: ADMIN_V2_OUT_OF_SCOPE_MESSAGE,
    });

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "dashboard-numbers:error");
    expect((await get(NUMBERS)).status).toBe(500);
  });

  it("answers null bank details in the no-bank-details state, never 0", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_V2_MOCK",
      "dashboard-numbers:no-bank-details",
    );

    const numbers = await get(NUMBERS);

    expect(numbers.status).toBe(200);
    expect(
      (numbers.body as { withdrawals: { awaiting_bank_details: unknown } })
        .withdrawals.awaiting_bank_details,
    ).toBeNull();
  });
});
