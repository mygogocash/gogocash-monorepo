import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { darkColors, lightColors } from "@mobile/theme/colorPalettes";
import { typography } from "@mobile/theme/tokens";

const APP_ROOT = join(import.meta.dirname, "..", "..");

function readAppFile(relativePath: string): string {
  return readFileSync(join(APP_ROOT, relativePath), "utf8");
}

/**
 * Fixed-string grep over the app's own sources, skipping this test folder.
 * grep exits 1 when nothing matches, so that case is normalised to "".
 */
function grepApp(needle: string): string {
  try {
    return execFileSync(
      "grep",
      [
        "-rn",
        "--include=*.ts",
        "--include=*.tsx",
        "--exclude-dir=__tests__",
        "-F",
        needle,
        "src",
        "app",
      ],
      { cwd: APP_ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  } catch (error: unknown) {
    const status = (error as { status?: number }).status;
    if (status === 1) return "";
    throw error;
  }
}

/** Pull `fontSize:` out of a named `StyleSheet.create` entry. */
function fontSizeOf(relativePath: string, styleKey: string): string {
  const source = readAppFile(relativePath);
  const block = source.match(
    new RegExp(`\\n\\s*${styleKey}:\\s*\\{([\\s\\S]*?)\\n\\s*\\},`, "m"),
  );
  if (!block) throw new Error(`style "${styleKey}" not found in ${relativePath}`);
  const fontSize = block[1].match(/fontSize:\s*([^,\n]+)/);
  if (!fontSize) throw new Error(`no fontSize on "${styleKey}" in ${relativePath}`);
  return fontSize[1].trim();
}

/** `fontSize` resolved to pixels, whether it is a literal or a scale token. */
function fontSizePxOf(relativePath: string, styleKey: string): number {
  const raw = fontSizeOf(relativePath, styleKey);
  const token = /^typography\.(\w+)\.size$/.exec(raw);
  if (token) {
    // `typography` mixes plain numbers with scale steps, so the lookup is
    // widened and then checked rather than asserted.
    const step = (typography as unknown as Record<string, unknown>)[token[1]];
    const size =
      typeof step === "object" && step !== null
        ? (step as { size?: unknown }).size
        : undefined;
    if (typeof size !== "number") {
      throw new Error(`unknown typography step "${token[1]}"`);
    }
    return size;
  }
  const literal = Number(raw);
  if (Number.isNaN(literal)) throw new Error(`unresolvable fontSize "${raw}"`);
  return literal;
}

/**
 * Owner decision 2026-08-06: placeholder hint text is 40% faded (white on dark,
 * black on light) and ordinary text boxes sit at 14px. The money amount field
 * and the OTP field are deliberately excluded — see the guard test below.
 */
const RESIZED_TO_LABEL: ReadonlyArray<readonly [string, string]> = [
  ["src/screens/CustomerMyCashbackSignInScreen.tsx", "input"],
  ["src/screens/customerAuth/customerAuthStyles.ts", "phoneInput"],
  ["src/screens/customerAuth/customerAuthStyles.ts", "emailField"],
  ["src/components/ProfileInfoPanel.tsx", "textInput"],
  ["src/screens/home/customerHomeStyles.ts", "desktopGoLinkInput"],
  ["src/screens/customerMoneyAction/moneyActionWithdrawStyles.ts", "couponInput"],
  ["src/screens/CustomerMissingOrdersScreen.tsx", "fieldInput"],
  ["src/screens/CustomerMissingOrdersScreen.tsx", "dropdownSearchInput"],
  ["src/screens/CustomerAccountSettingsScreen.tsx", "passwordField"],
  ["src/screens/CustomerAccountSettingsScreen.tsx", "pdpaConfirmInput"],
  ["src/screens/CustomerAccountSetupScreen.tsx", "input"],
  ["src/screens/CustomerGoLinkScreen.tsx", "input"],
  ["src/screens/CustomerProfilePhoneScreen.tsx", "input"],
];

describe("input placeholder token", () => {
  it("palette > given light theme > then placeholder is 40% faded black", () => {
    expect(lightColors.placeholder).toBe("rgba(0, 0, 0, 0.4)");
  });

  it("palette > given dark theme > then placeholder is 40% faded white", () => {
    expect(darkColors.placeholder).toBe("rgba(255, 255, 255, 0.4)");
  });

  it("palette > given either theme > then placeholder is distinct from muted", () => {
    expect(lightColors.placeholder).not.toBe(lightColors.muted);
    expect(darkColors.placeholder).not.toBe(darkColors.muted);
  });

  it("text boxes > given any screen > then no placeholder still reads the shared muted token", () => {
    // grep exits 1 on "no matches", which is the passing case here.
    const hits = grepApp("placeholderTextColor={colors.muted}");
    expect(hits).toBe("");
  });

  it("text boxes > given any screen > then no placeholder hardcodes a hex", () => {
    const hits = grepApp('placeholderTextColor="');
    expect(hits).toBe("");
  });

  it("text boxes > given an ordinary field > then the hint sits at the 14px label size", () => {
    for (const [file, styleKey] of RESIZED_TO_LABEL) {
      expect(fontSizeOf(file, styleKey), `${file} → ${styleKey}`).toBe(
        "typography.label",
      );
    }
  });

  it("search fields > given LINE Mini App auto-zoom > then sit at 16px or above so iOS does not zoom on focus", () => {
    for (const [file, styleKey] of [
      ["src/screens/search/createSearchScreenStyles.ts", "searchInput"],
      ["src/screens/home/customerHomeStyles.ts", "searchInput"],
      ["src/components/DesktopHeaderSearch.tsx", "input"],
      ["src/components/RegionPickerList.tsx", "searchInput"],
    ] as const) {
      expect(Number(fontSizeOf(file, styleKey)), `${file} → ${styleKey}`).toBeGreaterThanOrEqual(16);
    }
  });

  it("text boxes > given the money amount or OTP field > then the large size is preserved", () => {
    // Asserts the SIZE, not the spelling. `amountInput` reached 44px as a bare
    // literal and now reaches it through `typography.display` — the same size,
    // but carrying the Thai line box a hand-picked number had no way to bring
    // with it. Pinning the source text would have made that fix look like a
    // regression.
    expect(fontSizePxOf("src/screens/customerMoneyAction/moneyActionWithdrawStyles.ts", "amountInput")).toBe(44);
    expect(fontSizeOf("src/screens/CustomerProfilePhoneScreen.tsx", "otpInput")).toBe("28");
  });
});
