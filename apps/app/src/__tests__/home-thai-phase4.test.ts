import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
  LATIN_UI_FONT_FAMILY,
  THAI_UI_FONT_FAMILY,
  getUiFontFamily,
  resolveUiFontFamily,
  syncUiFontFamily,
} from "@mobile/theme/uiFontFamily";
import { typography } from "@mobile/theme/tokens";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(root, rel), "utf8");
}

afterEach(() => {
  syncUiFontFamily("en");
});

describe("home + Thai typography Phase 4 (#1148)", () => {
  it("CustomerHomeScreen > brand catalog error/offline > gates rails with CustomerAccountResourceState", () => {
    const home = read("src/screens/CustomerHomeScreen.tsx");
    expect(home).toContain("CustomerAccountResourceState");
    expect(home).toMatch(/brandCatalogResource\.status/);
    expect(home).toMatch(/resourceLabel=["']catalog["']/);
  });

  it("resolveUiFontFamily > given th > then Anuphan-first; given en > then DM Sans-first", () => {
    expect(resolveUiFontFamily("th")).toBe(THAI_UI_FONT_FAMILY);
    expect(resolveUiFontFamily("en")).toBe(LATIN_UI_FONT_FAMILY);
  });

  it("typography.family > given synced th locale > then resolves to thaiFamily stack", () => {
    syncUiFontFamily("th");
    expect(getUiFontFamily()).toBe(THAI_UI_FONT_FAMILY);
    expect(typography.family).toBe(THAI_UI_FONT_FAMILY);
    syncUiFontFamily("en");
    expect(typography.family).toBe(LATIN_UI_FONT_FAMILY);
  });

  it("LocaleProvider > syncs UI font family when locale resolves", () => {
    const localeProvider = read("src/i18n/LocaleProvider.tsx");
    expect(localeProvider).toContain("primeUiFontFamily");
    expect(localeProvider).toContain("flushUiFontFamily");
  });

  it("useThemedStyles > rematerializes when UI font family version changes", () => {
    const themed = read("src/theme/useThemedStyles.ts");
    expect(themed).toContain("useUiFontFamilyVersion");
  });
});
