import type { Locale } from "@mobile/i18n/locales";
import type { QuestResourceStatus } from "@mobile/quest/questRankResource";

/**
 * The quest list screen.
 *
 * Until sponsor quests existed there was nothing to list: the Quest tab asked
 * for THE quest and the server picked the only one. With more than one live at
 * a time the tab opens a list of cards instead — unless exactly one is running,
 * in which case it still opens straight into that quest, as today.
 *
 * The payload is the public quest projection with tasks stripped, so this reads
 * the SAME field names the quest screen already reads rather than a second
 * shape invented for the list.
 */
export const questListEndpoint = "/point/quests-live";

export type QuestListCard = {
  questId: string;
  kind: "ggq" | "sponsor";
  /** Card art, falling back to the hero banner for quests without any. */
  bannerUri?: string;
  description?: string;
  /** Every prize added up, in whole baht. Zero when the table is empty. */
  prizeTotal: number;
  currency: string;
  /** The quest window in words, e.g. "16 Aug \u2013 15 Sep". Empty when unparseable. */
  windowLabel: string;
  /** How far through the window we are, 0 to 1. Drives the bar and its dot. */
  windowProgress: number;
};

/**
 * Month names are en-US on both locales, the same limitation the quest history
 * picker already carries and documents: `tc()` translates from a static English
 * catalog and cannot key on a value computed at runtime, so a Thai month name
 * here would fall through untranslated anyway.
 */
const MONTH_SHORT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  timeZone: "UTC",
});

const EN_DASH = "\u2013";

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/**
 * The locale's value, falling back to the other language.
 *
 * A missing translation should cost the customer a language, not the whole
 * card: a row with no picture reads as broken, and one with no words reads as
 * unfinished.
 */
function localized(
  row: Record<string, unknown>,
  base: string,
  locale: Locale,
): string | undefined {
  const preferred = locale === "th" ? "th" : "en";
  const other = preferred === "th" ? "en" : "th";
  return text(row[`${base}_${preferred}`]) ?? text(row[`${base}_${other}`]);
}

/** Every prize is in baht today. Operator call 2026-09-02. */
const QUEST_PRIZE_CURRENCY = "THB";

/**
 * The prize table added up, in baht.
 *
 * Rows in another currency are DROPPED rather than added in. The card prints
 * one number under one symbol, so mixing currencies would produce a figure
 * that is not money in any of them — worse than a total that is short. Nothing
 * mixes today; this is the behaviour if anything ever does.
 *
 * A row with no currency counts: baht is the default everywhere else in the
 * quest payload, and historical rows predate the field.
 */
function prizeTotal(rewards: unknown): { total: number; currency: string } {
  if (!Array.isArray(rewards)) {
    return { total: 0, currency: QUEST_PRIZE_CURRENCY };
  }
  let total = 0;
  for (const reward of rewards) {
    if (!reward || typeof reward !== "object") continue;
    const row = reward as Record<string, unknown>;
    const rowCurrency = text(row.currency)?.toUpperCase();
    if (rowCurrency && rowCurrency !== QUEST_PRIZE_CURRENCY) continue;
    const amount = Number(row.reward);
    if (Number.isFinite(amount)) total += amount;
  }
  return { total, currency: QUEST_PRIZE_CURRENCY };
}

function parseDate(value: unknown): Date | null {
  const date = new Date(String(value ?? ""));
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * "2\u201312 Sep" inside one month, "16 Aug \u2013 15 Sep" across two, and
 * "28 Dec 2025 \u2013 3 Jan 2026" across two years.
 *
 * Empty string when either side is unparseable. Half a range is worse than
 * none \u2014 "16 Aug \u2013 Invalid Date" is a bug printed on the card.
 */
function windowLabel(start: Date | null, end: Date | null): string {
  if (!start || !end) return "";

  const startDay = start.getUTCDate();
  const endDay = end.getUTCDate();
  const startMonth = MONTH_SHORT.format(start);
  const endMonth = MONTH_SHORT.format(end);
  const startYear = start.getUTCFullYear();
  const endYear = end.getUTCFullYear();

  if (startYear !== endYear) {
    return `${startDay} ${startMonth} ${startYear} ${EN_DASH} ${endDay} ${endMonth} ${endYear}`;
  }
  if (startMonth === endMonth) {
    return `${startDay}${EN_DASH}${endDay} ${startMonth}`;
  }
  return `${startDay} ${startMonth} ${EN_DASH} ${endDay} ${endMonth}`;
}

/**
 * How far through its own window a quest is, clamped to 0..1.
 *
 * Clamped at both ends deliberately. A quest the server still calls live a beat
 * after its end instant would otherwise draw a bar past the end of its own
 * track, and one that has not opened yet would draw a negative one.
 */
function windowProgress(
  start: Date | null,
  end: Date | null,
  now: Date,
): number {
  if (!start || !end) return 0;
  const span = end.getTime() - start.getTime();
  // A zero-length window is over the instant it opens; dividing by it is not.
  if (span <= 0) return 1;
  const ratio = (now.getTime() - start.getTime()) / span;
  return Math.min(1, Math.max(0, ratio));
}

/**
 * One card per live quest, in the order the server sent them.
 *
 * Deliberately NOT re-sorted here. The server already orders the list — GGQ
 * first, sponsor quests newest first — and that order is stable by
 * construction so a card cannot move out from under a thumb between two
 * identical responses. Sorting again here would fight it.
 */
export function mapQuestListCards(
  payload: unknown,
  locale: Locale,
  now: Date,
): QuestListCard[] {
  if (!Array.isArray(payload)) return [];
  return payload.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    const questId = text(row._id);
    // A card with no quest to open is a tap that goes nowhere.
    if (!questId) return [];
    const { total, currency } = prizeTotal(row.rewards);
    const start = parseDate(row.start_date);
    const end = parseDate(row.end_date);
    const bannerUri =
      localized(row, "card_banner", locale) ?? localized(row, "banner", locale);
    const description = localized(row, "description", locale);
    return [
      {
        questId,
        kind:
          row.quest_type === "sponsor"
            ? ("sponsor" as const)
            : ("ggq" as const),
        ...(bannerUri ? { bannerUri } : {}),
        ...(description ? { description } : {}),
        prizeTotal: total,
        currency,
        windowLabel: windowLabel(start, end),
        windowProgress: windowProgress(start, end, now),
      },
    ];
  });
}

/** What the Quest tab should show for a given set of live quests. */
export type QuestTabDestination =
  { kind: "list" } | { kind: "quest"; questId: string } | { kind: "empty" };

/**
 * With one quest running the tab opens straight into it, exactly as today —
 * the operator's own call, and the same rule the August chooser design landed
 * on independently.
 *
 * A list of one card is honest but adds a tap to the screen everyone opens,
 * every day, for the eleven months a year when only the monthly campaign is
 * live. The list earns its place only when there is a choice to make.
 */
export function questTabDestination(
  cards: readonly QuestListCard[],
): QuestTabDestination {
  if (cards.length === 0) return { kind: "empty" };
  if (cards.length === 1) return { kind: "quest", questId: cards[0].questId };
  return { kind: "list" };
}

/**
 * What the Quest tab should paint, including while it is still asking.
 *
 * Separate from `questTabDestination` because that answers a question about
 * QUESTS, and this one also has to answer for the moment before any answer
 * exists. The tab used to mount the single-quest page immediately and swap to
 * the chooser when the list arrived, which flashed the wrong screen for a beat
 * every time two quests were live.
 *
 * The live app is the reference for correct here:
 *
 * - Loading waits. It is the only state that can paint the wrong screen, and a
 *   beat of the tab's own loading state is not a different screen.
 * - A design build, a failed request or a signed-out reader opens the quest
 *   page, exactly as before. None of those is a reason to replace the screen
 *   people open every day.
 * - Nothing live also opens the quest page. The operator's rule is that
 *   GoGoQuest always runs, so it should not happen; if it ever does, the quest
 *   page already owns an honest empty state and inventing a second one here
 *   would be a screen nobody has designed.
 */
export type QuestTabView =
  { kind: "loading" } | { kind: "list" } | { kind: "quest"; questId?: string };

export function questTabView(
  status: QuestResourceStatus,
  cards: readonly QuestListCard[],
): QuestTabView {
  if (status === "loading") return { kind: "loading" };
  if (status !== "ready") return { kind: "quest" };
  const destination = questTabDestination(cards);
  if (destination.kind === "list") return { kind: "list" };
  if (destination.kind === "quest") {
    return { kind: "quest", questId: destination.questId };
  }
  return { kind: "quest" };
}
