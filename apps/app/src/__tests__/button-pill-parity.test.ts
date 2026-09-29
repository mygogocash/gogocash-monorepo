import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

/**
 * Owner rule (2026-08-15): every ACTION BUTTON in the customer app is fully
 * round — `radii.chip` (999) or an exact half-of-height radius. Tabs, filter
 * cells, sidebar navigation, and pagination keep their designed corners on
 * purpose; they are deliberately absent from this list.
 */
const PILL_BUTTON_STYLES: ReadonlyArray<{ file: string; styleKey: string }> = [
  { file: "src/components/CustomerCookieConsentBanner.tsx", styleKey: "cookieAcceptButton" },
  { file: "src/components/MaskedUserIdRow.tsx", styleKey: "iconButton" },
  { file: "src/components/ProfileHeroCard.tsx", styleKey: "iconButton" },
  { file: "src/components/ProfileHeroCard.tsx", styleKey: "iconButtonWide" },
  { file: "src/components/ShopRedirectOverlay.tsx", styleKey: "failureButton" },
  { file: "src/gototrack/GoGoTrackDetectionBanner.tsx", styleKey: "button" },
  { file: "src/gototrack/GoGoTrackUsageAccessBanner.tsx", styleKey: "button" },
  { file: "src/legal/LegalReacceptanceGate.tsx", styleKey: "button" },
  { file: "src/legal/LegalReacceptanceGate.tsx", styleKey: "dismissButton" },
  { file: "src/screens/CustomerAccountSettingsScreen.tsx", styleKey: "subscriptionButton" },
  { file: "src/screens/CustomerAccountSettingsScreen.tsx", styleKey: "passwordButton" },
  { file: "src/screens/customerAuth/customerAuthControlStyles.ts", styleKey: "socialButton" },
  { file: "src/screens/CustomerCatalogScreens.tsx", styleKey: "headerButton" },
  { file: "src/screens/CustomerCatalogScreens.tsx", styleKey: "primaryButton" },
  { file: "src/screens/CustomerCreditScoreScreen.tsx", styleKey: "boostButton" },
  { file: "src/screens/CustomerCreditScoreScreen.tsx", styleKey: "stateButton" },
  { file: "src/screens/CustomerMissingOrdersScreen.tsx", styleKey: "attachmentButton" },
  { file: "src/screens/customerMoneyAction/moneyActionWithdrawStyles.ts", styleKey: "couponActionButton" },
  { file: "src/screens/customerQuest/questScreenStyles.ts", styleKey: "questRetryButton" },
  { file: "src/screens/customerQuest/questScreenStyles.ts", styleKey: "taskRetryButton" },
];

/** Fixed-size circular buttons: radius must stay exactly half the box. */
const CIRCLE_BUTTON_STYLES: ReadonlyArray<{
  file: string;
  styleKey: string;
  size: number;
}> = [
  { file: "src/screens/CustomerReferralScreen.tsx", styleKey: "socialButton", size: 48 },
  { file: "src/screens/search/createSearchScreenStyles.ts", styleKey: "submitButton", size: 48 },
  { file: "src/screens/home/customerHomeStyles.ts", styleKey: "mobileTabletSheetToggleButton", size: 24 },
];

function readStyleBlock(file: string, styleKey: string): string {
  const source = fs.readFileSync(path.join(mobileRoot, file), "utf8");
  // [^{}] keeps the match inside one flat style object so a lookalike
  // property in a neighbouring block can never satisfy the assertion.
  const block = source.match(new RegExp(`${styleKey}:\\s*\\{[^{}]*\\}`, "g"));
  expect(block, `${file} defines style "${styleKey}"`).toBeTruthy();
  return (block as RegExpMatchArray).join("\n");
}

describe("customer app button roundness parity", () => {
  it.each(PILL_BUTTON_STYLES)(
    "action buttons > given $file $styleKey > then it uses the fully-round pill token",
    ({ file, styleKey }) => {
      const block = readStyleBlock(file, styleKey);
      expect(block).toMatch(/borderRadius:\s*(radii\.chip|999)[,\s]/);
    },
  );

  it.each(CIRCLE_BUTTON_STYLES)(
    "circle buttons > given $file $styleKey > then radius stays half the fixed box",
    ({ file, styleKey, size }) => {
      const block = readStyleBlock(file, styleKey);
      expect(block).toMatch(
        new RegExp(`borderRadius:\\s*(${size / 2}|radii\\.chip|999)[,\\s]`),
      );
      expect(block).toMatch(new RegExp(`height:\\s*${size}[,\\s]`));
    },
  );
});
