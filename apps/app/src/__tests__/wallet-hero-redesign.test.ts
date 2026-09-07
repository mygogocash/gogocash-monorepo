import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { webProfileWalletHeroSurface } from "@mobile/design/webDesignParity";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

const shell = read("components/AccountPageShell.tsx");
const maskedRow = read("components/MaskedUserIdRow.tsx");
const overlayEn = JSON.parse(read("messages/mobile-overlay.en.json"));
const overlayTh = JSON.parse(read("messages/mobile-overlay.th.json"));

/**
 * Owner-approved wallet hero redesign (2026-08-12, from ENG.svg reference).
 *
 * Grey card (#E4E4E4) with white ring; deep-green header (#00AA80) with the
 * username top-right and the masked id in mint (#83F2D6) with a copy control
 * only (no reveal); a frosted panel whose top edge carries the reference's
 * exact curved notch; centered "Total Cashback Available", amount, Last
 * Updated line; and a centered 40pt Withdraw pill (house control height)
 * with the circular-arrows glyph.
 */
describe("wallet hero redesign (owner approved 2026-08-12)", () => {
  it("surface tokens match the ENG.svg reference", () => {
    expect(webProfileWalletHeroSurface.outerColor).toBe("#E4E4E4");
    expect(webProfileWalletHeroSurface.headerColor).toBe("#00AA80");
  });

  it("hero renders the reference's exact notch dip via react-native-svg", () => {
    expect(shell).toContain("WALLET_HERO_NOTCH_PATH");
    // the dip segment from ENG.svg — flat green intrusion from y84.3 to y97.07,
    // drawn over a single-gradient panel so no seam can exist
    expect(shell).toContain("97.0654");
    expect(shell).toContain("M113.301 84.2969");
    expect(shell).toMatch(/from "react-native-svg"/);
  });

  it("panel copy is Total Cashback Available with a Thai catalog entry", () => {
    expect(shell).toContain('tc("Total Cashback Available")');
    expect(shell).not.toContain('tc("Accumulated cashback from GoGoCash")');
    expect(overlayEn.walletTotalCashbackAvailable).toBe("Total Cashback Available");
    expect(overlayTh.walletTotalCashbackAvailable).toBe("ยอดเงินคืนที่ถอนได้");
  });

  it("user id keeps copy but drops the reveal eye, in reference mint", () => {
    expect(shell).toContain("showReveal={false}");
    expect(shell).toContain('"#83F2D6"');
    expect(maskedRow).toContain("showReveal");
  });

  it("withdraw is a centered 40pt pill with the banknote glyph", () => {
    const button = shell.match(/walletWithdrawButton:\s*\{([\s\S]*?)\n\s*\},/);
    expect(button?.[1] ?? "").toContain("minHeight: 40");
    expect(button?.[1] ?? "").toContain('alignSelf: "center"');
    expect(button?.[1] ?? "").not.toContain('width: "100%"');
    expect(shell).toContain("<BanknoteIcon");
    expect(shell).not.toContain("ArrowsClockwiseIcon");
  });
});
