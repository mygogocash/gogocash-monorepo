import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { WalletMetricId } from "@mobile/api/walletMapper";
import {
  isWithdrawableGoGoCashMetric,
  resolveWalletMetricTestID,
  WALLET_METRIC_TEST_IDS,
  walletMetricUsesHourglassIcon,
  walletMetricUsesWalletIcon,
} from "@mobile/account/walletMetricIdentity";
import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";

/**
 * The bug these tests exist to make loud (#1347 fallout):
 *
 * WalletMetricCard discriminated on the display LABEL. #1347 renamed
 * "Withdrawable — MyCashback" to "MyCashback" and "Total Accumulated" to
 * "Total earned cashback", so the branches stopped matching — silently, because
 * a renamed label still renders fine. `wallet-metric-mycashback` vanished from
 * the tree and left e2e/wallet-layout.spec.ts red.
 *
 * These assertions run against the REAL summary fixture, so the guard tracks
 * whatever the wallet actually renders rather than a copy of it.
 */

const liveMetrics = webWalletCashbackSummary.metrics;
const metricIds = liveMetrics.map((metric) => metric.metricId);

describe("wallet metric identity is keyed, not label-matched (#1347 regression)", () => {
  it("every summary row carries a metricId — the discriminant the card keys on", () => {
    // A row without one would fall through every branch: no icon, no testID,
    // and (per mapCheckWithdrawToWalletMetrics) an amount of 0.
    for (const metric of liveMetrics) {
      expect(metric.metricId, `"${metric.label}" needs a metricId`).toBeTruthy();
    }
    expect(new Set(metricIds).size).toBe(liveMetrics.length);
  });

  it("both withdrawable cards still resolve their e2e anchors", () => {
    // This is the assertion that would have failed at #1347.
    expect(metricIds).toContain("gogocashWithdrawable");
    expect(metricIds).toContain("myCashback");

    expect(resolveWalletMetricTestID("gogocashWithdrawable")).toBe(
      "wallet-metric-gogocash",
    );
    expect(resolveWalletMetricTestID("myCashback")).toBe(
      "wallet-metric-mycashback",
    );

    // Every declared anchor must belong to a row that actually renders,
    // otherwise the locator is dead on arrival.
    for (const id of Object.keys(WALLET_METRIC_TEST_IDS)) {
      expect(metricIds).toContain(id as WalletMetricId);
    }
  });

  it("rows without an anchor resolve to undefined rather than a stray testID", () => {
    expect(resolveWalletMetricTestID("pending")).toBeUndefined();
    expect(resolveWalletMetricTestID("rejected")).toBeUndefined();
    expect(resolveWalletMetricTestID("totalEarned")).toBeUndefined();
    expect(resolveWalletMetricTestID("totalWithdrawn")).toBeUndefined();
    expect(resolveWalletMetricTestID(undefined)).toBeUndefined();
  });

  it("gives the lifetime card the wallet glyph and nothing else", () => {
    expect(walletMetricUsesWalletIcon("totalEarned")).toBe(true);
    for (const id of metricIds.filter((value) => value !== "totalEarned")) {
      expect(walletMetricUsesWalletIcon(id)).toBe(false);
    }
    expect(walletMetricUsesWalletIcon(undefined)).toBe(false);
  });

  it("groups money that has not landed yet under the hourglass", () => {
    // Pre-#1347 intent: both withdrawable rows plus cashback still clearing.
    expect(walletMetricUsesHourglassIcon("gogocashWithdrawable")).toBe(true);
    expect(walletMetricUsesHourglassIcon("myCashback")).toBe(true);
    expect(walletMetricUsesHourglassIcon("pending")).toBe(true);

    // Settled outcomes keep the banknote.
    expect(walletMetricUsesHourglassIcon("rejected")).toBe(false);
    expect(walletMetricUsesHourglassIcon("totalWithdrawn")).toBe(false);
    expect(walletMetricUsesHourglassIcon("totalEarned")).toBe(false);
    expect(walletMetricUsesHourglassIcon(undefined)).toBe(false);
  });

  it("offers the Withdraw CTA on the GoGoCash card only", () => {
    expect(isWithdrawableGoGoCashMetric("gogocashWithdrawable")).toBe(true);
    // MyCashback is withdrawn via the linked-account toggle on /withdraw, so a
    // CTA here would be a dead end.
    expect(isWithdrawableGoGoCashMetric("myCashback")).toBe(false);
    expect(isWithdrawableGoGoCashMetric("totalWithdrawn")).toBe(false);
    expect(isWithdrawableGoGoCashMetric(undefined)).toBe(false);
  });

  it("the wallet screen derives no card identity from a display label", () => {
    // Labels are translated at render, so matching on them breaks in Thai too —
    // not just at a rename. Read code, not prose: a comment naming the old
    // label (walletMetricIdentity explains the bug at length) is not a branch.
    const screenCode = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerWalletScreen.tsx"),
      "utf8",
    ).replace(/\/\/.*$/gm, "");

    expect(screenCode).not.toMatch(/metric\.label\s*===/);
    expect(screenCode).toContain("resolveWalletMetricTestID(metric.metricId)");
    expect(screenCode).toContain("isWithdrawableGoGoCashMetric(metric.metricId)");
  });
});
