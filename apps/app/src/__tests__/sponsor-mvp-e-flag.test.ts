import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isSponsorMvpEEnabled,
  resolveSponsorMvpEEnabled,
} from "@mobile/config/featureFlags";
import { mapLiveSponsoredMissions } from "@mobile/quest/sponsoredMissionsResource";

const FLAG = "EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E";

describe("resolveSponsorMvpEEnabled", () => {
  it("given unset > then Sponsored Quest cards stay off (fail-closed)", () => {
    expect(resolveSponsorMvpEEnabled(undefined)).toBe(false);
  });

  it('given any value other than the literal "1" > then stays off', () => {
    for (const value of ["", "0", "true", "yes", "on", " 1", "1 "]) {
      expect(resolveSponsorMvpEEnabled(value)).toBe(false);
    }
  });

  it('given the literal "1" > then it is on', () => {
    expect(resolveSponsorMvpEEnabled("1")).toBe(true);
  });
});

describe("isSponsorMvpEEnabled", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("given the flag is unset > then returns false", () => {
    delete process.env[FLAG];
    expect(isSponsorMvpEEnabled()).toBe(false);
  });

  it('given the literal "1" > then returns true', () => {
    vi.stubEnv(FLAG, "1");
    expect(isSponsorMvpEEnabled()).toBe(true);
  });
});

describe("mapLiveSponsoredMissions", () => {
  it("keeps only quest_board rows with a link code and drops junk", () => {
    const rows = mapLiveSponsoredMissions({
      missions: [
        {
          id: "m1",
          title_th: "ช้อป",
          cta_label_th: "ไป",
          creative_url: "https://cdn.example/a.webp",
          multiplier: 2,
          link_code: "abc",
          placement: "quest_board",
        },
        {
          id: "m2",
          title_th: "bad",
          cta_label_th: "ไป",
          creative_url: "https://cdn.example/b.webp",
          multiplier: 2,
          link_code: "xyz",
          placement: "homepage",
        },
        {
          id: "",
          title_th: "empty",
          cta_label_th: "ไป",
          creative_url: "https://cdn.example/c.webp",
          multiplier: 1,
          link_code: "zzz",
          placement: "quest_board",
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe("m1");
    expect(rows[0]?.link_code).toBe("abc");
  });
});
