import { deriveQuestStatus } from "@/lib/questStatus";
import type { ResponseQuestDate } from "@/types/quest";

import { toBangkokDateTimeInput } from "./questDateTime";
import { defaultQuestName } from "./questDefaultName";

/** One screen of quests. Only this module pages the list. */
const QUEST_LIST_PAGE_SIZE = 20;

/** What a quest with no stored name and no derivable month is called. */
export const QUEST_LIST_UNNAMED_LABEL = "Unnamed";

export type QuestListStatusFilter = "" | "open" | "scheduled" | "close";

/**
 * The name to print in the Campaign column.
 *
 * Same rule as the editor: a stored name wins; otherwise suggest
 * "GGQ <month> <year>" from the Bangkok start date. Only fall back to
 * Unnamed when there is no month to read. Pre-name-field quests therefore
 * match what the operator already sees in the form.
 */
export function questListName(quest: ResponseQuestDate): string {
  const stored = quest.name?.trim();
  if (stored) return stored;
  return (
    defaultQuestName(toBangkokDateTimeInput(quest.start_date)) ||
    QUEST_LIST_UNNAMED_LABEL
  );
}

/**
 * Search matches the name and the id, so an operator who has a quest id from
 * a log or a support thread can still find the row. Unnamed quests are
 * deliberately findable by typing "unnamed" even when the column shows the
 * GGQ suggestion.
 */
function matchesSearch(quest: ResponseQuestDate, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  const storedEmpty = !quest.name?.trim();
  return (
    questListName(quest).toLowerCase().includes(needle) ||
    quest._id.toLowerCase().includes(needle) ||
    (storedEmpty && needle === QUEST_LIST_UNNAMED_LABEL.toLowerCase())
  );
}

export function filterQuestList(
  quests: readonly ResponseQuestDate[],
  search: string,
  status: QuestListStatusFilter,
  now = new Date(),
): ResponseQuestDate[] {
  return quests.filter((quest) => {
    if (!matchesSearch(quest, search)) return false;
    if (!status) return true;
    return deriveQuestStatus(quest.start_date, quest.end_date, now) === status;
  });
}

export type QuestListPage = {
  rows: ResponseQuestDate[];
  page: number;
  totalPages: number;
  total: number;
  /** 1-based index of the first row shown, for "Showing X to Y of Z". */
  firstShown: number;
  lastShown: number;
};

/**
 * Slice one page out of the filtered list.
 *
 * `page` is clamped rather than trusted: narrowing a search while sitting on
 * page 4 would otherwise leave an operator staring at an empty table with no
 * hint that their results are two pages back.
 */
export function paginateQuestList(
  filtered: readonly ResponseQuestDate[],
  page: number,
  pageSize = QUEST_LIST_PAGE_SIZE,
): QuestListPage {
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, Math.trunc(page) || 1), totalPages);
  const start = (safePage - 1) * pageSize;
  const rows = filtered.slice(start, start + pageSize);

  return {
    rows,
    page: safePage,
    totalPages,
    total,
    firstShown: total === 0 ? 0 : start + 1,
    lastShown: start + rows.length,
  };
}
