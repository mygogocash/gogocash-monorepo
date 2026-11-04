import { afterEach, describe, expect, it } from "vitest";

import type { UserRatingTier } from "@mobile/rating/types";
import {
  SCORE_TIER_SEEN_KEY_PREFIX,
  readScoreTierSeen,
  scoreLevelUpTier,
  setScoreTierSeenStoreForTests,
  writeScoreTierSeen,
} from "@mobile/screens/guide/score/scoreLevelUp";

/*
 * Reaching a new level is celebrated once (owner ask, 2026-10-23: movement and
 * a reason to feel good on the rating page). The rule is pure; the memory is a
 * per-account key on the device.
 */

const tier = (name: string, min_score: number, max_score: number): UserRatingTier =>
  ({ benefit_keys: [], color: "#000000", max_score, min_score, name }) as UserRatingTier;

const LADDER = [tier("Bronze", 0, 200), tier("Silver", 201, 500), tier("Gold", 501, 800), tier("Platinum", 801, 1000)];

function memoryStore(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

afterEach(() => setScoreTierSeenStoreForTests(null));

describe("scoreLevelUpTier", () => {
  it("move up > given Bronze seen and Silver now > then Silver is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, "Bronze", "Silver")).toBe("Silver");
  });

  it("skipping a level > given Bronze seen and Gold now > then Gold is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, "Bronze", "Gold")).toBe("Gold");
  });

  it("first visit > given nothing seen > then nothing is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, null, "Silver")).toBeNull();
  });

  it("same level > given Silver seen and Silver now > then nothing is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, "Silver", "Silver")).toBeNull();
  });

  it("drop > given Gold seen and Silver now > then nothing is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, "Gold", "Silver")).toBeNull();
  });

  it("unknown names > given the API's 'none' or a renamed tier > then nothing is celebrated", () => {
    expect(scoreLevelUpTier(LADDER, "none", "Silver")).toBeNull();
    expect(scoreLevelUpTier(LADDER, "Bronze", "Diamond")).toBeNull();
  });
});

describe("score tier memory", () => {
  it("per account > given two accounts on one device > then each keeps its own level", async () => {
    const store = memoryStore();
    setScoreTierSeenStoreForTests(store);
    await writeScoreTierSeen("acc-1", "Silver");
    await writeScoreTierSeen("acc-2", "Bronze");
    expect(await readScoreTierSeen("acc-1")).toBe("Silver");
    expect(await readScoreTierSeen("acc-2")).toBe("Bronze");
    expect(store.data.get(`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`)).toBe("Silver");
  });

  it("unreadable store > given a store that throws > then the level reads as never seen (no party, no crash)", async () => {
    setScoreTierSeenStoreForTests({
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    });
    expect(await readScoreTierSeen("acc-1")).toBeNull();
    await expect(writeScoreTierSeen("acc-1", "Gold")).resolves.toBeUndefined();
  });
});
