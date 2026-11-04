import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CustomerWithdrawMethodScreen } from "@mobile/screens/CustomerWithdrawMethodScreen";
import { maskAccountNumber } from "@mobile/withdraw/payoutMethodModel";

/*
 * Founder call 2026-08-14, picked from five marks shown in preview: the saved payout method
 * becomes a premium card — Platinum in light mode, Obsidian in dark, mark C (the bank seal),
 * and a shadow on BOTH.
 *
 * It replaces a pale panel that named the holder in the largest type and left the account
 * number as a footnote. On a card whose whole job is "which account does the money land in",
 * the number is the thing being chosen, so it becomes the headline.
 */
/* Read lazily: at module scope a missing file throws during collection, which fails the
   whole suite for the wrong reason and hides what the assertions actually say. */
const readCardSource = () =>
  readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../components/PayoutMethodCard.tsx"),
    "utf8",
  );

describe("the payout method card", () => {
  it("leads with the account number, in bullets rather than asterisks", () => {
    render(createElement(CustomerWithdrawMethodScreen));

    // An asterisk sits at the TOP of the line box, so `****7890` reads as typing with a
    // raised prefix; a bullet is vertically centred, which is why real cards use one.
    expect(screen.getByText("•••• 7890")).toBeTruthy();
    expect(screen.queryByText("****7890")).toBeNull();
  });

  it("does NOT change the shared masking function", () => {
    // `maskAccountNumber` also feeds the withdraw bank picker on CustomerMoneyActionScreen,
    // and #1134 requires the raw value stay digits-only for validation. The bullets are a
    // presentation concern on THIS card, so the shared helper is left exactly as it was.
    expect(maskAccountNumber("1234567890")).toBe("****7890");
  });

  it("names the holder and the bank, with the holder in caps", () => {
    render(createElement(CustomerWithdrawMethodScreen));

    // getAll: the fixture saves two methods under the same holder, so one card is not the
    // only place this name appears.
    expect(screen.getAllByText("DEMO SHOPPER").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Kasikorn Bank").length).toBeGreaterThan(0);
  });

  it("keeps the default badge's existing copy, brackets and all", () => {
    render(createElement(CustomerWithdrawMethodScreen));

    /*
     * The preview drew this as "Default". The brackets stay for now, deliberately:
     * "[Default]" is a SHARED string — it has its own Thai ("[ค่าเริ่มต้น]", key
     * withdrawMethodDefaultBadge) and account-hub-parity requires the design fixture to
     * carry it because the web app shows the same thing. Dropping the brackets here would
     * silently split mobile from web, which is a copy decision the founder should make
     * rather than something a card restyle changes on its way past.
     */
    expect(screen.getAllByText("[Default]").length).toBeGreaterThan(0);
  });

  it("reads as a sentence to a screen reader, not as four bullets", () => {
    render(createElement(CustomerWithdrawMethodScreen));

    // Assistive tech would announce the bullet run literally. The card carries its own label
    // built from the spoken parts, with the digits in place of the mask.
    const card = screen.getByLabelText(/Demo Shopper.*Kasikorn Bank.*7890/);

    expect(card).toBeTruthy();
  });
});

describe("the card's two grounds", () => {
  it("picks Obsidian in dark and Platinum in light", () => {
    const cardSource = readCardSource();

    expect(cardSource).toContain("colors.isDark");
    expect(cardSource).toMatch(/obsidian/i);
    expect(cardSource).toMatch(/platinum/i);
  });

  it("carries mark C — the bank seal, a glyph inside a ring", () => {
    const cardSource = readCardSource();

    expect(cardSource).toContain("BankIcon");
    expect(cardSource).toMatch(/seal/i);
  });

  it("lifts BOTH grounds, not only the dark one", () => {
    // Founder call: shadow on both. The preview only lifted Obsidian, which left the light
    // card sitting flat on a light page — the one place a lift does the most work.
    const cardSource = readCardSource();
    const shadows = cardSource.match(/boxShadow:/g) ?? [];

    expect(shadows.length).toBeGreaterThanOrEqual(2);
    expect(cardSource).toContain("shadowOnDark");
    expect(cardSource).toContain("shadowOnLight");
  });

  it("keeps gradient ids as module constants", () => {
    const cardSource = readCardSource();

    // `url(#id)` resolves against a DOCUMENT-wide table on web, and this card renders once
    // per saved method — inline ids would let one card paint another's fill.
    expect(cardSource).toMatch(/^const [A-Z_]*GRADIENT[A-Z_]* =/m);
  });
});

describe("the card is still the control it replaced", () => {
  const screenSource = readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../screens/CustomerWithdrawMethodScreen.tsx",
    ),
    "utf8",
  );

  it("still navigates to the edit form", () => {
    expect(screenSource).toContain("/method/create?id=");
  });

  it("opening a saved method is silent: it only navigates (haptic language, 2026-10-24)", () => {
    // It used to buzz; the policy table says navigation is silent.
    expect(screenSource).toContain('playHaptic("navigate")');
    expect(screenSource).not.toContain("haptics.impact()");
  });

  it("still lays out two-up on desktop", () => {
    expect(screenSource).toContain("methodCardDesktop");
  });
});
