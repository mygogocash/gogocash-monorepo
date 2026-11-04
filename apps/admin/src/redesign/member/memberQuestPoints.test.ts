import { describe, expect, it } from "vitest";

import type {
  QuestLeaderboardResponse,
  QuestLeaderboardRow,
  ResponseQuestDate,
} from "@/types/quest";

import {
  liveGgqQuest,
  memberBoardPoints,
  questPointsRead,
  questPointsText,
} from "./memberQuestPoints";

/** Mid-October 2026, inside the October GGQ window. */
const NOW = new Date("2026-10-15T03:00:00.000Z");

const quest = (over: Partial<ResponseQuestDate> = {}): ResponseQuestDate =>
  ({
    _id: "64d1f0a1b2c3d4e5f6a7b8c1",
    name: "GGQ October 2026",
    status: "open",
    start_date: "2026-09-30T17:01:00.000Z",
    end_date: "2026-10-31T16:59:00.000Z",
    ...over,
  }) as ResponseQuestDate;

const row = (
  user_id: string,
  point: number,
  rank: number,
): QuestLeaderboardRow =>
  ({
    rank,
    user_id,
    username: user_id,
    email: "",
    point,
  }) as QuestLeaderboardRow;

const board = (
  rows: QuestLeaderboardRow[],
  data_source?: QuestLeaderboardResponse["data_source"],
): QuestLeaderboardResponse => ({
  data_source,
  quest: {
    _id: "64d1f0a1b2c3d4e5f6a7b8c1",
    start_date: "2026-09-30T17:01:00.000Z",
    end_date: "2026-10-31T16:59:00.000Z",
    status: "open",
  },
  rewards: [],
  data: rows,
});

describe("liveGgqQuest", () => {
  it("picks the GGQ whose window holds now", () => {
    const live = quest();
    expect(liveGgqQuest([live], NOW)).toBe(live);
  });

  it("counts a quest with no quest_type as a GGQ", () => {
    const legacy = quest({ _id: "64d1f0a1b2c3d4e5f6a7b8c9" });
    expect(legacy.quest_type).toBeUndefined();
    expect(liveGgqQuest([legacy], NOW)).toBe(legacy);
  });

  it("skips a sponsor quest, even one that started later than the GGQ", () => {
    const ggq = quest({ _id: "64d1f0a1b2c3d4e5f6a7b8c1" });
    const sponsor = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c2",
      name: "Shop sponsor",
      quest_type: "sponsor",
      start_date: "2026-10-14T00:00:00.000Z",
      end_date: "2026-11-14T00:00:00.000Z",
    });
    expect(liveGgqQuest([sponsor, ggq], NOW)).toBe(ggq);
  });

  it("skips a draft revision, even one that started later than the published quest", () => {
    const published = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c1",
      publication_status: "published",
    });
    const draft = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c2",
      publication_status: "draft",
      start_date: "2026-10-01T00:00:00.000Z",
    });
    expect(liveGgqQuest([draft, published], NOW)).toBe(published);
  });

  it("skips a stored close quest, even inside its window", () => {
    expect(liveGgqQuest([quest({ status: "close" })], NOW)).toBeNull();
  });

  it("skips a quest that starts after now and one that ended before now", () => {
    const future = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c2",
      start_date: "2026-11-01T00:00:00.000Z",
      end_date: "2026-11-30T16:59:00.000Z",
    });
    const past = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c3",
      start_date: "2026-08-31T17:01:00.000Z",
      end_date: "2026-09-30T16:59:00.000Z",
    });
    expect(liveGgqQuest([future, past], NOW)).toBeNull();
  });

  it("with two live GGQs, the later start wins even when its _id is smaller", () => {
    const earlier = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c1",
      start_date: "2026-09-30T17:01:00.000Z",
    });
    const later = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c0",
      start_date: "2026-10-01T00:00:00.000Z",
    });
    expect(liveGgqQuest([earlier, later], NOW)).toBe(later);
  });

  it("with equal starts, the larger _id wins, in either order", () => {
    const low = quest({ _id: "64d1f0a1b2c3d4e5f6a7b8c1" });
    const high = quest({ _id: "64d1f0a1b2c3d4e5f6a7b8c2" });
    expect(liveGgqQuest([low, high], NOW)).toBe(high);
    expect(liveGgqQuest([high, low], NOW)).toBe(high);
  });

  it("leaves the caller's list in its order, because the list is query cache", () => {
    const first = quest({ _id: "64d1f0a1b2c3d4e5f6a7b8c1" });
    const second = quest({
      _id: "64d1f0a1b2c3d4e5f6a7b8c2",
      start_date: "2026-10-01T00:00:00.000Z",
    });
    const quests = [first, second];
    liveGgqQuest(quests, NOW);
    expect(quests).toEqual([first, second]);
  });

  it("returns null when nothing qualifies", () => {
    expect(liveGgqQuest([], NOW)).toBeNull();
  });
});

describe("memberBoardPoints", () => {
  it("returns the point of the member's row", () => {
    expect(memberBoardPoints(board([row("user-1", 1240, 7)]), "user-1")).toBe(
      1240,
    );
  });

  it("returns 0 when the member has no row", () => {
    expect(memberBoardPoints(board([row("user-2", 300, 1)]), "user-1")).toBe(0);
  });

  it("returns the member's own row on a board of several members, never the first row", () => {
    const rows = [row("user-leader", 9000, 1), row("user-1", 1240, 7)];
    expect(memberBoardPoints(board(rows), "user-1")).toBe(1240);
  });

  it("returns 0 when the board is latest_available, even with a row for the member", () => {
    const borrowed = board([row("user-1", 1240, 7)], "latest_available");
    expect(memberBoardPoints(borrowed, "user-1")).toBe(0);
  });

  it("returns 0 when the member's point is not a finite number", () => {
    expect(
      memberBoardPoints(board([row("user-1", Number.NaN, 7)]), "user-1"),
    ).toBe(0);
  });
});

describe("questPointsRead", () => {
  const live = quest();
  const listLoaded = { isError: false, data: [live] };
  const boardLoaded = { isError: false, data: board([row("user-1", 1240, 7)]) };

  it("gives loading while the quest list has not loaded, and error when it failed", () => {
    expect(
      questPointsRead({
        list: { isError: false },
        live: null,
        board: { isError: false },
        userId: "user-1",
      }),
    ).toEqual({ state: "loading" });
    expect(
      questPointsRead({
        list: { isError: true },
        live: null,
        board: { isError: false },
        userId: "user-1",
      }),
    ).toEqual({ state: "error" });
  });

  it("gives none when the list has loaded and no GGQ is live", () => {
    expect(
      questPointsRead({
        list: { isError: false, data: [] },
        live: null,
        board: { isError: false },
        userId: "user-1",
      }),
    ).toEqual({ state: "none" });
  });

  it("gives loading while the live quest's board has not loaded, and error when it failed", () => {
    expect(
      questPointsRead({
        list: listLoaded,
        live,
        board: { isError: false },
        userId: "user-1",
      }),
    ).toEqual({ state: "loading" });
    expect(
      questPointsRead({
        list: listLoaded,
        live,
        board: { isError: true },
        userId: "user-1",
      }),
    ).toEqual({ state: "error" });
  });

  it("gives the quest's name and the member's points once the board has loaded", () => {
    expect(
      questPointsRead({
        list: listLoaded,
        live,
        board: boardLoaded,
        userId: "user-1",
      }),
    ).toEqual({ state: "ready", quest: "GGQ October 2026", points: 1240 });
  });

  it("names a quest with no stored name from its Bangkok start month", () => {
    const unnamed = quest({
      name: undefined,
      start_date: "2026-09-30T17:01:00.000Z",
    });
    expect(
      questPointsRead({
        list: { isError: false, data: [unnamed] },
        live: unnamed,
        board: boardLoaded,
        userId: "user-1",
      }),
    ).toEqual({ state: "ready", quest: "GGQ October 2026", points: 1240 });
  });
});

describe("questPointsText", () => {
  it("shows … while loading and Unavailable when a read failed", () => {
    expect(questPointsText({ state: "loading" })).toBe("…");
    expect(questPointsText({ state: "error" })).toBe("Unavailable");
  });

  it("shows No GGQ running outside a GGQ window", () => {
    expect(questPointsText({ state: "none" })).toBe("No GGQ running");
  });

  it("shows the quest name and the points with thousands commas", () => {
    expect(
      questPointsText({
        state: "ready",
        quest: "GGQ October 2026",
        points: 1240,
      }),
    ).toBe("GGQ October 2026 · 1,240 points");
  });

  it("uses the singular for exactly one point and the plural for zero", () => {
    expect(
      questPointsText({ state: "ready", quest: "GGQ October 2026", points: 1 }),
    ).toBe("GGQ October 2026 · 1 point");
    expect(
      questPointsText({ state: "ready", quest: "GGQ October 2026", points: 0 }),
    ).toBe("GGQ October 2026 · 0 points");
  });
});
