import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  mapListCheckToWalletTxRows,
  resolveConversionIdentifiers,
} from "@mobile/api/walletTransactions";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

describe("wallet earn identifiers (#1019)", () => {
  it("resolveConversionIdentifiers > given conversion_id + order adv_sub > then returns both labeled slots", () => {
    expect(
      resolveConversionIdentifiers({
        conversion_id: "236123929298507",
        adv_sub1: "2606263KDC602P",
        adv_sub2: "TH",
      }),
    ).toEqual([
      { title: "Conversion ID", value: "236123929298507" },
      { title: "Order ID", value: "2606263KDC602P" },
    ]);
  });

  it("resolveConversionIdentifiers > given only conversion_id > then single Conversion ID slot", () => {
    expect(
      resolveConversionIdentifiers({
        conversion_id: "236123929298507",
        adv_sub2: "TH",
      }),
    ).toEqual([{ title: "Conversion ID", value: "236123929298507" }]);
  });

  it("mapListCheckToWalletTxRows > given dual IDs > then row carries identifiers and keeps product title separate", () => {
    const [row] = mapListCheckToWalletTxRows({
      allConversions: [
        {
          conversion_id: "236123929298507",
          offer_name: "Shopee TH - CPS",
          payoutNew: 1.22,
          currency: "THB",
          conversion_status: "pending",
          datetime_conversion: "2026-06-26T00:00:00.000Z",
          adv_sub1: "2606263KDC602P",
          affiliate_remarks: "Wireless Earbuds Pro",
        },
      ],
      withdrawList: [],
    });
    expect(row.identifiers).toEqual([
      { title: "Conversion ID", value: "236123929298507" },
      { title: "Order ID", value: "2606263KDC602P" },
    ]);
    expect(row.info).toBe("Wireless Earbuds Pro");
    expect(row.infoIsOrderId).toBe(false);
  });

  it("CustomerWalletScreen > renders labeled copyable identifier slots", () => {
    const walletSource = fs.readFileSync(
      path.join(mobileRoot, "src/screens/CustomerWalletScreen.tsx"),
      "utf8",
    );
    expect(walletSource).toContain("identifiers");
    expect(walletSource).toContain("copyToClipboard");
    expect(walletSource).toContain("WalletTxIdentifierSlots");
    expect(walletSource).toContain("tc(slot.title)");
  });
});
