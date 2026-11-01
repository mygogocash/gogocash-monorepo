import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailCategory,
  AdminV2EmailChannel,
  AdminV2EmailWords,
  AdminV2EmailWordLocale,
} from "@gogocash/contracts";

/** Board groups on page 79. `security` draws as Safety. */
export const CATALOG_GROUPS = [
  { category: "money" as const, title: "Money" },
  { category: "rewards" as const, title: "Rewards" },
  { category: "security" as const, title: "Safety" },
] as const;

export type CatalogGroupTitle = (typeof CATALOG_GROUPS)[number]["title"];

const CHANNEL_LABEL: Record<AdminV2EmailChannel, string> = {
  email: "Email",
  push: "push",
  line: "LINE",
};

/**
 * "Email and LINE" / "Email, push and LINE" — sentence case, channels in the
 * order the server sent them.
 */
export function channelLine(
  channels: readonly AdminV2EmailChannel[] | readonly string[],
): string {
  const labels = channels.map((channel) => {
    if (channel === "email" || channel === "push" || channel === "line") {
      return CHANNEL_LABEL[channel];
    }
    return channel;
  });
  if (labels.length === 0) return "No channel";
  if (labels.length === 1) return labels[0]!;
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  const last = labels[labels.length - 1];
  return `${labels.slice(0, -1).join(", ")} and ${last}`;
}

/** Members can turn it off, unless the Safety rows force Always sent. */
export function sendRule(alwaysSend: boolean): string {
  return alwaysSend ? "Always sent" : "Members can turn it off";
}

export function groupTitle(category: AdminV2EmailCategory | string): string {
  if (category === "money") return "Money";
  if (category === "rewards") return "Rewards";
  if (category === "security") return "Safety";
  return category;
}

/** Events in the board's Money → Rewards → Safety order, server order inside. */
export function groupEvents(
  events: readonly AdminV2EmailCatalogEvent[],
): { title: CatalogGroupTitle; events: AdminV2EmailCatalogEvent[] }[] {
  return CATALOG_GROUPS.map((group) => ({
    title: group.title,
    events: events.filter((event) => event.category === group.category),
  })).filter((group) => group.events.length > 0);
}

/** True when the server has not added BE-21 words yet (#4262). */
export function wordsMissing(
  event: { words?: AdminV2EmailCatalogEvent["words"] } | null | undefined,
): boolean {
  if (!event?.words) return true;
  return !event.words.en && !event.words.th;
}

/**
 * Thai slot still holding English (API says locale "en") — never show that as
 * Thai. True also when the Thai slot is absent.
 */
export function thaiNotWritten(
  words: Partial<Record<AdminV2EmailWordLocale, AdminV2EmailWords>> | undefined,
): boolean {
  const th = words?.th;
  if (!th) return true;
  return th.locale !== "th";
}

export function englishWords(
  words: Partial<Record<AdminV2EmailWordLocale, AdminV2EmailWords>> | undefined,
): AdminV2EmailWords | null {
  return words?.en ?? null;
}
