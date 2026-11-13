import type {
  AdminV2EmailCatalogEvent,
  AdminV2EmailCatalogResponse,
  AdminV2EmailChannel,
  AdminV2EmailSystemEmail,
  AdminV2EmailWords,
  AdminV2EmailWordLocale,
} from "@gogocash/contracts";

/** Board groups on page 79. `security` draws as Safety; `welcome` is the welcome email (#5726 slice 5.6). */
export const CATALOG_GROUPS = [
  { category: "money" as const, title: "Money" },
  { category: "rewards" as const, title: "Rewards" },
  { category: "security" as const, title: "Safety" },
  { category: "welcome" as const, title: "Welcome" },
] as const;

export type CatalogGroupTitle = (typeof CATALOG_GROUPS)[number]["title"];

const CHANNEL_LABEL: Record<AdminV2EmailChannel, string> = {
  email: "Email",
  push: "push",
  line: "LINE",
};

/** "A", "A and B", "A, B and C". */
function joinWords(words: readonly string[]): string {
  if (words.length === 1) return words[0]!;
  if (words.length === 2) return `${words[0]} and ${words[1]}`;
  const last = words[words.length - 1];
  return `${words.slice(0, -1).join(", ")} and ${last}`;
}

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
  return joinWords(labels);
}

/** Members can turn it off, unless the Safety rows force Always sent. */
export function sendRule(alwaysSend: boolean): string {
  return alwaysSend ? "Always sent" : "Members can turn it off";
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

/** The panel's word languages, in the order it draws them (#5723 added Vietnamese). */
export const WORD_LANGUAGES: readonly {
  locale: AdminV2EmailWordLocale;
  heading: string;
}[] = [
  { locale: "en", heading: "English" },
  { locale: "th", heading: "Thai" },
  { locale: "vi", heading: "Vietnamese" },
];

const LANGUAGE_NAME: Record<string, string> = {
  en: "English",
  th: "Thai",
  vi: "Vietnamese",
};

/** True when the server has not added BE-21 words yet (#4262). */
export function wordsMissing(
  event: { words?: AdminV2EmailCatalogEvent["words"] } | null | undefined,
): boolean {
  if (!event?.words) return true;
  return !event.words.en && !event.words.th && !event.words.vi;
}

/**
 * A language's slot still holding English (API says locale "en") — never show
 * that as Thai or Vietnamese. True also when the slot is absent.
 */
export function wordsNotWritten(
  words: Partial<Record<AdminV2EmailWordLocale, AdminV2EmailWords>> | undefined,
  locale: AdminV2EmailWordLocale,
): boolean {
  const slot = words?.[locale];
  if (!slot) return true;
  return slot.locale !== locale;
}

export function englishWords(
  words: Partial<Record<AdminV2EmailWordLocale, AdminV2EmailWords>> | undefined,
): AdminV2EmailWords | null {
  return words?.en ?? null;
}

/**
 * #5723: "Not sent yet" only when the server says no code sends it. A server
 * that has not sent the field claims nothing either way.
 */
export function notSentYet(item: { sent_by_code?: boolean }): boolean {
  return item.sent_by_code === false;
}

/** The panel's "Sent by the server" value; null hides the row. */
export function sentByServerLine(
  sentByCode: boolean | undefined,
): string | null {
  if (sentByCode === true) return "Yes";
  if (sentByCode === false)
    return "Not sent yet. Nothing in the server sends it.";
  return null;
}

/** "Members" or "Admins"; any other value as the server wrote it. */
export function audienceWord(audience: string): string {
  if (audience === "member") return "Members";
  if (audience === "admin") return "Admins";
  return audience;
}

/** "English", "English and Thai", "English, Thai and Vietnamese". */
export function languagesLine(languages: readonly string[]): string {
  if (languages.length === 0) return "No language listed";
  return joinWords(
    languages.map((language) => LANGUAGE_NAME[language] ?? language),
  );
}

/**
 * The system emails the server sent. `null` when it sent no list (an older
 * API), which the page draws as waiting on the server, never as "none".
 */
export function systemEmailsOf(
  catalog: Partial<AdminV2EmailCatalogResponse> | null | undefined,
): AdminV2EmailSystemEmail[] | null {
  const list = catalog?.system_emails;
  return Array.isArray(list) ? list : null;
}

/** Where ops alert emails are routed: tab 78, Alert routing. */
export const ALERT_ROUTING_PATH = "/notifications?tab=ops";

/** The ops alert sentence, with the server's count when it sent one. */
export function opsAlertsLine(count: number | undefined): string {
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1) {
    return "Ops alert emails go to admins.";
  }
  if (count === 1) return "1 kind of ops alert email goes to admins.";
  return `${count} kinds of ops alert email go to admins.`;
}
