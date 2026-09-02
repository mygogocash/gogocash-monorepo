import { describe, expect, it } from "vitest";

import {
  mapQuestListCards,
  questListEndpoint,
  questTabDestination,
} from "@mobile/quest/questListMapper";

/**
 * The quest list screen, which appears once more than one quest can run at a
 * time. Each row of `/point/quests-live` becomes one card.
 *
 * The payload is the public quest projection with tasks stripped, so this maps
 * the SAME field names the quest screen already reads — not a second shape
 * invented for the list.
 */
const NOW = new Date("2026-09-05T00:00:00.000Z");

const ggq = {
  _id: "quest-ggq",
  start_date: "2026-09-01T00:00:00.000Z",
  end_date: "2026-09-30T00:00:00.000Z",
  banner_en: "https://cdn.example/hero-en.png",
  banner_th: "https://cdn.example/hero-th.png",
  rewards: [
    { rank: 1, reward: 3000, currency: "THB" },
    { rank: 2, reward: 2000, currency: "THB" },
  ],
};

const sponsor = {
  _id: "quest-sponsor",
  quest_type: "sponsor",
  start_date: "2026-09-02T00:00:00.000Z",
  end_date: "2026-09-12T00:00:00.000Z",
  description_en: "Shop at Lotus's and win",
  description_th: "ช้อปที่โลตัสแล้วลุ้นรางวัล",
  banner_en: "https://cdn.example/sponsor-hero-en.png",
  card_banner_en: "https://cdn.example/sponsor-card-en.png",
  card_banner_th: "https://cdn.example/sponsor-card-th.png",
  rewards: [{ rank: 1, reward: 5000, currency: "THB" }],
};

describe("questListEndpoint", () => {
  it("points at the live quest list", () => {
    expect(questListEndpoint).toBe("/point/quests-live");
  });
});

describe("mapQuestListCards", () => {
  it("given the payload > then one card per quest, in the order the server sent", () => {
    // The server already orders these (GGQ first, sponsors newest first) and
    // that order is deliberately stable. Re-sorting here would fight it.
    const cards = mapQuestListCards([ggq, sponsor], "en", NOW);

    expect(cards.map((card) => card.questId)).toEqual([
      "quest-ggq",
      "quest-sponsor",
    ]);
  });

  it("given a quest with card art > then the card uses it", () => {
    const [card] = mapQuestListCards([sponsor], "en", NOW);

    expect(card.bannerUri).toBe("https://cdn.example/sponsor-card-en.png");
  });

  it("given a quest with no card art > then it falls back to the hero banner", () => {
    // Every quest that predates the card slot is in this state. A card with no
    // picture at all reads as a broken row.
    const [card] = mapQuestListCards([ggq], "en", NOW);

    expect(card.bannerUri).toBe("https://cdn.example/hero-en.png");
  });

  it("given Thai > then it takes the Thai art and copy", () => {
    const [card] = mapQuestListCards([sponsor], "th", NOW);

    expect(card.bannerUri).toBe("https://cdn.example/sponsor-card-th.png");
    expect(card.description).toBe("ช้อปที่โลตัสแล้วลุ้นรางวัล");
  });

  it("given Thai with no Thai card art > then it uses the English one rather than nothing", () => {
    // A missing translation should cost the customer a language, not a card.
    const [card] = mapQuestListCards(
      [{ ...sponsor, card_banner_th: undefined }],
      "th",
      NOW,
    );

    expect(card.bannerUri).toBe("https://cdn.example/sponsor-card-en.png");
  });

  it("given prizes > then the card carries their total", () => {
    // The prize table is already in the public payload, so the card totals it
    // rather than asking for a number the server would have to invent.
    const [card] = mapQuestListCards([ggq], "en", NOW);

    expect(card.prizeTotal).toBe(5000);
    expect(card.currency).toBe("THB");
  });

  it("given no prizes > then the total is zero rather than absent", () => {
    const [card] = mapQuestListCards([{ ...ggq, rewards: [] }], "en", NOW);

    expect(card.prizeTotal).toBe(0);
  });

  it("given a quest ending in a week > then the card says how long is left", () => {
    const [card] = mapQuestListCards([sponsor], "en", NOW);

    expect(card.daysLeft).toBe(7);
  });

  it("given a quest ending today > then no days are left rather than a negative count", () => {
    const [card] = mapQuestListCards(
      [{ ...ggq, end_date: "2026-09-05T00:00:00.000Z" }],
      "en",
      NOW,
    );

    expect(card.daysLeft).toBe(0);
  });

  it("given a quest with no description > then the field is simply absent", () => {
    const [card] = mapQuestListCards([ggq], "en", NOW);

    expect(card.description).toBeUndefined();
  });

  it("given a row with no id > then it is dropped rather than rendered as a dead card", () => {
    // A card with no quest to open is a tap that goes nowhere.
    expect(mapQuestListCards([{ ...ggq, _id: undefined }], "en", NOW)).toEqual(
      [],
    );
  });

  it("given a payload that is not a list > then it maps to nothing", () => {
    for (const payload of [null, undefined, {}, "quests"]) {
      expect(mapQuestListCards(payload, "en", NOW)).toEqual([]);
    }
  });

  it("given a quest with no kind > then it is a GoGoQuest", () => {
    expect(mapQuestListCards([ggq], "en", NOW)[0].kind).toBe("ggq");
    expect(mapQuestListCards([sponsor], "en", NOW)[0].kind).toBe("sponsor");
  });
});

/**
 * The rule the operator set: one quest running means no list at all.
 *
 * Eleven months a year only the monthly campaign is live, and the Quest tab is
 * opened daily. A list of one card would add a tap to all of that for a choice
 * that does not exist.
 */
describe("questTabDestination", () => {
  const cards = (count: number) =>
    mapQuestListCards(
      Array.from({ length: count }, (_, index) => ({
        ...ggq,
        _id: `quest-${index}`,
      })),
      "en",
      NOW,
    );

  it("given one live quest > then the tab opens that quest, not a list", () => {
    expect(questTabDestination(cards(1))).toEqual({
      kind: "quest",
      questId: "quest-0",
    });
  });

  it("given two live quests > then the tab opens the list", () => {
    expect(questTabDestination(cards(2))).toEqual({ kind: "list" });
  });

  it("given no live quest > then it is neither a list nor a quest", () => {
    // Between campaigns. The tab needs an empty state, not a list of nothing
    // and not a redirect to a quest that does not exist.
    expect(questTabDestination([])).toEqual({ kind: "empty" });
  });
});
