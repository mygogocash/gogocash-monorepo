import { describe, expect, it } from "vitest";

import {
  QUEST_LIST_KIND_WORDS,
  QUEST_LIST_STATUS_WORDS,
  parseQuestListKind,
  parseQuestListPageSize,
  parseQuestListStatus,
  questListClearPatch,
  questListKindPatch,
  questListPagePatch,
  questListSizePatch,
  questListStatusPatch,
  questListViewCorrection,
} from "./questListAddress";
import {
  QUEST_LIST_KIND_OPTIONS,
  QUEST_LIST_STATUS_OPTIONS,
} from "./questListModel";

const params = (search: string) => new URLSearchParams(search);

describe("Quest list address words (#5707 S13)", () => {
  it("knows every Status and Kind choice except All", () => {
    expect(QUEST_LIST_STATUS_OPTIONS.map((option) => option.value)).toEqual([
      "",
      ...QUEST_LIST_STATUS_WORDS,
    ]);
    expect(QUEST_LIST_KIND_OPTIONS.map((option) => option.value)).toEqual([
      "",
      ...QUEST_LIST_KIND_WORDS,
    ]);
  });

  it("reads only the fixed Status words, and anything else as All", () => {
    for (const word of QUEST_LIST_STATUS_WORDS) {
      expect(parseQuestListStatus(params(`status=${word}`))).toBe(word);
    }
    expect(parseQuestListStatus(params("status=Running"))).toBe("");
    expect(parseQuestListStatus(params("status=open"))).toBe("");
    expect(parseQuestListStatus(params(""))).toBe("");
  });

  it("reads only the fixed Kind words, and anything else as All", () => {
    for (const word of QUEST_LIST_KIND_WORDS) {
      expect(parseQuestListKind(params(`kind=${word}`))).toBe(word);
    }
    expect(parseQuestListKind(params("kind=ggq"))).toBe("");
    expect(parseQuestListKind(params(""))).toBe("");
  });

  it("reads Show as 10, 25 or 50 and anything else as 25", () => {
    expect(parseQuestListPageSize(params("size=10"))).toBe(10);
    expect(parseQuestListPageSize(params("size=50"))).toBe(50);
    expect(parseQuestListPageSize(params("size=15"))).toBe(25);
    expect(parseQuestListPageSize(params("size=010"))).toBe(25);
    expect(parseQuestListPageSize(params(""))).toBe(25);
  });

  it("writes the choices as patches that go back to page 1", () => {
    expect(questListStatusPatch("ended")).toEqual({
      status: "ended",
      page: null,
    });
    expect(questListStatusPatch("")).toEqual({ status: null, page: null });
    expect(questListStatusPatch("shopee")).toEqual({
      status: null,
      page: null,
    });
    expect(questListKindPatch("sponsor")).toEqual({
      kind: "sponsor",
      page: null,
    });
    expect(questListKindPatch("")).toEqual({ kind: null, page: null });
    expect(questListSizePatch(10)).toEqual({ size: 10, page: null });
    expect(questListSizePatch(25)).toEqual({ size: null, page: null });
    expect(questListSizePatch(15)).toEqual({ size: null, page: null });
    expect(questListClearPatch()).toEqual({
      status: null,
      kind: null,
      page: null,
    });
  });

  it("omits page 1", () => {
    expect(questListPagePatch(1)).toEqual({ page: null });
    expect(questListPagePatch(3)).toEqual({ page: 3 });
  });

  it("corrects only the keys this page would write differently", () => {
    expect(
      questListViewCorrection(
        params("status=running&kind=monthly&size=10&page=2"),
      ),
    ).toEqual({});
    expect(questListViewCorrection(params("page=abc&kept=1"))).toEqual({});
    expect(
      questListViewCorrection(params("status=all&kind=Sponsor&size=25")),
    ).toEqual({ status: null, kind: null, size: null });
    expect(questListViewCorrection(params("size=15"))).toEqual({
      size: null,
    });
  });
});
