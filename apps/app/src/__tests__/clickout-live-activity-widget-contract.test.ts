import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import mobileExpoConfig from "../../app.config";

/**
 * Source-scan contract for the Live Activity widget.
 *
 * The widget compiles to SwiftUI and runs in a separate process, so vitest can
 * never execute it. Reading it as text is the only automated guard available —
 * the same idiom already used by `gototrack-live-activity-modules-2.test.ts`
 * for Swift. CI runs no iOS compile at all, so without this the whole file is
 * unverified until someone dispatches a build.
 */
const mobileRoot = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(mobileRoot, rel), "utf8");

const widgetSource = read("src/liveactivity/clickoutLiveActivity.widget.tsx");
const paletteSource = read("src/liveactivity/clickoutLiveActivityPalette.ts");
const appConfigSource = read("app.config.js");

/** Body with comments stripped, so prose examples cannot satisfy a check. */
const widgetCode = widgetSource
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");

describe("widget contract > separate-process constraints", () => {
  it("given the widget source > then it opens its component with the 'widget' directive", () => {
    // Without the directive the function is never compiled to SwiftUI and the
    // card silently never renders.
    expect(widgetCode).toMatch(/["']widget["'];/);
  });

  it("given the widget source > then it imports no i18n module", () => {
    // The extension has no React runtime and no catalog. Translation must
    // happen in the app and arrive as props.
    expect(widgetCode).not.toMatch(/useCopy|translateCopy|@mobile\/i18n/);
  });

  it("given the widget source > then every visible string comes from props", () => {
    // A bare string literal in the widget is untranslatable by construction:
    // it would render in English for every locale on the Lock Screen.
    const literals = widgetCode.match(/["'][A-Za-z][A-Za-z ]{3,}["']/g) ?? [];
    const allowed = new Set([
      '"widget"',
      // import specifiers and SF Symbol / modifier tokens, not display copy
      '"tag.fill"',
      '"semibold"',
      '"ClickoutLiveActivity"',
    ]);
    const unexpected = literals.filter((l) => !allowed.has(l));
    expect(unexpected, `unexpected display literals: ${unexpected.join(", ")}`).toEqual([]);
  });
});

describe("widget contract > the no-timer invariant", () => {
  it("given the widget source > then it renders no timer or auto-updating date", () => {
    // @expo/ui Text DOES support these, and they keep ticking with the app
    // dead. A countdown implies cashback expires with the card; real
    // attribution is 30 days. This is the single most important guard here.
    expect(widgetCode).not.toMatch(/timerInterval/);
    expect(widgetCode).not.toMatch(/countsDown/);
    expect(widgetCode).not.toMatch(/dateStyle/);
    expect(widgetCode).not.toMatch(/pauseTime/);
  });
});

describe("widget contract > colorScheme is a constant lie here", () => {
  it("given the widget source > then environment.colorScheme is never read", () => {
    // expo/expo#47166: it is always "light" inside a Live Activity, so any
    // branch on it renders the wrong palette forever on a dark device.
    expect(widgetCode).not.toMatch(/colorScheme/);
  });

  it("given the palette > then it has no light-mode branch", () => {
    const paletteCode = paletteSource
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(paletteCode).not.toMatch(/isDark|pickThemed|colorScheme|lightColors/);
  });

  it("given the palette > then it derives from darkColors rather than hardcoding hexes", () => {
    // So a palette retune moves this surface too.
    expect(paletteSource).toContain("darkColors");
    const hexes = paletteSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("*") && !line.trim().startsWith("//"))
      .join("\n")
      .match(/#[0-9A-Fa-f]{6}/g);
    expect(hexes).toBeNull();
  });
});

describe("widget contract > tap affordance", () => {
  it("given the widget source > then no slot instructs a tap", () => {
    // expo/expo#47872: the Dynamic Island opens the app but drops the URL, so
    // any promised destination is broken on every Island tap.
    expect(widgetCode).not.toMatch(/\btap\b/i);
    expect(widgetCode).not.toContain("แตะ");
    expect(widgetCode).not.toContain("nhấn");
  });
});

describe("widget contract > layout completeness", () => {
  it.each([
    "banner",
    "compactLeading",
    "compactTrailing",
    "minimal",
    "expandedLeading",
    "expandedTrailing",
    "expandedCenter",
    "expandedBottom",
  ])("given the widget source > then the %s slot is declared", (slot) => {
    expect(widgetCode).toMatch(new RegExp(`${slot}:`));
  });
});

describe("widget contract > name agreement with the native target", () => {
  it("given createLiveActivity > then its name is a valid Swift identifier", () => {
    // The name crosses into generated Swift; a non-identifier fails the build
    // in a place far from this file.
    const match = widgetSource.match(/createLiveActivity<[^>]*>\(\s*["']([^"']+)["']/);
    expect(match).not.toBeNull();
    expect(match![1]).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
  });

  it("given app.config.js > then the Live Activity has no widgets entry and every home-screen widget declares its families", () => {
    // The generated WidgetBundle always ends with WidgetLiveActivity(), so the
    // Live Activity needs no `widgets` entry (one for it would be a second,
    // broken widget kind). Home-screen widgets (GoGoCashWallet, 2026-10-22)
    // are listed, and an entry WITHOUT ios.supportedFamilies would generate an
    // invalid target that fails to build.
    expect(appConfigSource).toContain('"expo-widgets"');
    const config = mobileExpoConfig({ config: {} } as Parameters<
      typeof mobileExpoConfig
    >[0]);
    const entry = (config.plugins ?? []).find(
      (plugin: unknown): plugin is [string, { widgets?: unknown }] =>
        Array.isArray(plugin) && plugin[0] === "expo-widgets",
    );
    expect(entry).toBeDefined();
    const widgets = (entry![1].widgets ?? []) as Array<{
      name: string;
      ios?: { supportedFamilies?: string[] } | null;
    }>;
    expect(widgets.map((widget) => widget.name)).not.toContain(
      "ClickoutLiveActivity",
    );
    for (const widget of widgets) {
      expect(widget.name).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
      if (widget.ios === null) continue;
      expect(widget.ios?.supportedFamilies?.length, widget.name).toBeGreaterThan(0);
    }
  });

  it("given app.config.js > then push notifications stay off, preserving the local-only guarantee", () => {
    // enablePushNotifications would add an aps-environment entitlement we do
    // not need and would have to justify in App Review.
    expect(appConfigSource).not.toMatch(/enablePushNotifications:\s*true/);
  });

  it("given app.config.js > then both extension identifiers are explicit", () => {
    expect(appConfigSource).toContain("co.gogocash.app.LiveActivity");
    expect(appConfigSource).toContain("group.co.gogocash.app");
  });
});
