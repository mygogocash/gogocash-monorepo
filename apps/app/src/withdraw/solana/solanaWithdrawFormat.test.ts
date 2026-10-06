import { describe, expect, it } from "vitest";

import {
  formatThbMinor,
  formatThbPerUsdE8,
  formatUsdcAtomic,
  isSolanaExplorerUrl,
  shortSolanaAddress,
  solanaExplorerUrlForRow,
} from "./solanaWithdrawFormat";

/*
 * Display helpers for the Solana withdraw panel and history (contract v0
 * §6.1 units). String arithmetic only: the app never turns a money string
 * into a float.
 */

const SIGNATURE =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const RECEIPT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

describe("formatUsdcAtomic (6 decimals)", () => {
  it.each([
    ["2673002", "2.673002"],
    ["1000000", "1.00"],
    ["5000000", "5.00"],
    ["1500000", "1.50"],
    ["1", "0.000001"],
    ["0", "0.00"],
    ["123456789012", "123,456.789012"],
  ])("%s -> %s", (atomic, text) => {
    expect(formatUsdcAtomic(atomic)).toBe(text);
  });

  it("refuses a non-decimal string", () => {
    expect(formatUsdcAtomic("2.67")).toBe("—");
    expect(formatUsdcAtomic("")).toBe("—");
  });
});

describe("formatThbMinor (satang)", () => {
  it.each([
    ["10000", "100.00"],
    ["1000", "10.00"],
    ["5", "0.05"],
    ["0", "0.00"],
    ["123456789", "1,234,567.89"],
  ])("%s -> %s", (minor, text) => {
    expect(formatThbMinor(minor)).toBe(text);
  });

  it("refuses a non-decimal string", () => {
    expect(formatThbMinor("-1")).toBe("—");
  });
});

describe("formatThbPerUsdE8 (THB per 1 USD, times 10^8)", () => {
  it.each([
    ["3367000000", "33.67"],
    ["3512345678", "35.12345678"],
    ["4000000000", "40.00"],
    ["3398765432", "33.98765432"],
  ])("%s -> %s", (e8, text) => {
    expect(formatThbPerUsdE8(e8)).toBe(text);
  });
});

describe("shortSolanaAddress", () => {
  it("keeps the first and last four characters, case intact", () => {
    expect(shortSolanaAddress("HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4")).toBe(
      "HupS…g9D4",
    );
  });

  it("leaves a short value whole", () => {
    expect(shortSolanaAddress("abcdefgh")).toBe("abcdefgh");
  });
});

describe("solanaExplorerUrlForRow (contract v0 §7.1 explorer_url rule)", () => {
  it("links the transaction, with ?cluster=devnet on devnet", () => {
    expect(
      solanaExplorerUrlForRow({
        cluster: "devnet",
        signature: SIGNATURE,
        receiptAddress: RECEIPT,
        landedByForeignTx: false,
      }),
    ).toBe(`https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`);
    expect(
      solanaExplorerUrlForRow({
        cluster: "mainnet",
        signature: SIGNATURE,
        receiptAddress: RECEIPT,
        landedByForeignTx: false,
      }),
    ).toBe(`https://explorer.solana.com/tx/${SIGNATURE}`);
  });

  it("links the receipt address when a foreign transaction landed it (D-R26)", () => {
    expect(
      solanaExplorerUrlForRow({
        cluster: "devnet",
        signature: SIGNATURE,
        receiptAddress: RECEIPT,
        landedByForeignTx: true,
      }),
    ).toBe(`https://explorer.solana.com/address/${RECEIPT}?cluster=devnet`);
  });

  it("returns null without a usable cluster or base58 value", () => {
    expect(
      solanaExplorerUrlForRow({
        cluster: "testnet",
        signature: SIGNATURE,
        receiptAddress: RECEIPT,
        landedByForeignTx: false,
      }),
    ).toBeNull();
    expect(
      solanaExplorerUrlForRow({
        cluster: "devnet",
        signature: "not/base58",
        receiptAddress: "",
        landedByForeignTx: false,
      }),
    ).toBeNull();
  });
});

describe("isSolanaExplorerUrl", () => {
  it("accepts only https://explorer.solana.com/", () => {
    expect(isSolanaExplorerUrl(`https://explorer.solana.com/tx/${SIGNATURE}`)).toBe(true);
    expect(isSolanaExplorerUrl("https://explorer.solana.com.evil.io/tx/x")).toBe(false);
    expect(isSolanaExplorerUrl("javascript:alert(1)")).toBe(false);
    expect(isSolanaExplorerUrl(null)).toBe(false);
  });
});
