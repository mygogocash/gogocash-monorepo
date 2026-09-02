import { describe, expect, it } from "vitest";

import {
  mapQuestCardRankLabel,
  questRankByQuestPath,
} from "@mobile/quest/questCardRank";

/**
 * The player's place on a quest CARD.
 *
 * The dated rank routes answer "the quest covering these dates" and are pinned
 * to GoGoQuest, so with two quests live they would print the monthly
 * campaign's rank on a sponsor's card. The card asks for a named quest.
 */
describe("questRankByQuestPath", () => {
  it("given a quest id > then it addresses that quest", () => {
    expect(questRankByQuestPath("quest-1")).toBe("/point/quest-rank/quest-1");
  });

  it("given an id with url characters > then they are escaped rather than injected", () => {
    expect(questRankByQuestPath("a/b?c")).toBe("/point/quest-rank/a%2Fb%3Fc");
  });
});

describe("mapQuestCardRankLabel", () => {
  it("given a placed customer > then the card gets their ordinal", () => {
    expect(
      mapQuestCardRankLabel({ my_rank: { rank: 4, point: 120 } }),
    ).toBe("4th");
  });

  it("given first place > then the ordinal is not 1th", () => {
    expect(mapQuestCardRankLabel({ my_rank: { rank: 1, point: 900 } })).toBe(
      "1st",
    );
  });

  it("given an unplaced customer > then there is no label at all", () => {
    // The server answers rank 0 for "not on this board". A card that printed
    // "0th" would be inventing a placement nobody holds.
    expect(mapQuestCardRankLabel({ my_rank: { rank: 0 } })).toBeUndefined();
  });

  it("given a payload that is not a bundle > then there is no label", () => {
    for (const payload of [null, undefined, {}, [], "rank", { my_rank: null }]) {
      expect(mapQuestCardRankLabel(payload)).toBeUndefined();
    }
  });
});
