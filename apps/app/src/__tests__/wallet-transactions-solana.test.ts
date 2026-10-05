import { describe, expect, it } from "vitest";

import {
  formatWalletTxInfo,
  mapListCheckToWalletTxRows,
} from "@mobile/api/walletTransactions";
import { translateCopy } from "@mobile/i18n/messages";

/*
 * #2997 history: a Solana USDC withdrawal reads "Solana wallet · <short
 * address>", and a paid row links Solana Explorer (contract v0 §7.1 rule:
 * the transaction, or the receipt when a foreign transaction landed it;
 * devnet appends ?cluster=devnet). The address is never lowercased.
 */

const ADDRESS = "HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4";
const SIGNATURE =
  "5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru";
const RECEIPT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";

const solanaRow = (overrides: Record<string, unknown> = {}) => ({
  _id: "cddbbad6db231771bc0060be",
  amount_total: 100,
  amount_net: 90,
  currency: "THB",
  status: "pending",
  method: "solana_usdc",
  withdraw_mode: "solana_claim",
  address: "",
  bank_name: "",
  account_number: "",
  account_name: "member01",
  createdAt: "2026-10-02T06:21:10.000Z",
  solana_cluster: "devnet",
  solana_recipient: ADDRESS,
  solana_receipt_address: RECEIPT,
  solana_claim_state: "submitted",
  ...overrides,
});

function mapOne(row: Record<string, unknown>) {
  const [mapped] = mapListCheckToWalletTxRows({
    allConversions: [],
    withdrawList: [row],
  });
  if (!mapped) throw new Error("no row");
  return mapped;
}

const en = (english: string, values?: Readonly<Record<string, string | number>>) =>
  translateCopy(english, "en", values);

describe("walletTransactions.mapWithdraw for Solana USDC rows", () => {
  it("shows 'Solana wallet · <short address>' with the case kept", () => {
    const row = mapOne(solanaRow());
    expect(formatWalletTxInfo(row, en)).toBe("Solana wallet · HupS…g9D4");
    expect(row.infoValues).toEqual({ address: "HupS…g9D4" });
    expect(row.status).toBe("pending");
    expect(row.explorerUrl).toBeUndefined();
  });

  it("translates the label and keeps the address data", () => {
    const row = mapOne(solanaRow());
    const th = formatWalletTxInfo(row, (english, values) =>
      translateCopy(english, "th", values),
    );
    expect(th).not.toContain("Solana wallet");
    expect(th).toContain("HupS…g9D4");
  });

  it("links the transaction on a paid devnet row", () => {
    const row = mapOne(
      solanaRow({
        status: "paid",
        solana_claim_state: "finalized",
        solana_signature: SIGNATURE,
      }),
    );
    expect(row.status).toBe("success");
    expect(row.explorerUrl).toBe(
      `https://explorer.solana.com/tx/${SIGNATURE}?cluster=devnet`,
    );
  });

  it("links the receipt when a foreign transaction landed it", () => {
    const row = mapOne(
      solanaRow({
        status: "paid",
        solana_claim_state: "finalized",
        solana_signature: SIGNATURE,
        solana_landed_by_foreign_tx: true,
      }),
    );
    expect(row.explorerUrl).toBe(
      `https://explorer.solana.com/address/${RECEIPT}?cluster=devnet`,
    );
  });

  it("omits ?cluster on mainnet", () => {
    const row = mapOne(
      solanaRow({
        status: "paid",
        solana_cluster: "mainnet",
        solana_claim_state: "finalized",
        solana_signature: SIGNATURE,
      }),
    );
    expect(row.explorerUrl).toBe(`https://explorer.solana.com/tx/${SIGNATURE}`);
  });

  it.each([
    ["pending", "sending"],
    ["rejected", "released"],
  ])("no Explorer link on a %s row", (status, claimState) => {
    const row = mapOne(
      solanaRow({
        status,
        solana_claim_state: claimState,
        solana_signature: SIGNATURE,
      }),
    );
    expect(row.explorerUrl).toBeUndefined();
  });

  it("falls back to the translatable 'Solana wallet' label without a recipient", () => {
    const row = mapOne(solanaRow({ solana_recipient: undefined }));
    expect(row.info).toBe("Solana wallet");
    expect(row.infoIsStatusFallback).toBe(true);
  });

  it("leaves bank rows untouched", () => {
    const row = mapOne({
      _id: "w1",
      amount_net: 500,
      currency: "THB",
      status: "paid",
      method: "bank",
      bank_name: "SCB",
      account_number: "1234567890",
      createdAt: "2026-03-28T00:00:00.000Z",
    });
    expect(row.info).toBe("SCB · ***7890");
    expect(row.explorerUrl).toBeUndefined();
  });
});
