import { SEEDED_COUNTRIES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { tryMockAdminV2MoneyHomeRequest } from "@/lib/mockAdminV2MoneyHome";

import {
  DASHBOARD_ANSWER_INCOMPLETE,
  readDashboardAnswer,
} from "./dashboardAnswer";

/** The Phase 4 mock's answer (#4378) for one country and range. */
function mockAnswer(query: Record<string, string>): Record<string, unknown> {
  const result = tryMockAdminV2MoneyHomeRequest({
    method: "GET",
    path: ["admin", "dashboard", "insights"],
    searchParams: new URLSearchParams(query),
    body: undefined,
    role: "viewer",
  });
  if (!result || result.status !== 200) {
    throw new Error("The mock does not answer the dashboard read.");
  }
  return structuredClone(result.body) as Record<string, unknown>;
}

const LINE = { currency: "USD", conversions: 1, gmv: 20, payout: 1 };

describe("readDashboardAnswer", () => {
  it("passes every answer the Phase 4 mock gives, as it is", () => {
    const markets = ["", ...SEEDED_COUNTRIES.map((country) => country.iso2)];
    for (const market of markets) {
      for (const range of ["7d", "30d", "90d", "all"]) {
        const answer = mockAnswer(market ? { range, market } : { range });
        expect(readDashboardAnswer(answer)).toBe(answer);
      }
    }
  });

  it("passes a server from before #4416, with no lines per currency", () => {
    const answer = mockAnswer({ range: "30d" });
    delete answer.currencyBreakdown;
    delete answer.priorCurrencyBreakdown;
    for (const row of [
      ...(answer.topOffers as Record<string, unknown>[]),
      ...(answer.networkBreakdown as Record<string, unknown>[]),
    ]) {
      delete row.moneyByCurrency;
    }
    expect(readDashboardAnswer(answer)).toBe(answer);
  });

  it("passes a server from before #4965 with no bank-details figure, and one whose bank-details read failed (null)", () => {
    const older = mockAnswer({ range: "30d" });
    delete older.awaitingPayoutDetailsByCurrency;
    expect(readDashboardAnswer(older)).toBe(older);
    const failed = mockAnswer({ range: "30d" });
    failed.awaitingPayoutDetailsByCurrency = null;
    expect(readDashboardAnswer(failed)).toBe(failed);
  });

  it("refuses an answer missing a block the page reads", () => {
    for (const block of [
      "kpis",
      "period",
      "topOffers",
      "networkBreakdown",
      "withdrawByStatus",
      "withdrawMetrics",
    ]) {
      const answer = mockAnswer({ range: "30d" });
      delete answer[block];
      expect(() => readDashboardAnswer(answer), block).toThrow(
        DASHBOARD_ANSWER_INCOMPLETE,
      );
    }
    expect(() => readDashboardAnswer(null)).toThrow(
      DASHBOARD_ANSWER_INCOMPLETE,
    );
  });

  it("refuses money that is not a number, rather than print NaN", () => {
    const broken: [string, (answer: Record<string, unknown>) => void][] = [
      [
        "a line with no payout",
        (a) => {
          a.currencyBreakdown = [{ currency: "USD", conversions: 1, gmv: 20 }];
        },
      ],
      [
        "a line before with a text amount",
        (a) => {
          a.priorCurrencyBreakdown = [{ ...LINE, gmv: "20.00" }];
        },
      ],
      [
        "a line with no currency",
        (a) => {
          a.currencyBreakdown = [{ ...LINE, currency: undefined }];
        },
      ],
      [
        "a row line with an endless amount",
        (a) => {
          const [row] = a.topOffers as Record<string, unknown>[];
          row.moneyByCurrency = [{ ...LINE, payout: Infinity }];
        },
      ],
      [
        "a row with no payout",
        (a) => {
          const [row] = a.networkBreakdown as Record<string, unknown>[];
          delete row.payout;
        },
      ],
      [
        "a KPI total that is not a number",
        (a) => {
          const kpis = a.kpis as { current: Record<string, unknown> };
          kpis.current.conversionTotalSaleAmount = null;
        },
      ],
      [
        "a bank-details line with a text total (#4965)",
        (a) => {
          a.awaitingPayoutDetailsByCurrency = [
            { currency: "THB", count: 1, total: "800.00" },
          ];
        },
      ],
      [
        "a bank-details line with no count",
        (a) => {
          a.awaitingPayoutDetailsByCurrency = [{ currency: "THB", total: 800 }];
        },
      ],
      [
        "a bank-details line with no currency",
        (a) => {
          a.awaitingPayoutDetailsByCurrency = [{ count: 1, total: 800 }];
        },
      ],
      [
        "a bank-details figure that is not a list",
        (a) => {
          a.awaitingPayoutDetailsByCurrency = { THB: 800 };
        },
      ],
      [
        "a day series that is not a list",
        (a) => {
          a.statistics = { day: { categories: [], series: null } };
        },
      ],
    ];
    for (const [what, breakIt] of broken) {
      const answer = mockAnswer({ range: "30d" });
      breakIt(answer);
      expect(() => readDashboardAnswer(answer), what).toThrow(
        DASHBOARD_ANSWER_INCOMPLETE,
      );
    }
  });
});
