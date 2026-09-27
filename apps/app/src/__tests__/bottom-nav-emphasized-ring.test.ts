import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const nav = readFileSync(
  resolve(root, "src/components/CustomerMobileBottomNav.tsx"),
  "utf8",
);

function styleBlock(key: string): string {
  return (
    nav.match(new RegExp(`${key}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`))?.[1] ?? ""
  );
}

/**
 * This file used to pin the RAISED WALLET DISC and its rim: a 46pt circle overhanging
 * the pill by 26pt, with a themed ring that punched it through the frosted panel.
 *
 * That disc is gone (owner-approved 2026-08-06, design D1 wide). Its title sat below
 * the other four titles because the disc was taller than a bare icon, which was the
 * owner's complaint. Wallet is now a fully rounded mint FRAME inside the bar holding
 * the icon and the title together, so the title lines up with its neighbours and
 * nothing overhangs.
 *
 * The rim assertions are therefore not weakened, they are obsolete — there is no ring
 * left to theme. What replaces them is the contract the frame has to keep.
 */
describe("bottom nav wallet frame", () => {
  const frame = styleBlock("bottomNavItemEmphasized");

  it("frame > given the style block > then it exists as a pill slot, not a permanent mint fill", () => {
    expect(frame).not.toBe("");
    // Idle Wallet used to stay mint-filled, so Profile (same hero card) read as
    // a broken Wallet. Fill lives on the active overlay only.
    expect(frame).not.toMatch(/backgroundColor: colors\.primary/);
  });

  it("frame > given the owner asked for fully rounded > then the radius is a pill", () => {
    expect(frame).toMatch(/borderRadius: radii\.chip/);
  });

  /**
   * The full radius only READS as fully rounded on a shape wider than it is tall. On a
   * near-square box it collapses back into a circle, which is what the disc already
   * was and what the owner moved away from.
   */
  it("frame > given the full radius > then it is wider than a normal tab", () => {
    expect(frame).toMatch(/flex: WALLET_TAB_FLEX/);
  });

  it("frame > given the old disc > then nothing raises or resizes it any more", () => {
    // The overhang is what pushed the title out of line with the other four.
    expect(frame).not.toMatch(/marginTop/);
    expect(nav).not.toMatch(/bottomNavIconEmphasized\b/);
    expect(nav).not.toMatch(/walletDiscSize/);
    // The 0.4-alpha mint glow spread across the glass; it went with the disc.
    expect(nav).not.toMatch(/0 6px 16px rgba\(0, 204, 153, 0\.4\)/);
  });

  /**
   * The disc had NO active state at all — `bottomNavIconEmphasizedActive` was an
   * empty block, so being on the Wallet page looked identical to being anywhere
   * else. A filled mint frame needs it more than the flat tabs, not less.
   */
  it("active > given the user is on the Wallet page > then the frame says so", () => {
    const active = styleBlock("bottomNavItemEmphasizedActive");

    expect(active).not.toBe("");
    expect(active).toMatch(/backgroundColor: colors\.primary/);
    expect(active).toMatch(/inset 0 0 0 2px rgba\(255, 255, 255/);
    // The rim stays mounted so its opacity can transition on the compositor.
    // Per-route testID: the rim is on every tab now, so a shared id would make
    // getByTestId ambiguous.
    expect(nav).toMatch(/testID=\{`bottom-nav-active-rim-\$\{routeId\}`\}/);
    expect(nav).toMatch(
      /styles\.bottomNavItemEmphasizedActive, \{ opacity: selection \}/,
    );
  });

  /**
   * Owner call, 2026-09-13, made against the running app: every tab marks
   * selection with the same filled mint state Wallet has, not with colour alone.
   * This reverses the 2026-08 note above bottomNavItem ("the approved design
   * marks the active tab with colour alone — no filled pill") — recorded here so
   * it reads as a decision, not drift. The fill is still driven by `selection`,
   * so it fades in and out exactly as Wallet's always did.
   */
  it("active > given ANY tab is selected > then it gets the same mint fill Wallet has", () => {
    // The rim must not be gated behind `emphasized` any more.
    expect(nav).not.toMatch(
      /\{emphasized \? \(\s*<Animated\.View\s*style=\{\[styles\.bottomNavItemEmphasizedActive/,
    );
    // Dot and active title sit ON mint for every tab, so they take the on-primary
    // treatment unconditionally rather than only when emphasized.
    expect(nav).not.toMatch(
      /emphasized \? styles\.bottomNavActiveDotEmphasized : null/,
    );
    expect(nav).not.toMatch(
      /emphasized \? styles\.bottomNavLabelEmphasized : null/,
    );
  });

  it("active > given the shrunk state > then the dot is visible against mint", () => {
    // colors.primaryDark on colors.primary would be invisible.
    expect(styleBlock("bottomNavActiveDotEmphasized")).toMatch(
      /backgroundColor: colors\.white/,
    );
  });

  /**
   * Recorded because the owner made this call against a measurement, not by accident:
   * white on colors.primary is 2.08:1, under the 4.5:1 that 9px text wants. They were
   * shown a near-black title (9.15:1) and a deeper green frame (5.12:1) and chose
   * white for both icon and title.
   *
   * 2026-08-14: they made the same call for EVERY green button, so the value moved behind
   * `colors.onPrimary`. Still white — `on-primary-label` holds the token itself to that —
   * but now one edit retunes the nav and the buttons together instead of this frame drifting
   * away from them again.
   */
  it("label > given the owner's explicit choice > then icon and title share the on-primary token when selected", () => {
    expect(styleBlock("bottomNavLabelEmphasized")).toMatch(
      /color: colors\.onPrimary\b/,
    );
    // Legacy selected icons still sit on mint. V2's flat bar uses brand green.
    expect(nav).toMatch(
      /const color =\s*active\s*\?\s*flat\s*\?\s*colors\.primaryDark\s*:\s*colors\.onPrimary\s*:\s*colors\.muted/,
    );
  });

  it("idle > given Wallet is not selected > then the title is muted, not on-primary", () => {
    const inactive = nav.match(
      /testID=\{`bottom-nav-label-\$\{routeId\}-inactive`\}[\s\S]*?testID=\{`bottom-nav-label-\$\{routeId\}-active`\}/,
    )?.[0];
    expect(inactive).toBeTruthy();
    expect(inactive).not.toMatch(/bottomNavLabelEmphasized/);
  });

  it("icon > given the frame sits in the row > then it matches its neighbours", () => {
    // The disc justified a smaller 20pt glyph; inline, it should be the row's 21.
    expect(nav).toMatch(/const size = flat \? 24 : 21/);
    expect(nav).toMatch(/<Icon[\s\S]*?size=\{size\}/);
    expect(nav).not.toMatch(/size=\{emphasized \? 20 : 21\}/);
  });

  it("palette > given the brand greens > then the frame's fill is unchanged", () => {
    expect(lightColors.primary).toBe("#00CC99");
    expect(darkColors.primary).toBe("#00CC99");
  });
});
