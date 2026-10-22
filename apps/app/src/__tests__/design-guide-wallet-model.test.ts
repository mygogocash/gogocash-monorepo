import { describe, expect, it } from "vitest";

import type { WalletTxRow } from "@mobile/api/walletTransactions";
import {
  filterWalletRows,
  guideWalletSampleRows,
  isFutureMonth,
  walletAmountTone,
  walletMonthLabel,
  walletPickerYears,
  walletRowKind,
  walletShortDate,
} from "@mobile/screens/guide/wallet/walletGuideModel";

const NOW = new Date(2026, 9, 8, 12); // 8 Oct 2026, the drawing's day

const row = (over: Partial<WalletTxRow>): WalletTxRow => ({
  amount: "+10.00",
  brand: "Shop",
  brandIsLabel: false,
  currency: "THB",
  dateLabel: "",
  id: Math.random().toString(36),
  identifiers: [],
  info: "Item",
  infoIsOrderId: false,
  infoIsStatusFallback: false,
  kind: "earn",
  status: "success",
  statusLabel: "Success",
  ts: NOW.getTime(),
  ...over,
});

describe("wallet guide model (owner, Wallet flow 1, 2026-10-08)", () => {
  it("sample rows > given the fixture build on 8 Oct > then October has the drawing's 8 rows and September its 2", () => {
    const rows = guideWalletSampleRows(NOW);
    expect(filterWalletRows(rows, { month: 9, query: "", tab: "all", year: 2026 })).toHaveLength(8);
    expect(filterWalletRows(rows, { month: 8, query: "", tab: "all", year: 2026 })).toHaveLength(2);
  });

  it("filter > given All time (no month, the default since 2026-10-22) > then every row shows, across months", () => {
    const rows = guideWalletSampleRows(NOW);
    expect(filterWalletRows(rows, { month: null, query: "", tab: "all", year: null })).toHaveLength(10);
    expect(filterWalletRows(rows, { month: null, query: "", tab: "withdraw", year: null }).every((r) => r.kind === "withdraw")).toBe(true);
  });

  it("filter > given the Cashback tab > then withdrawals drop out; the Withdraw tab keeps only them", () => {
    const rows = [row({ kind: "earn" }), row({ amount: "-500.00", kind: "withdraw" })];
    expect(filterWalletRows(rows, { month: 9, query: "", tab: "earn", year: 2026 })).toHaveLength(1);
    expect(filterWalletRows(rows, { month: 9, query: "", tab: "withdraw", year: 2026 })[0]?.kind).toBe("withdraw");
  });

  it("filter > given a search word > then it matches the shop name, the item or the transaction number, any case", () => {
    const rows = [
      row({ brand: "Glow Theory" }),
      row({ brand: "Other", info: "Vitamin C" }),
      row({ brand: "Third", identifiers: [{ title: "Conversion ID", value: "799865501" }] }),
    ];
    const pick = (query: string) => filterWalletRows(rows, { month: 9, query, tab: "all", year: 2026 }).length;
    expect(pick("glow")).toBe(1);
    expect(pick("vitamin")).toBe(1);
    expect(pick("7998")).toBe(1);
  });

  it("month picker > given today is October 2026 > then November is in the future and three years are offered", () => {
    expect(isFutureMonth(2026, 10, NOW)).toBe(true);
    expect(isFutureMonth(2026, 9, NOW)).toBe(false);
    expect(walletPickerYears(NOW)).toEqual([2026, 2025, 2024]);
  });

  it("labels > given Thai > then the pill reads 'ตุลาคม 2026' and a row date '8 ต.ค.'; English reads 'October 2026' / 'Oct 8'", () => {
    expect(walletMonthLabel(2026, 9, "th")).toBe("ตุลาคม 2026");
    expect(walletShortDate(NOW.getTime(), "th")).toBe("8 ต.ค.");
    expect(walletMonthLabel(2026, 9, "en")).toBe("October 2026");
    expect(walletShortDate(NOW.getTime(), "en")).toBe("Oct 8");
  });

  it("row kind > given the money's source > then shop, friend bonus, Quest prize and withdrawal each get their own icon", () => {
    expect(walletRowKind(row({}))).toBe("shop");
    expect(walletRowKind(row({ brand: "Referral bonus", brandIsLabel: true }))).toBe("referral");
    expect(walletRowKind(row({ brand: "GoGoQuest prize", brandIsLabel: true }))).toBe("quest");
    expect(walletRowKind(row({ kind: "withdraw" }))).toBe("withdraw");
  });

  it("amount colour > given each status > then paid-in is Green text, waiting is Ink 3, failed is Ink 3 crossed out, a paid withdrawal is Ink", () => {
    expect(walletAmountTone(row({}))).toEqual({ color: "#005D46", struck: false });
    expect(walletAmountTone(row({ status: "pending" }))).toEqual({ color: "#6B7570", struck: false });
    expect(walletAmountTone(row({ status: "failed" }))).toEqual({ color: "#6B7570", struck: true });
    expect(walletAmountTone(row({ amount: "-1,000.00", kind: "withdraw" }))).toEqual({ color: "#1F2421", struck: false });
  });

  // gogocash-v2's "pending review" case (#3095) is left out: production's wallet
  // API has no pending_review status, so walletGuideModel does not map one.
});
