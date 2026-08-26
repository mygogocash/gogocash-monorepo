import {
  AUTH_PROVIDER_IDS,
  PLATFORM_PROVIDER_SUPPORT,
  isProviderSupportedOnPlatform,
  providerUnsupportedReason,
  type AuthPlatform,
  type AuthProviderId,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { resolveAuthSocialProviders } from "@mobile/api/backendIntegrationScope";
import { webAuthPage } from "@mobile/design/webDesignParity";

/*
 * PLATFORM_PROVIDER_SUPPORT is a declarative MIRROR of decisions the resolver
 * makes imperatively, and it exists only so the admin UI can explain why a cell
 * cannot be toggled. A mirror that drifts is worse than no mirror: the admin
 * screen would offer a switch for a provider that can never render, and the
 * operator would conclude the toggle is broken.
 *
 * So this asserts the two agree, cell by cell. Anything the table calls
 * supported must actually survive the resolver with every capability probe
 * granted; anything it calls unsupported must not appear no matter what is
 * enabled.
 *
 * `miniapp` is exercised as `web` because that is the runtime it inhabits — a
 * Mini App is a web view, and the resolver never sees "miniapp" as a Platform.OS.
 */
const RESOLVER_PLATFORM: Record<AuthPlatform, string> = {
  ios: "ios",
  android: "android",
  web: "web",
  miniapp: "web",
};

/** Every capability probe granted, so only the resolver's own rules can exclude. */
const allCapabilitiesEnabled = (platform: AuthPlatform) => ({
  minipayRuntime: false,
  nativeAppleEnabled: true,
  nativeFacebookEnabled: true,
  nativeGoogleEnabled: true,
  nativeLineEnabled: true,
  platform: RESOLVER_PLATFORM[platform],
});

const resolvedIdsFor = (platform: AuthPlatform): string[] =>
  resolveAuthSocialProviders(
    webAuthPage.socialProviders,
    "backend",
    allCapabilitiesEnabled(platform),
  ).map((provider) => provider.id);

const PLATFORMS = Object.keys(PLATFORM_PROVIDER_SUPPORT) as AuthPlatform[];

describe("PLATFORM_PROVIDER_SUPPORT mirrors the resolver", () => {
  it.each(PLATFORMS)(
    "%s: every provider the table calls unsupported is absent from the resolved set",
    (platform) => {
      const resolved = resolvedIdsFor(platform);
      const unsupported = AUTH_PROVIDER_IDS.filter(
        (provider) => !isProviderSupportedOnPlatform(platform, provider),
      );

      for (const provider of unsupported) {
        expect(resolved).not.toContain(provider);
      }
    },
  );

  /*
   * The other direction, and the one that actually catches a stale table: a cell
   * marked supported must really be reachable. Without this, marking something
   * supported that the resolver drops would render an enabled-looking switch that
   * changes nothing on the device.
   */
  it.each(PLATFORMS)(
    "%s: every provider the table calls supported is reachable with all probes granted",
    (platform) => {
      const resolved = resolvedIdsFor(platform);
      const supported = AUTH_PROVIDER_IDS.filter((provider) =>
        isProviderSupportedOnPlatform(platform, provider),
      );

      for (const provider of supported) {
        expect(resolved).toContain(provider);
      }
    },
  );

  it("gives a reason for every unsupported cell, and none for a supported one", () => {
    for (const platform of PLATFORMS) {
      for (const provider of AUTH_PROVIDER_IDS) {
        const reason = providerUnsupportedReason(platform, provider);
        if (isProviderSupportedOnPlatform(platform, provider)) {
          expect(reason).toBeNull();
        } else {
          // An empty reason would render an unexplained disabled cell, which is
          // the confusing state the table exists to prevent.
          expect(typeof reason).toBe("string");
          expect((reason ?? "").trim().length).toBeGreaterThan(20);
        }
      }
    }
  });

  it("covers every platform and provider in the union, so no cell is undefined", () => {
    for (const platform of PLATFORMS) {
      for (const provider of AUTH_PROVIDER_IDS) {
        expect(
          PLATFORM_PROVIDER_SUPPORT[platform][provider as AuthProviderId],
        ).not.toBeUndefined();
      }
    }
  });

  // iOS is the platform under App Review scrutiny: Apple must be offerable there,
  // or the 4.8 rail would withdraw every third-party provider permanently.
  it("keeps Apple supported on iOS", () => {
    expect(isProviderSupportedOnPlatform("ios", "apple")).toBe(true);
  });
});
