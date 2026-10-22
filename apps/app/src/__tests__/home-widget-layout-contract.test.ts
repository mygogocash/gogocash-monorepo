import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import mobileExpoConfig from "../../app.config";

/**
 * Source-scan contract for the GoGoCash Wallet widget layouts.
 *
 * The layouts run in the widget process (SwiftUI on iOS, Glance on Android)
 * and import `@expo/ui`, so vitest can never execute them. Same idiom as
 * `clickout-live-activity-widget-contract.test.ts`: read them as text and pin
 * the constraints whose breakage only shows up on a device.
 */
const mobileRoot = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(mobileRoot, rel), "utf8");
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const LAYOUTS = {
  ios: "src/widgets/walletWidget.ios.tsx",
  android: "src/widgets/walletWidget.android.tsx",
} as const;

function walletWidgetConfig() {
  const config = mobileExpoConfig({ config: {} } as Parameters<
    typeof mobileExpoConfig
  >[0]);
  const entry = (config.plugins ?? []).find(
    (plugin: unknown): plugin is [string, Record<string, unknown>] =>
      Array.isArray(plugin) && plugin[0] === "expo-widgets",
  );
  const options = entry![1] as {
    enableAndroid?: boolean;
    widgets: Array<{
      name: string;
      displayName: string;
      ios?: { supportedFamilies: string[]; initialLayout?: string };
      android?: {
        targetCellWidth?: number;
        targetCellHeight?: number;
        initialLayout?: string;
      };
    }>;
  };
  return {
    options,
    widget: options.widgets.find((w) => w.name === "GoGoCashWallet"),
  };
}

describe.each(Object.entries(LAYOUTS))(
  "wallet widget layout (%s) > separate-process constraints",
  (_platform, path) => {
    const code = stripComments(read(path));

    it("given the layout > then it opens with the 'widget' directive", () => {
      expect(code).toMatch(/["']widget["'];/);
    });

    it("given the layout > then it registers the name app.config.js declares (on lanes with the flag on)", () => {
      expect(code).toMatch(/createWidget<WalletWidgetProps>\(\s*"GoGoCashWallet"/);
      vi.stubEnv("EXPO_PUBLIC_ENABLE_HOME_WIDGETS", "1");
      try {
        expect(walletWidgetConfig().widget).toBeDefined();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("given the layout > then it imports no i18n or money module", () => {
      // Translation and formatting happen in the app (widgetSnapshot.ts).
      expect(code).not.toMatch(/useCopy|translateCopy|@mobile\/i18n|walletMapper|cutMoney2/);
    });

    it("given the layout > then it imports nothing the build-time registry cannot resolve", () => {
      // expo-widgets' layout registry Metro config empties every non-relative
      // import except expo-widgets; only @expo/ui (used inside the serialized
      // function) and relative files may appear.
      const specifiers = [...code.matchAll(/from\s+["']([^"']+)["']/g)].map(
        (match) => match[1],
      );
      for (const specifier of specifiers) {
        expect(specifier).toMatch(/^(\.\/|@expo\/ui\/|expo-widgets$)/);
      }
    });

    it("given the layout > then no display copy is hard-coded", () => {
      const literals = code.match(/["'][A-Za-z][A-Za-z ]{3,}["']/g) ?? [];
      const allowed = new Set([
        '"widget"',
        '"GoGoCashWallet"',
        '"systemMedium"',
        '"signedOut"',
        '"semibold"',
        '"leading"',
        '"bottom"',
        '"center"',
        '"bold"',
        '"dark"',
        '"top"',
      ]);
      const unexpected = literals.filter((literal) => !allowed.has(literal));
      expect(unexpected, `unexpected display literals: ${unexpected.join(", ")}`).toEqual([]);
    });

    it("given the layout > then it renders no timer or self-updating date", () => {
      expect(code).not.toMatch(/timerInterval|dateStyle/);
    });
  },
);

describe("wallet widget layout (ios)", () => {
  const code = stripComments(read(LAYOUTS.ios));

  it("given the iOS layout > then a tap opens the URL the app chose", () => {
    expect(code).toMatch(/widgetURL\(props\.openUrl\)/);
  });

  it("given the iOS layout > then it paints its own container background (required on iOS 17+)", () => {
    expect(code).toMatch(/containerBackground\(c\.background,\s*"widget"\)/);
  });

  it("given the iOS layout > then a balance shrinks to fit instead of truncating", () => {
    expect(code).toMatch(/minimumScaleFactor/);
  });
});

describe("wallet widget layout (android)", () => {
  const code = stripComments(read(LAYOUTS.android));

  it("given the Android layout > then it uses only modifiers Glance honours in expo-widgets 58.0.15", () => {
    const supported = new Set([
      "background",
      "cornerRadius",
      "fillMaxHeight",
      "fillMaxSize",
      "fillMaxWidth",
      "height",
      "padding",
      "paddingAll",
      "size",
      "width",
      "wrapContentHeight",
      "wrapContentWidth",
    ]);
    const block = code.match(
      /import\s*\{([^}]*)\}\s*from\s*"@expo\/ui\/jetpack-compose\/modifiers"/,
    );
    const imported = (block?.[1] ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    expect(imported.length).toBeGreaterThan(0);
    expect(imported.filter((name) => !supported.has(name))).toEqual([]);
  });
});

describe("wallet widget > app.config.js registration, flag off (every release lane)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given EXPO_PUBLIC_ENABLE_HOME_WIDGETS unset or 0 > then the binary gets no widget kind and no Android widget", () => {
    for (const value of ["", "0"]) {
      vi.stubEnv("EXPO_PUBLIC_ENABLE_HOME_WIDGETS", value);
      const { options } = walletWidgetConfig();
      expect(options.widgets, value).toEqual([]);
      expect(options.enableAndroid, value).toBeUndefined();
    }
  });
});

describe("wallet widget > app.config.js registration, flag on", () => {
  beforeEach(() => vi.stubEnv("EXPO_PUBLIC_ENABLE_HOME_WIDGETS", "1"));
  afterEach(() => vi.unstubAllEnvs());

  it("given the plugin options > then Android is enabled and the Live Activity is not listed", () => {
    const { options } = walletWidgetConfig();
    expect(options.enableAndroid).toBe(true);
    expect(options.widgets.map((w) => w.name)).not.toContain(
      "ClickoutLiveActivity",
    );
  });

  it("given GoGoCashWallet > then it is small and medium on iOS and 2x2 on Android", () => {
    const { widget } = walletWidgetConfig();
    expect(widget?.displayName).toBe("GoGoCash Wallet");
    expect(widget?.ios?.supportedFamilies).toEqual(["systemSmall", "systemMedium"]);
    expect(widget?.android?.targetCellWidth).toBe(2);
    expect(widget?.android?.targetCellHeight).toBe(2);
  });

  it("given the initial layouts > then each points at an existing platform file", () => {
    const { widget } = walletWidgetConfig();
    expect(widget?.ios?.initialLayout).toBe(LAYOUTS.ios);
    expect(widget?.android?.initialLayout).toBe(LAYOUTS.android);
    expect(existsSync(resolve(mobileRoot, LAYOUTS.ios))).toBe(true);
    expect(existsSync(resolve(mobileRoot, LAYOUTS.android))).toBe(true);
  });

  it("given the initial props module > then it has no runtime import (the registry would empty it)", () => {
    const code = stripComments(read("src/widgets/walletWidgetInitialProps.ts"));
    const runtimeImports = code.match(/^import\s+(?!type\b)/gm) ?? [];
    expect(runtimeImports).toEqual([]);
  });
});
