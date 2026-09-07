import { describe, expect, it } from "vitest";

import { lockedRewardRanks } from "./questRewardLock";

/**
 * The browser half of the server's prize lock. Once a quest has started, a
 * prize that is ALREADY SAVED cannot be changed or removed — entrants are
 * competing for the amounts on their screen.
 *
 * The screen has to agree with the server or the operator meets the refusal
 * only after typing. The server stays the authority; this decides what looks
 * editable.
 */
const saved = [
  { rank: 1, reward: 3000, currency: "THB" },
  { rank: 2, reward: 2000, currency: "THB" },
];

describe("lockedRewardRanks", () => {
  it("given a running quest > then every saved rank is locked", () => {
    expect([...lockedRewardRanks(saved, "open")].sort()).toEqual([1, 2]);
  });

  it("given a rank that is not saved yet > then it stays editable", () => {
    // A row the operator has just added has no entrant competing for it.
    expect(lockedRewardRanks(saved, "open").has(3)).toBe(false);
  });

  it("given a quest that has not started > then nothing is locked", () => {
    expect(lockedRewardRanks(saved, "scheduled").size).toBe(0);
  });

  it("given a finished quest > then saved ranks stay locked", () => {
    // The prizes are settled; an edit now disagrees with what was paid.
    expect(lockedRewardRanks(saved, "close").size).toBe(2);
  });

  it("given no saved prizes > then nothing is locked", () => {
    // A quest being built for the first time has nothing to protect.
    expect(lockedRewardRanks([], "open").size).toBe(0);
  });

  it("given a saved entry with an unusable rank > then it is ignored rather than locking rank zero", () => {
    expect(
      lockedRewardRanks(
        [{ rank: Number.NaN, reward: 10, currency: "THB" }],
        "open",
      ).size,
    ).toBe(0);
  });
});
