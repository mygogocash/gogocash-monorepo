import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (relativePath: string) =>
  readFileSync(resolve(srcRoot, relativePath), "utf8");

const providers = read("providers/AppProviders.tsx");
const banner = read("components/CustomerCookieConsentBanner.tsx");
const nativePrompt = read("providers/NativeConsentAlertPrompt.tsx");
const alertModule = read("pdpa/nativeConsentAlert.ts");

describe("AppProviders > native consent alert wiring", () => {
  it("given the provider tree > then the native consent prompt is mounted exactly once", () => {
    expect(providers.match(/<NativeConsentAlertPrompt \/>/g)).toHaveLength(1);
  });

  it("given the routed content > then the prompt sits inside it, beside the ATT prompt, so the first screen is up first", () => {
    const routedStart = providers.indexOf("const routedContent = appReady ? (");
    const routedEnd = providers.indexOf(") : (", routedStart);
    const att = providers.indexOf("<TrackingPromptOnLaunch />");
    const mount = providers.indexOf("<NativeConsentAlertPrompt />");
    expect(routedStart).toBeGreaterThan(-1);
    expect(att).toBeGreaterThan(routedStart);
    expect(mount).toBeGreaterThan(att);
    expect(mount).toBeLessThan(routedEnd);
  });

  it("given the provider module > then it imports the prompt from the providers folder", () => {
    expect(providers).toContain(
      'import { NativeConsentAlertPrompt } from "@mobile/providers/NativeConsentAlertPrompt";',
    );
  });
});

describe("CustomerCookieConsentBanner > native", () => {
  it("given the banner module > then it returns null on every platform other than web, before it renders", () => {
    expect(banner).toMatch(/Platform\.OS !== "web"\)\s*\{\s*return null;\s*\}/);
  });

  it("given the banner module > then it no longer reads storage on native to decide whether to show", () => {
    expect(banner).not.toMatch(/await readCookieConsentDismissed\(\)/);
  });
});

describe("NativeConsentAlertPrompt > sequencing", () => {
  it("given the prompt > then it starts the alert module on mount and renders nothing", () => {
    expect(nativePrompt).toContain("startNativeConsentAlert(");
    expect(nativePrompt).toMatch(/return null;/);
  });

  it("given the alert module > then it waits for the ATT launch flow to settle, then one settle window, before presenting", () => {
    expect(alertModule).toContain("trackingPromptOnLaunchSettled");
    expect(alertModule).toContain("TRACKING_PROMPT_SETTLE_MS");
  });

  it("given the alert module > then expo-tracking-transparency is never imported at top level", () => {
    expect(alertModule).not.toContain('from "expo-tracking-transparency"');
  });
});
