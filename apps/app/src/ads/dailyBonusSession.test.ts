import { describe, expect, it } from "vitest";

import {
  isDailyBonusIdentityCurrent,
  isDailyBonusPlayable,
  isDailyBonusWatchable,
} from "./dailyBonusSession";

const accountA = { accessToken: "a-token", accountId: "aaaaaaaaaaaaaaaaaaaaaaaa" };
const accountB = { accessToken: "b-token", accountId: "bbbbbbbbbbbbbbbbbbbbbbbb" };
const tokenOnly = { accessToken: "legacy-token", accountId: null };

describe("isDailyBonusPlayable", () => {
  it("requires a Mongo account id, not just a session token", () => {
    expect(isDailyBonusPlayable(accountA)).toBe(true);
    expect(isDailyBonusPlayable(tokenOnly)).toBe(false);
    expect(isDailyBonusPlayable(null)).toBe(false);
  });
});

describe("isDailyBonusIdentityCurrent", () => {
  it("treats a different account as stale after an await", () => {
    expect(isDailyBonusIdentityCurrent(accountA, accountA)).toBe(true);
    expect(isDailyBonusIdentityCurrent(accountB, accountA)).toBe(false);
    expect(isDailyBonusIdentityCurrent(null, accountA)).toBe(false);
    expect(isDailyBonusIdentityCurrent(tokenOnly, accountA)).toBe(false);
  });
});

describe("isDailyBonusWatchable", () => {
  it("hides Watch until remaining is known and the member can still play", () => {
    expect(
      isDailyBonusWatchable({
        playable: true,
        remainingToday: null,
        unavailable: false,
      }),
    ).toBe(false);
    expect(
      isDailyBonusWatchable({
        playable: true,
        remainingToday: 0,
        unavailable: false,
      }),
    ).toBe(false);
    expect(
      isDailyBonusWatchable({
        playable: true,
        remainingToday: 3,
        unavailable: false,
      }),
    ).toBe(true);
    expect(
      isDailyBonusWatchable({
        playable: true,
        remainingToday: 3,
        unavailable: true,
      }),
    ).toBe(false);
  });
});
