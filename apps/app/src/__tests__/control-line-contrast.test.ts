import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * #2524 — Option 3: lift the outline only where it is the thing that identifies
 * a control (WCAG 1.4.11). Card frames, list dividers, and text-labelled
 * chips stay on `border` / `borderStrong`. GoGoSpend's four wash-panel
 * controls stay on `panelLine`.
 *
 * `controlLine` is its own token so the founder can retune field edges without
 * moving the Spend panel, and vice versa.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function relativeLuminance(hex: string): number {
  const normalized = hex.replace("#", "");
  const channels = [0, 2, 4]
    .map((index) => parseInt(normalized.slice(index, index + 2), 16) / 255)
    .map((value) =>
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(first: string, second: string): number {
  const [lighter, darker] = [
    relativeLuminance(first),
    relativeLuminance(second),
  ].sort((left, right) => right - left);
  return (lighter + 0.05) / (darker + 0.05);
}

function styleBody(source: string, name: string): string {
  const match = source.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`style "${name}" not found`);
  return match[2].replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
}

/** A boundary that has to be seen — WCAG 1.4.11 non-text contrast. */
const VISIBLE_EDGE = 3;

/**
 * Styles whose resting outline is the visual identifier of a control: empty
 * text fields, search shells, dropdowns that look like fields, checkbox and
 * radio rings. Text-labelled buttons, cards, and dividers are not on this list.
 */
const CONTROL_OUTLINES: ReadonlyArray<{
  file: string;
  styles: readonly string[];
}> = [
  {
    file: "src/components/ProfileInfoPanel.tsx",
    styles: ["inputBox", "dropdownBox", "dropdownMenu"],
  },
  {
    file: "src/screens/customerAuth/customerAuthStyles.ts",
    styles: [
      "countrySelectMobile",
      "dialCodeBox",
      "dialCodeBoxMobile",
      "emailField",
      "emailFieldMobile",
      "phoneInput",
      "phoneInputMobile",
    ],
  },
  {
    file: "src/screens/customerAuth/customerAuthControlStyles.ts",
    styles: ["otpBox", "checkbox"],
  },
  {
    file: "src/screens/CustomerAccountSetupScreen.tsx",
    styles: ["input", "otpBox", "radioDot"],
  },
  {
    file: "src/screens/CustomerAccountSettingsScreen.tsx",
    styles: ["passwordField", "pdpaConfirmInput"],
  },
  {
    file: "src/screens/CustomerMyCashbackSignInScreen.tsx",
    styles: ["radioOuter", "phonePrefix", "input", "consentCheckbox"],
  },
  {
    file: "src/screens/CustomerProfilePhoneScreen.tsx",
    styles: ["countrySelect", "input"],
  },
  {
    file: "src/screens/CustomerProfileLinkEmailScreen.tsx",
    styles: ["input"],
  },
  {
    file: "src/screens/CustomerMissingOrdersScreen.tsx",
    styles: ["inputBox"],
  },
  {
    file: "src/components/PayoutDetailCorrectionPanel.tsx",
    styles: ["input"],
  },
  {
    file: "src/screens/CustomerWalletCouponsScreen.tsx",
    styles: ["inputRow"],
  },
  {
    file: "src/components/SpendNewCategorySheet.tsx",
    styles: ["input", "emojiInput"],
  },
  {
    file: "src/screens/CustomerSpendAllScreen.tsx",
    styles: ["input"],
  },
  /*
   * `src/screens/CustomerSpendImportScreen.tsx` > `selectBar` is deliberately
   * NOT listed here (removed 2026-09-12, alongside the fix that made this
   * true at the source too). That control is permanently in its chosen
   * state — the add tab always has an app selected, with no way back to
   * "nothing chosen" — so its border draws `colors.primary` directly and
   * unconditionally. It is not a `controlLine` control at all, and never
   * behaved like one at render time.
   *
   * This entry used to be here, and used to pass — but only because it read
   * the base `selectBar` style's source text, which still named
   * `colors.controlLine`, while a second style applied on every render
   * (`selectBarChosen`, `borderColor: colors.primary`) silently painted over
   * it. The guard was checking the wrong layer: green for a control whose
   * actual rendered border was already brand green.
   *
   * Not a verdict on the colour itself: `colors.primary` (#00CC99) against
   * the light theme's `card` (#FFFFFF) measures 2.08:1 here, under this
   * file's own VISIBLE_EDGE = 3 (8.03:1 on the dark `card`). That figure is
   * pre-existing and unchanged by this removal — the rendered border was
   * always `colors.primary` — and changing brand colour is an owner call,
   * not something this test decides.
   *
   * `CustomerMoneyActionScreen.tsx`'s own `selectBar`, listed below, is a
   * different control on a different screen and is unaffected: it still
   * genuinely rests on `controlLine` while nothing is chosen.
   */
  {
    file: "src/screens/CustomerAgeVerificationScreen.tsx",
    styles: ["input"],
  },
  {
    file: "src/screens/customerMoneyAction/moneyActionStyles.ts",
    styles: ["inputBox", "radioOuter"],
  },
  {
    file: "src/screens/customerMoneyAction/moneyActionWithdrawStyles.ts",
    styles: ["selectBar", "couponInputShell"],
  },
  {
    file: "src/components/ListFilterBar.tsx",
    styles: ["searchPill"],
  },
  {
    file: "src/screens/search/createSearchScreenStyles.ts",
    styles: ["searchFieldShell"],
  },
  {
    file: "src/components/DesktopHeaderSearch.tsx",
    styles: ["shell"],
  },
  {
    file: "src/components/RegionPickerList.tsx",
    styles: ["searchInput"],
  },
  {
    file: "src/screens/home/customerHomeStyles.ts",
    styles: ["searchPill"],
  },
  {
    file: "src/screens/discovery/customerDiscoveryStyles.ts",
    styles: [
      "searchPill",
      "shopDirectorySearchBox",
      "productDiscoverySearchBox",
      "categorySearchBox",
    ],
  },
  {
    file: "src/screens/CustomerCategoryDetailScreen.tsx",
    styles: ["searchBox"],
  },
];

const PANEL_LINE_CONTROLS: ReadonlyArray<{
  file: string;
  styles: readonly string[];
}> = [
  {
    // The spend stylesheet moved out of the screen when it was split.
    file: "src/spend/spendStyles.ts",
    styles: ["input", "cameraButton", "segment"],
  },
  { file: "src/components/SpendDatePicker.tsx", styles: ["field"] },
];

const DECORATIVE_FRAMES: ReadonlyArray<{ file: string; style: string }> = [
  { file: "src/components/ProfileInfoPanel.tsx", style: "personalInfoPanel" },
  { file: "src/screens/search/createSearchScreenStyles.ts", style: "header" },
];

describe("controlLine — the outline that identifies a field", () => {
  it.each(["dark", "light"] as const)(
    "%s > then the line clears 3:1 on card, field, and fieldMuted",
    (theme) => {
      const colors = theme === "dark" ? darkColors : lightColors;
      for (const ground of [colors.card, colors.field, colors.fieldMuted] as const) {
        expect(
          contrast(colors.controlLine, ground),
          `${theme} on ${ground}`,
        ).toBeGreaterThanOrEqual(VISIBLE_EDGE);
      }
    },
  );

  it("given the decorative greys > then they still fail 3:1 on the card", () => {
    // Why this token exists rather than a nudge to border / borderStrong.
    for (const colors of [darkColors, lightColors]) {
      for (const grey of [colors.border, colors.borderStrong]) {
        expect(contrast(grey, colors.card), grey).toBeLessThan(VISIBLE_EDGE);
      }
    }
  });

  it("given a line that has to be seen > then it stays a line, not a heavy frame", () => {
    // Same ceiling the Spend panel used: past ~4.5 the outline starts competing
    // with the primary action. Leave headroom under 5.
    for (const colors of [darkColors, lightColors]) {
      expect(contrast(colors.controlLine, colors.card)).toBeLessThan(5);
    }
  });

  it("is independently tunable from panelLine", () => {
    expect(lightColors).toHaveProperty("controlLine");
    expect(darkColors).toHaveProperty("controlLine");
    expect(lightColors.controlLine).not.toBe(lightColors.panelLine);
  });
});

describe("Controls whose outline is the identifier", () => {
  it.each(CONTROL_OUTLINES)(
    "$file > then the listed styles rest on controlLine",
    ({ file, styles }) => {
      const source = read(file);
      for (const style of styles) {
        expect(
          styleBody(source, style),
          `${file} > ${style}`,
        ).toContain("colors.controlLine");
      }
    },
  );
});

describe("What Option 3 does not lift", () => {
  it.each(PANEL_LINE_CONTROLS)(
    "$file > then Spend's wash-panel controls keep panelLine",
    ({ file, styles }) => {
      const source = read(file);
      for (const style of styles) {
        const body = styleBody(source, style);
        expect(body, `${file} > ${style}`).toContain("colors.panelLine");
        expect(body, `${file} > ${style}`).not.toContain("colors.controlLine");
      }
    },
  );

  it.each(DECORATIVE_FRAMES)(
    "$file $style > then the card/header hairline stays decorative",
    ({ file, style }) => {
      const body = styleBody(read(file), style);
      expect(body).toContain("colors.border");
      expect(body).not.toContain("colors.controlLine");
    },
  );
});
