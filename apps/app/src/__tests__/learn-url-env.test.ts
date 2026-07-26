import { afterEach, describe, expect, it, vi } from "vitest";

import { getMobileEnv } from "@mobile/config/env";
import { LEARN_URL, envDefaults } from "@mobile/config/mobileAppConfig";

/**
 * The customer app's footer "Learn" link points at a separate Learn hub deploy.
 * Production uses learn.gogocash.co; a preview build overrides it via
 * EXPO_PUBLIC_LEARN_URL (e.g. preview-learn.gogocash.co) so preview opens the
 * matching environment's Learn instead of production.
 */
describe("Learn URL env resolution", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("defaults to the production Learn URL when no override is set", () => {
    vi.stubEnv("EXPO_PUBLIC_LEARN_URL", "");
    expect(envDefaults.learnUrl).toBe(LEARN_URL);
    expect(getMobileEnv().learnUrl).toBe("https://learn.gogocash.co");
  });

  it("uses EXPO_PUBLIC_LEARN_URL when the preview build sets it", () => {
    vi.stubEnv("EXPO_PUBLIC_LEARN_URL", "https://preview-learn.gogocash.co");
    expect(getMobileEnv().learnUrl).toBe("https://preview-learn.gogocash.co");
  });
});
