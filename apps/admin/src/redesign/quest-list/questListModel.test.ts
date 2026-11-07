import { describe, expect, it } from "vitest";

import { formatDateTimeLine } from "../format";

import {
  FIXTURE_ENDED,
  FIXTURE_NOVEMBER,
  FIXTURE_NOW_MS,
  FIXTURE_OCTOBER,
  FIXTURE_SPONSOR,
} from "./questListFixtures";
import {
  enabledTaskCount,
  filterQuestListRows,
  questCardTitle,
  questKindLabel,
  questListName,
  questListStatusWord,
  winnersWords,
  winnersWordsFromState,
} from "./questListModel";

describe("quest list model", () => {
  it("names and kinds a row", () => {
    expect(questListName(FIXTURE_OCTOBER)).toBe("GGC October 2026");
    expect(questKindLabel(FIXTURE_OCTOBER)).toBe("Monthly");
    expect(questKindLabel(FIXTURE_SPONSOR)).toBe("Sponsor");
    expect(enabledTaskCount(FIXTURE_OCTOBER)).toBe(2);
  });

  it("titles a phone card by the name and its start, as the Runs column shows it, so two quests with one name read apart (#5707 review round 1, L4)", () => {
    expect(questCardTitle(FIXTURE_OCTOBER)).toBe(
      `Quest GGC October 2026, starts ${formatDateTimeLine(FIXTURE_OCTOBER.start_date)}`,
    );
    const again = { ...FIXTURE_SPONSOR, name: FIXTURE_OCTOBER.name };
    expect(questCardTitle(again)).not.toBe(questCardTitle(FIXTURE_OCTOBER));
  });

  it("maps Running / Starts later / Ended", () => {
    expect(questListStatusWord(FIXTURE_OCTOBER, FIXTURE_NOW_MS)).toBe(
      "Running",
    );
    expect(questListStatusWord(FIXTURE_NOVEMBER, FIXTURE_NOW_MS)).toBe(
      "Starts later",
    );
    expect(questListStatusWord(FIXTURE_ENDED, FIXTURE_NOW_MS)).toBe("Ended");
  });

  it("filters by search, status and kind", () => {
    const all = [
      FIXTURE_OCTOBER,
      FIXTURE_SPONSOR,
      FIXTURE_NOVEMBER,
      FIXTURE_ENDED,
    ];
    expect(
      filterQuestListRows(all, {
        search: "Partner",
        status: "",
        kind: "",
        nowMs: FIXTURE_NOW_MS,
      }).map((row) => row._id),
    ).toEqual(["q_sponsor_2026"]);
    expect(
      filterQuestListRows(all, {
        search: "",
        status: "running",
        kind: "monthly",
        nowMs: FIXTURE_NOW_MS,
      }).map((row) => row._id),
    ).toEqual(["q_oct_2026"]);
    expect(
      filterQuestListRows(all, {
        search: "",
        status: "running",
        kind: "sponsor",
        nowMs: FIXTURE_NOW_MS,
      }).map((row) => row._id),
    ).toEqual(["q_sponsor_2026"]);
    expect(
      filterQuestListRows(all, {
        search: "zzz",
        status: "",
        kind: "",
        nowMs: FIXTURE_NOW_MS,
      }),
    ).toEqual([]);
  });

  it("maps winners words", () => {
    expect(winnersWordsFromState("not_started", null)).toEqual({
      kind: "label",
      label: "Not started",
      tone: "neutral",
    });
    expect(winnersWordsFromState("running", null)).toEqual({
      kind: "status",
      status: "Not final",
    });
    expect(winnersWordsFromState("paid", null)).toEqual({
      kind: "status",
      status: "Prizes sent",
    });
    const locked = winnersWordsFromState(
      "settling",
      new Date("2026-11-07T02:00:00.000Z"),
    );
    expect(locked.kind).toBe("status");
    if (locked.kind === "status") {
      expect(locked.status).toBe("Locked");
      expect(locked.sub).toMatch(/^until /);
    }
    expect(winnersWords(FIXTURE_OCTOBER, FIXTURE_NOW_MS)).toEqual({
      kind: "status",
      status: "Not final",
    });
    expect(winnersWords(FIXTURE_ENDED, FIXTURE_NOW_MS)).toEqual({
      kind: "status",
      status: "Prizes sent",
    });
  });
});
