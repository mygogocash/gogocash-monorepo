import { describe, expect, it } from "vitest";

import { mapListCheckToWalletTxRows } from "@mobile/api/walletTransactions";

/*
 * Wallet history shows each brand's logo (owner, 2026-10-23). The API hands
 * every conversion its offer's card logo as `offer_logo` (null when there is
 * none); the mapper keeps it raw (the API's contract test runs this mapper, so
 * it takes no app-only imports) and the row mark sizes it like a brand card.
 */
const shop = (overrides: Record<string, unknown>) => ({
  _id: "c1",
  conversion_id: "c1",
  conversion_status: "approved",
  currency: "THB",
  datetime_conversion: "2026-09-24T10:00:00.000Z",
  offer_name: "Lazada",
  payoutNew: 22.49,
  ...overrides,
});

describe("wallet history brand logos", () => {
  it("mapListCheckToWalletTxRows > given a shop purchase with offer_logo > then the row carries that logo ref", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [shop({ offer_logo: " https://cdn.example/lazada.png " })],
      withdrawList: [],
    });
    expect(row.logoRef).toBe("https://cdn.example/lazada.png");
  });

  it("mapListCheckToWalletTxRows > given no logo, a blank one or a minted payout > then the row keeps its kind icon", () => {
    const rows = mapListCheckToWalletTxRows({
      allConversions: [
        shop({ _id: "a", conversion_id: "a", offer_logo: null }),
        shop({ _id: "b", conversion_id: "b", offer_logo: "   " }),
        shop({ _id: "c", conversion_id: "c" }),
        shop({ _id: "d", conversion_id: "d", offer_name: "reward_conversion_quest", offer_logo: "https://cdn.example/x.png" }),
      ],
      withdrawList: [],
    });
    expect(rows.map((row) => row.logoRef)).toEqual([undefined, undefined, undefined, undefined]);
  });
});
