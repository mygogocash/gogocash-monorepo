/**
 * Markets (tab 71, #4263): the write adapter under the page. The page tests
 * mock this module, so the bodies it sends are pinned here: the fee lane the
 * admin chose, the crypto rail and English only, the hold reason, and the
 * "all three or none" read.
 */
import type { CountryFeeLane } from "@gogocash/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  getMarketAvailability: vi.fn(),
  getAppChrome: vi.fn(),
  listCountries: vi.fn(),
  updateMarketAvailability: vi.fn(),
  createCountry: vi.fn(),
}));
const shared = vi.hoisted(() => ({ getMarketsSummary: vi.fn() }));

vi.mock("@/lib/api", () => ({ default: client, apiClient: client }));
vi.mock("@/lib/api/adminV2SharedApi", () => shared);

import {
  addCountry,
  loadMarketsOverview,
  loadMarketsSummary,
  setMarketSwitch,
} from "./marketsApi";

const VIEW = {
  availability: { VN: { launched: true, withdrawalsEnabled: true } },
  recorded: [],
  readiness: [],
};
const CHROME = { chrome: {}, recorded: [] };
const COUNTRIES = [
  {
    iso2: "VN",
    name: "Vietnam",
    timezone: "Asia/Ho_Chi_Minh",
    locale_ids: ["en", "vi"],
    payout_rails: ["crypto"],
    fee_lane: "USD",
  },
];

beforeEach(() => {
  for (const fn of Object.values(client)) fn.mockReset();
  shared.getMarketsSummary.mockReset();
  client.getMarketAvailability.mockResolvedValue(VIEW);
  client.getAppChrome.mockResolvedValue(CHROME);
  client.listCountries.mockResolvedValue({ countries: COUNTRIES });
});

describe("addCountry", () => {
  it.each<CountryFeeLane>(["USD", "THB"])(
    "sends the %s lane the admin chose, English only and the crypto rail, nothing else",
    async (feeLane) => {
      client.createCountry.mockResolvedValue({ countries: [] });
      await addCountry({
        iso2: "SG",
        name: "Singapore",
        timezone: "Asia/Singapore",
        feeLane,
      });
      expect(client.createCountry).toHaveBeenCalledTimes(1);
      expect(client.createCountry.mock.calls[0]).toStrictEqual([
        {
          iso2: "SG",
          name: "Singapore",
          timezone: "Asia/Singapore",
          locale_ids: ["en"],
          payout_rails: ["crypto"],
          fee_lane: feeLane,
        },
      ]);
    },
  );

  it("answers what the server answered and passes a refusal through", async () => {
    client.createCountry.mockResolvedValueOnce({ countries: COUNTRIES });
    await expect(
      addCountry({
        iso2: "VN",
        name: "Vietnam",
        timezone: "Asia/Ho_Chi_Minh",
        feeLane: "USD",
      }),
    ).resolves.toStrictEqual({ countries: COUNTRIES });

    const refusal = { status: 409, data: { message: "Country exists" } };
    client.createCountry.mockRejectedValueOnce(refusal);
    await expect(
      addCountry({
        iso2: "VN",
        name: "Vietnam",
        timezone: "Asia/Ho_Chi_Minh",
        feeLane: "USD",
      }),
    ).rejects.toBe(refusal);
  });
});

describe("setMarketSwitch", () => {
  it("passes the close reason through unchanged as holdReason", async () => {
    client.updateMarketAvailability.mockResolvedValue(VIEW);
    await expect(
      setMarketSwitch({
        market: "VN",
        launched: false,
        holdReason: "Partner contract ended",
      }),
    ).resolves.toBe(VIEW);
    expect(client.updateMarketAvailability.mock.calls[0]).toStrictEqual([
      { market: "VN", launched: false, holdReason: "Partner contract ended" },
    ]);
  });

  it("passes the pause reason through, and sends none when the page sends none", async () => {
    client.updateMarketAvailability.mockResolvedValue(VIEW);
    await setMarketSwitch({
      market: "TH",
      withdrawalsEnabled: false,
      holdReason: "Bank outage",
    });
    await setMarketSwitch({ market: "VN", withdrawalsEnabled: true });
    expect(client.updateMarketAvailability.mock.calls).toStrictEqual([
      [{ market: "TH", withdrawalsEnabled: false, holdReason: "Bank outage" }],
      [{ market: "VN", withdrawalsEnabled: true }],
    ]);
  });
});

describe("loadMarketsOverview", () => {
  it("answers the three reads together", async () => {
    await expect(loadMarketsOverview()).resolves.toStrictEqual({
      view: VIEW,
      chrome: CHROME,
      countries: COUNTRIES,
    });
  });

  it.each([
    ["the switches", "getMarketAvailability"],
    ["the app menu", "getAppChrome"],
    ["the country list", "listCountries"],
  ] as const)(
    "fails as a whole when %s cannot be read, so no state is guessed",
    async (_part, method) => {
      const failure = { status: 503, data: { message: "Service unavailable" } };
      client[method].mockRejectedValueOnce(failure);
      await expect(loadMarketsOverview()).rejects.toBe(failure);
    },
  );
});

describe("loadMarketsSummary", () => {
  it("reads the #4361 summary route", async () => {
    const summary = { summary: { counts: {}, totals: {}, items: {} } };
    shared.getMarketsSummary.mockResolvedValue(summary);
    await expect(loadMarketsSummary()).resolves.toBe(summary);
    expect(shared.getMarketsSummary).toHaveBeenCalledTimes(1);
  });
});
