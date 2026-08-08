import { describe, expect, it } from "vitest";

import {
  filterQuestList,
  paginateQuestList,
  questListName,
} from "./questListFilter";
import type { ResponseQuestDate } from "@/types/quest";

const NOW = new Date("2026-08-08T00:00:00.000Z");

const quest = (over: Partial<ResponseQuestDate> = {}): ResponseQuestDate =>
  ({
    _id: "64d1f0a1b2c3d4e5f6a7b8c9",
    start_date: "2026-08-01T00:00:00.000Z",
    end_date: "2026-08-31T23:59:00.000Z",
    ...over,
  }) as ResponseQuestDate;

describe("questListName", () => {
  it("given a named quest > then the name is shown", () => {
    expect(questListName(quest({ name: "GGQ August 2026" }))).toBe(
      "GGQ August 2026",
    );
  });

  /**
   * Every quest that existed before the name field has none. The column used
   * to print the tail of the Mongo id, which told an operator nothing.
   */
  it("given no name > then it reads as Unnamed", () => {
    expect(questListName(quest())).toBe("Unnamed");
  });

  it("given a whitespace-only name > then it reads as Unnamed", () => {
    expect(questListName(quest({ name: "   " }))).toBe("Unnamed");
  });
});

describe("filterQuestList", () => {
  const august = quest({ _id: "aaa111", name: "GGQ August 2026" });
  const july = quest({
    _id: "bbb222",
    name: "GGQ July 2026",
    start_date: "2026-07-01T00:00:00.000Z",
    end_date: "2026-07-31T23:59:00.000Z",
  });
  const future = quest({
    _id: "ccc333",
    name: "GGQ December 2026",
    start_date: "2026-12-01T00:00:00.000Z",
    end_date: "2026-12-31T23:59:00.000Z",
  });
  const all = [august, july, future];

  it("given no search and no status > then every quest is listed", () => {
    expect(filterQuestList(all, "", "", NOW)).toHaveLength(3);
  });

  it("given a search > then it matches the name, ignoring case", () => {
    expect(filterQuestList(all, "august", "", NOW)).toEqual([august]);
  });

  /** An operator with an id from a log or a support thread can still find it. */
  it("given a search > then it also matches the quest id", () => {
    expect(filterQuestList(all, "bbb222", "", NOW)).toEqual([july]);
  });

  it("given a search matching nothing > then no quests are listed", () => {
    expect(filterQuestList(all, "shopee", "", NOW)).toEqual([]);
  });

  it("given an unnamed quest > then searching Unnamed finds it", () => {
    const nameless = quest({ _id: "ddd444" });
    expect(filterQuestList([...all, nameless], "unnamed", "", NOW)).toEqual([
      nameless,
    ]);
  });

  it("given a status filter > then only quests in that state are listed", () => {
    expect(filterQuestList(all, "", "open", NOW)).toEqual([august]);
    expect(filterQuestList(all, "", "close", NOW)).toEqual([july]);
    expect(filterQuestList(all, "", "scheduled", NOW)).toEqual([future]);
  });

  it("given both a search and a status > then both must match", () => {
    expect(filterQuestList(all, "GGQ", "scheduled", NOW)).toEqual([future]);
  });
});

describe("paginateQuestList", () => {
  const many = Array.from({ length: 45 }, (_, i) =>
    quest({ _id: `id-${i}`, name: `Quest ${i}` }),
  );

  it("given more quests than fit > then the first page holds a full page", () => {
    const result = paginateQuestList(many, 1, 20);

    expect(result.rows).toHaveLength(20);
    expect(result.totalPages).toBe(3);
    expect(result.total).toBe(45);
    expect(result.firstShown).toBe(1);
    expect(result.lastShown).toBe(20);
  });

  it("given the last page > then it holds only the remainder", () => {
    const result = paginateQuestList(many, 3, 20);

    expect(result.rows).toHaveLength(5);
    expect(result.firstShown).toBe(41);
    expect(result.lastShown).toBe(45);
  });

  /**
   * Narrowing a search while sitting on page 4 must not strand an operator on
   * an empty table with their results two pages behind them.
   */
  it("given a page beyond the end > then it clamps to the last page", () => {
    expect(paginateQuestList(many, 99, 20).page).toBe(3);
  });

  it("given a page below the first > then it clamps to page one", () => {
    expect(paginateQuestList(many, 0, 20).page).toBe(1);
    expect(paginateQuestList(many, -5, 20).page).toBe(1);
  });

  it("given no quests at all > then there is still one empty page", () => {
    const result = paginateQuestList([], 1, 20);

    expect(result.rows).toEqual([]);
    expect(result.totalPages).toBe(1);
    expect(result.total).toBe(0);
    expect(result.firstShown).toBe(0);
    expect(result.lastShown).toBe(0);
  });
});
