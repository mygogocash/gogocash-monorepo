import { afterEach, describe, expect, it, vi } from "vitest";

import { resolveProfileStatusLabel } from "@mobile/account/profileStatusLabel";
import { webProfileHeroCard } from "@mobile/design/webDesignParity";

/**
 * Owner redesign 2026-08-12 (GoGoCash_E2E_Customer_Card_Shadow.svg): the profile
 * hero gained a status pill under the member name. The SVG draws one state —
 * "GoGoCash User" — and the owner's follow-up call is that a paid member sees
 * ONLY the product name in that pill, never "GoGoPass GoGoCash User". The two
 * paid tiers stay distinguishable, so Pro keeps its own label.
 *
 * This is the label resolver on its own: pure, so every tier and the rollout
 * flag are covered in milliseconds. The render suite proves the pill mounts it.
 */
describe("resolveProfileStatusLabel", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given no tier > then the pill reads the free-member label", () => {
    expect(resolveProfileStatusLabel(undefined)).toBe(webProfileHeroCard.statusLabel);
    expect(webProfileHeroCard.statusLabel).toBe("GoGoCash User");
  });

  it("given an unrecognised tier > then it falls back to the free-member label", () => {
    expect(resolveProfileStatusLabel("free")).toBe("GoGoCash User");
    expect(resolveProfileStatusLabel("")).toBe("GoGoCash User");
  });

  it("given the gogopass tier > then the pill reads only the product name", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    expect(resolveProfileStatusLabel("gogopass")).toBe("GoGoPass");
  });

  it("given the gogopass-pro tier > then Pro keeps its own label", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    expect(resolveProfileStatusLabel("gogopass-pro")).toBe("GoGoPass Pro");
  });

  it("given a paid tier > then the free-member label is replaced, not appended", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
    // The whole point of the owner's follow-up: never "GoGoPass GoGoCash User".
    for (const tier of ["gogopass", "gogopass-pro"]) {
      expect(resolveProfileStatusLabel(tier)).not.toContain("GoGoCash User");
    }
  });

  it('given the rollout flag off > then a paid tier is de-branded back to the free label', () => {
    // Same gate as GoGoPassBadge/GoGoPassAvatar: a hidden build must not leak
    // GoGoPass anywhere, including this pill.
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "0");
    expect(resolveProfileStatusLabel("gogopass")).toBe("GoGoCash User");
    expect(resolveProfileStatusLabel("gogopass-pro")).toBe("GoGoCash User");
  });
});
