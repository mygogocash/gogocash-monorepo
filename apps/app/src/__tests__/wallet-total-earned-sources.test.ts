import { describe, expect, it } from "vitest";

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

const walletScreenSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerWalletScreen.tsx",
  ),
  "utf8",
);

/**
 * "Total earned" used to be purchase cashback and nothing else, so its hint
 * said so. It now also holds GoGoQuest prize money and referral bonus cash —
 * both paid as real approved conversions — and a customer reading the old hint
 * cannot account for the difference between it and what they spent.
 */

const totalEarned = webWalletCashbackSummary.metrics.find(
  (m) => m.metricId === "totalEarned",
);

describe("wallet Total earned > its hint names every source", () => {
  it("still exists as the primary metric", () => {
    expect(totalEarned).toBeDefined();
    expect(totalEarned?.primary).toBe(true);
  });

  it("no longer claims the total is only purchase cashback", () => {
    expect(totalEarned?.hint).not.toContain("from your GoGoCash purchases");
  });

  it("names all three things that add to it", () => {
    const hint = totalEarned?.hint ?? "";
    expect(hint).toMatch(/cashback/i);
    expect(hint).toMatch(/referral/i);
    expect(hint).toMatch(/GoGoQuest/i);
  });

  for (const locale of ["th", "vi"] as const) {
    it(`reads in ${locale}, not English`, () => {
      const hint = totalEarned?.hint ?? "";
      expect(translateCopy(hint, locale)).not.toBe(hint);
    });
  }
});

describe("wallet Total earned > the corrected hint reaches a phone", () => {
  it("renders the hint in the phone cell, not only the desktop card", () => {
    // The hint is where the three sources are named. It was drawn only by
    // WalletMetricCard, which is the desktop branch — so on a phone, the
    // surface almost every member uses, the correction never appeared.
    const phoneCell = walletScreenSource.slice(
      walletScreenSource.indexOf("function WalletPhoneMetricCell"),
      walletScreenSource.indexOf("function WalletMetricCard"),
    );
    expect(phoneCell).toContain("metric.hint");
  });

  it("shows it for the lifetime total and not for every tile", () => {
    // Four hints in a 2x2 grid is noise; the total is the one that stopped
    // meaning what its label says.
    const phoneCell = walletScreenSource.slice(
      walletScreenSource.indexOf("function WalletPhoneMetricCell"),
      walletScreenSource.indexOf("function WalletMetricCard"),
    );
    expect(phoneCell).toMatch(/metricId === "totalEarned"[\s\S]{0,400}metric\.hint/);
  });
});
