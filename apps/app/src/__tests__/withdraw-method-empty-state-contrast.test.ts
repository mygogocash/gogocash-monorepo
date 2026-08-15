import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  darkColors,
  lightColors,
  type ThemeColors,
} from "@mobile/theme/colorPalettes";
import { typography } from "@mobile/theme/tokens";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const screenSource = fs.readFileSync(
  path.resolve(testDir, "../screens/CustomerWithdrawMethodScreen.tsx"),
  "utf8",
);

function channel(value: number): number {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [red, green, blue] = [1, 3, 5].map((index) =>
    Number.parseInt(hex.slice(index, index + 2), 16),
  );
  return (
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
  );
}

function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (left, right) => right - left,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

/* #1864 — the bespoke empty layout became the shared CustomerRouteState, so the
   copy's colors live in the shared component's styles now: line 1 is the title
   (colors.ink), line 2 the body (colors.muted), both drawn on colors.card. */
const routeStateSource = fs.readFileSync(
  path.resolve(testDir, "../components/CustomerRouteState.tsx"),
  "utf8",
);

/* The default badge moved onto the payout method card when it became a premium card
   (founder call 2026-08-14). Its contrast guard follows it rather than being dropped —
   that pairing is exactly where a white-on-green regression would land. */
const cardSource = fs.readFileSync(
  path.resolve(testDir, "../components/PayoutMethodCard.tsx"),
  "utf8",
);

/*
 * Resolve one declaration to the value it takes in THIS theme.
 *
 * Handles both `colors.token` and `pickThemed(colors, light, dark)` — the badge uses the
 * latter because its light and dark halves are different pairings, not one colour tinted
 * twice. Reading only the bare-token form would silently skip it.
 */
function resolveDeclaration(
  style: string,
  property: string,
  colors: ThemeColors,
): string {
  const themed = style.match(
    new RegExp(`\\b${property}:\\s*pickThemed\\(colors,\\s*([^,]+),\\s*([^)]+)\\)`),
  );
  const expression = themed
    ? (colors.isDark ? themed[2] : themed[1]).trim()
    : style.match(new RegExp(`\\b${property}:\\s*([^,\\n]+)`))?.[1]?.trim();

  expect(expression, `${property} is not declared`).toBeDefined();

  // A literal hex is already the value; a token is looked up on the palette.
  if (expression!.startsWith('"')) return expression!.replace(/"/g, "");

  const token = expression!.match(/^colors\.(\w+)$/)?.[1];
  expect(token, `${property} is neither a hex nor a themed token: ${expression}`).toBeDefined();
  const value = colors[token as keyof ThemeColors];
  expect(typeof value).toBe("string");
  return value as string;
}

function styleBody(styleName: string): string {
  const source = styleName.startsWith("default") ? cardSource : screenSource;
  const style = source.match(
    new RegExp(`${styleName}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`),
  )?.[1];
  expect(style, `${styleName} is not declared`).toBeDefined();
  return style!;
}

function styleColor(styleName: string, colors: ThemeColors): string {
  return resolveDeclaration(styleBody(styleName), "color", colors);
}

function styleBackground(styleName: string, colors: ThemeColors): string {
  return resolveDeclaration(styleBody(styleName), "backgroundColor", colors);
}

describe("the default badge in light mode", () => {
  /*
   * Founder call 2026-08-14: the badge label is white, as the preview drew it.
   *
   * White on the brand green is 2.97:1, so the GREEN moves rather than the label — the deep
   * accent carries white at 8.5:1. Dark mode keeps a near-black label on the mint badge:
   * white there is 1.8:1, which is no longer a contrast question but an invisible one.
   */
  it("prints the label in white", () => {
    expect(styleColor("defaultBadgeText", lightColors)).toBe(lightColors.white);
  });

  it("puts it on a green dark enough to carry white", () => {
    expect(
      contrastRatio(lightColors.white, styleBackground("defaultBadge", lightColors)),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps dark mode on a near-black label, which white cannot replace", () => {
    expect(styleColor("defaultBadgeText", darkColors)).not.toBe(darkColors.white);
  });
});

describe("withdraw-method empty-state copy contrast", () => {
  // #1864: the two bespoke ink lines became the shared CustomerRouteState's
  // title + body. These assertions replace the old `emptyLine` gate with the
  // new contract: the screen delegates, and the shared tokens carry the copy.
  it("delegates the empty state to the shared CustomerRouteState", () => {
    expect(screenSource).toContain("<CustomerRouteState");
    expect(screenSource).toContain("icon={<WithdrawMethodEmptyIllustration />}");
    // The bespoke styles are gone, so this copy can no longer drift from the
    // shared treatment.
    expect(screenSource).not.toContain("emptyLine:");
  });

  it("keeps the guidance at 15px body size (the shared body style)", () => {
    const body = routeStateSource.match(/\n  body: \{([\s\S]*?)\n  \},/)?.[1] ?? "";
    expect(body).toContain("fontSize: typography.body");
    expect(typography.body).toBe(15);
  });

  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)(
    "keeps the leading line at WCAG AA body-text contrast in %s mode",
    (_theme, colors) => {
      // CustomerRouteState draws the title in colors.ink on colors.card
      // (11.2:1 light / 14.0:1 dark).
      expect(routeStateSource).toMatch(/\n  title: \{\n    color: colors\.ink,/);
      expect(contrastRatio(colors.ink, colors.card)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it("holds the supporting line's muted body at its measured floor", () => {
    /*
     * The shared body is colors.muted on colors.card: 6.46:1 in dark, 4.00:1 in
     * light. The light value is the app-wide muted-body treatment (the wallet
     * and referral bespoke empties already shipped exactly it), but it sits
     * UNDER the 4.5:1 AA normal-text bar the old all-ink layout cleared —
     * recorded as an open risk in #1864's handoff, because raising colors.muted
     * is a design-system decision, not something this screen can make locally.
     * Until that call is made, hold the floor: dark keeps AA, light must never
     * sink below the 3:1 large-text minimum it comfortably clears today.
     */
    expect(routeStateSource).toMatch(/\n  body: \{\n    color: colors\.muted,/);
    expect(contrastRatio(darkColors.muted, darkColors.card)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(lightColors.muted, lightColors.card)).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["light", lightColors],
    ["dark", darkColors],
  ] as const)(
    "keeps primary action and default-badge content readable in %s mode",
    (_theme, colors) => {
      /*
       * Founder call 2026-08-14: every green button carries a WHITE label and icon, so the
       * primary pill is held to that choice rather than to 4.5:1 — white on colors.primary is
       * 2.08:1, and they made the call twice against that figure (here and on the bottom nav,
       * design D1). Asserted on the TOKEN so the decision has one home; `on-primary-label`
       * covers the token's value and records the ratio.
       *
       * The default badge below keeps its 4.5:1 bar — it was never part of that call.
       */
      expect(styleBody("addButtonText")).toContain("color: colors.onPrimary");
      expect(screenSource).toMatch(/<AddIcon\s+color=\{colors\.onPrimary\}/);
      // Read the badge's OWN background rather than assuming `colors.primary`: the pairing
      // is what has to clear AA, so pinning one half of it would let the other move freely.
      expect(
        contrastRatio(
          styleColor("defaultBadgeText", colors),
          styleBackground("defaultBadge", colors),
        ),
      ).toBeGreaterThanOrEqual(4.5);
      // The icon moved to the same token as the label above, so the two cannot drift apart —
      // which is the defect the founder reported: one green button dark, the next one white.
      expect(styleColor("addButtonText", colors)).toBe(colors.onPrimary);
    },
  );
});
