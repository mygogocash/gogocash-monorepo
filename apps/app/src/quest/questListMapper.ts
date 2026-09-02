import type { Locale } from "@mobile/i18n/locales";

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
  /** Whole days remaining, floored at zero. */
  daysLeft: number;
};

const MS_PER_DAY = 24 * 60 * 60 * 1000;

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

function prizeTotal(rewards: unknown): { total: number; currency: string } {
  if (!Array.isArray(rewards)) return { total: 0, currency: "THB" };
  let total = 0;
  let currency = "THB";
  for (const reward of rewards) {
    if (!reward || typeof reward !== "object") continue;
    const row = reward as Record<string, unknown>;
    const amount = Number(row.reward);
    if (Number.isFinite(amount)) total += amount;
    const rowCurrency = text(row.currency);
    if (rowCurrency) currency = rowCurrency.toUpperCase();
  }
  return { total, currency };
}

function daysLeft(endDate: unknown, now: Date): number {
  const end = new Date(String(endDate ?? ""));
  if (Number.isNaN(end.getTime())) return 0;
  // Floored at zero: a quest whose end has passed but which the server still
  // calls live is a seam, and "-2 days left" is worse than "ends today".
  return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / MS_PER_DAY));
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
        daysLeft: daysLeft(row.end_date, now),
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
