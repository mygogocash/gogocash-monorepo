import { afterEach, describe, expect, it, vi } from "vitest";

import { getMobileEnv } from "@mobile/config/env";

/**
 * EAS stores the mobile PostHog project key under EXPO_PUBLIC_POSTHOG_API_KEY,
 * but `env.ts` only ever read EXPO_PUBLIC_POSTHOG_KEY. The mismatch resolved
 * `posthogKey` to "", and `createPostHogClient.native.ts` short-circuits to the
 * no-op client on a falsy key — so the SDK never initialised, never captured
 * `gototrack_activation_completed`, and never fetched surveys.
 *
 * Follows the existing alias convention in `scripts/gototrackEnv.mjs`
 * (GOGOTRACK_AUTH_TOKEN -> GOTOTRACK_AUTH_TOKEN -> GOGOSENSE_AUTH_TOKEN).
 */
describe("mobile env PostHog key alias", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prefers EXPO_PUBLIC_POSTHOG_KEY when both names are set", () => {
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", "phc_canonical");
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_API_KEY", "phc_alias");

    expect(getMobileEnv().posthogKey).toBe("phc_canonical");
  });

  it("falls back to the EAS-side EXPO_PUBLIC_POSTHOG_API_KEY name", () => {
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", "");
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_API_KEY", "phc_alias");

    expect(getMobileEnv().posthogKey).toBe("phc_alias");
  });

  it("stays empty when neither name is set", () => {
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_KEY", "");
    vi.stubEnv("EXPO_PUBLIC_POSTHOG_API_KEY", "");

    expect(getMobileEnv().posthogKey).toBe("");
  });
});
