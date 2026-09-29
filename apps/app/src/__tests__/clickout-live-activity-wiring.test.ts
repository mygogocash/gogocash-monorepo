import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { readSourceWithSplitModules } from "../test-support/splitScreenSources";

/**
 * Source-scan guard that the Live Activity stays wired at ONE chokepoint.
 *
 * A render test cannot prove this: both vitest configs alias `react-native` to
 * `react-native-web`, so `Platform.OS` is "web" and the feature correctly
 * refuses to do anything. Reading the sources is what actually catches a
 * second call site being bolted onto a screen.
 */
const mobileRoot = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(mobileRoot, rel), "utf8");

const eventsSource = read("src/analytics/events.ts");
const notifySource = read("src/liveactivity/notifyClickout.ts");

/** Comments explain the constraints; only real code should satisfy a check. */
const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const notifyCode = stripComments(notifySource);

const CALL_SITES = [
  "src/screens/CustomerShopDetailScreen.tsx",
  "src/features/useGoLinkResolution.ts",
  "src/screens/CustomerCatalogScreens.tsx",
  "src/api/sponsorGoRedirect.ts",
];

describe("clickout live activity wiring > single chokepoint", () => {
  it("given events.ts > then the notifier is called from inside trackAffiliateLinkOpened", () => {
    const start = eventsSource.indexOf(
      "export function trackAffiliateLinkOpened",
    );
    expect(start).toBeGreaterThan(-1);
    const nextExport = eventsSource.indexOf("\nexport function", start + 1);
    const body = eventsSource.slice(
      start,
      nextExport === -1 ? undefined : nextExport,
    );
    expect(body).toContain("notifyClickoutForLiveActivity");
  });

  it("given events.ts > then the notifier is NOT called from the failure helper", () => {
    // A card over a failed click-out would be a lie on the money path.
    const start = eventsSource.indexOf(
      "export function trackAffiliateLinkFailed",
    );
    expect(start).toBeGreaterThan(-1);
    const nextExport = eventsSource.indexOf("\nexport function", start + 1);
    const body = eventsSource.slice(
      start,
      nextExport === -1 ? undefined : nextExport,
    );
    expect(body).not.toContain("notifyClickoutForLiveActivity");
  });

  it.each(CALL_SITES)(
    "given %s > then it does not start a Live Activity directly",
    (relPath) => {
      // Centrality is the whole design: four screens each calling the bridge
      // is four chances to show a card over a failed mint.
      // A split screen is read with every module extracted from it.
      const src = readSourceWithSplitModules(mobileRoot, relPath);
      expect(src).not.toContain("startClickoutLiveActivity");
      expect(src).not.toContain("notifyClickoutForLiveActivity");
      expect(src).not.toContain("clickoutLiveActivityBridge");
    },
  );

  it("given the notifier > then it never imports the widget or expo-widgets directly", () => {
    // It must go through the lazy loader, or the node test graph would try to
    // load expo-widgets and @expo/ui.
    expect(notifyCode).not.toMatch(/from "expo-widgets"/);
    expect(notifyCode).not.toMatch(/clickoutLiveActivity\.widget/);
    expect(notifyCode).not.toMatch(/clickoutLiveActivityNative/);
  });

  it("given the notifier > then it gates on the flag AND the platform before doing anything", () => {
    expect(notifyCode).toContain("isIosLiveActivityEnabled");
    expect(notifyCode).toContain("Platform.OS");
  });

  it("given the notifier > then it reads locale from the React-free ambient module", () => {
    // It runs outside React (called from an analytics helper), so useCopy is
    // unavailable; analyticsAmbient is deliberately React/Expo-free.
    expect(notifyCode).toContain("getAnalyticsLocale");
    expect(notifyCode).not.toContain("useCopy");
  });
});

describe("clickout live activity wiring > lifecycle is mounted once", () => {
  it("given AppProviders > then the lifecycle component is mounted", () => {
    const providers = read("src/providers/AppProviders.tsx");
    expect(providers).toContain("ClickoutLiveActivityLifecycle");
    expect(providers.match(/<ClickoutLiveActivityLifecycle \/>/g)).toHaveLength(1);
  });

  it("given the lifecycle > then it sweeps instances rather than trusting an in-memory handle", () => {
    // The app may have been killed while the card was live.
    const lifecycle = read("src/liveactivity/ClickoutLiveActivityLifecycle.tsx");
    expect(lifecycle).toContain("endClickoutLiveActivities");
    expect(lifecycle).toContain('AppState.addEventListener');
    expect(lifecycle).toContain('"active"');
  });
});
