import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  ADMIN_V2_EMAIL_SKIP_REASONS,
  bangkokDayKey,
  type AdminV2EmailCatalogEvent,
  type AdminV2EmailCountChannel,
  type AdminV2EmailCountFailure,
  type AdminV2EmailCountSkip,
  type AdminV2EmailCountsLedger,
  type AdminV2EmailCountsResponse,
  type AdminV2EmailSkipReason,
} from "@gogocash/contracts";

import { alertTitle } from "../alert-routing/alertRoutingModel";

/**
 * #5723 (email slice 2.3): the 30-day counts as the page draws them, one
 * table row per message. Read from `GET /admin/emails/counts`; nothing here
 * adds a number the server did not send.
 */

/** One message on one channel. A channel the message does not use has none. */
export type CountCell = {
  sent: number;
  failed: number;
  failedByKind: readonly AdminV2EmailCountFailure[];
  noOutcome: number;
  lastSentAt: string | null;
  /**
   * #5813: sends skipped, by reason, in the server's order (most first). Empty
   * when none were, and when the server does not count skips: the page asks
   * the response's `skips_recorded` before it says anything about skips.
   */
  skippedByReason: readonly AdminV2EmailCountSkip[];
};

export type CountTableRow = {
  /** `member:withdrawal.paid`, `ops:ops.daily.report`. */
  id: string;
  ledger: AdminV2EmailCountsLedger;
  key: string;
  title: string;
  cells: Partial<Record<AdminV2EmailCountChannel, CountCell>>;
  /** The newest send by email, push or LINE; null when none in the window. */
  lastSent: { at: string; channel: AdminV2EmailCountChannel } | null;
};

export type CountTable = {
  rows: CountTableRow[];
  /** Ops alert kinds that sent nothing in the window, left off the table. */
  quietOpsKinds: number;
};

/** The channels a send goes out on; `in_app` is the Activity row. */
const OUTBOUND: ReadonlySet<AdminV2EmailCountChannel> = new Set([
  "email",
  "push",
  "line",
]);
const CHANNELS: ReadonlySet<string> = new Set(ADMIN_V2_EMAIL_COUNT_CHANNELS);

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function isoOrNull(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value))
    ? value
    : null;
}

function failures(value: unknown): AdminV2EmailCountFailure[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is AdminV2EmailCountFailure =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { kind?: unknown }).kind === "string",
    )
    .map((entry) => ({ kind: entry.kind, count: count(entry.count) }))
    .filter((entry) => entry.count > 0);
}

/**
 * The server's skip entries, each with a reason and a positive whole count.
 * An entry that is broken is dropped; a reason this page has no words for is
 * kept, since a newer server may count one. Never re-sorted: the server's
 * order is the contract's (most first, then by reason).
 */
function skips(value: unknown): AdminV2EmailCountSkip[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (entry): entry is AdminV2EmailCountSkip =>
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { reason?: unknown }).reason === "string",
    )
    .map((entry) => ({ reason: entry.reason, count: count(entry.count) }))
    .filter((entry) => entry.count > 0);
}

/** A skip is not a send, but it is not quiet: an alert with skips stays in the table. */
function active(cell: CountCell): boolean {
  return (
    cell.sent + cell.failed + cell.noOutcome > 0 ||
    cell.skippedByReason.length > 0
  );
}

/**
 * The server's rows as one table row per message, in the order it sends
 * them (catalog order, member messages first). A member message is named by
 * its catalog label, an ops alert by "Ops alert: " and its Alert routing
 * title, since several share a member message's name ("Withdrawal
 * requested" is both). Ops alert kinds
 * with nothing in the window are left off and counted in `quietOpsKinds`, so
 * 37 rows of zeros do not bury the member messages. Rows with an unknown
 * ledger or channel are skipped, never drawn under a guessed name.
 */
export function countTable(
  counts: Pick<AdminV2EmailCountsResponse, "rows"> | undefined,
  events: readonly Pick<AdminV2EmailCatalogEvent, "key" | "label">[],
): CountTable {
  const labels = new Map(events.map((event) => [event.key, event.label]));
  const byId = new Map<string, CountTableRow>();
  for (const raw of Array.isArray(counts?.rows) ? counts.rows : []) {
    const ledger = raw?.ledger;
    const channel = raw?.channel;
    const key = raw?.event_key;
    if (ledger !== "member" && ledger !== "ops") continue;
    if (typeof key !== "string" || !key) continue;
    if (typeof channel !== "string" || !CHANNELS.has(channel)) continue;
    const id = `${ledger}:${key}`;
    const row = byId.get(id) ?? {
      id,
      ledger,
      key,
      title:
        ledger === "ops"
          ? `Ops alert: ${alertTitle(key)}`
          : (labels.get(key) ?? key),
      cells: {},
      lastSent: null,
    };
    const cell: CountCell = {
      sent: count(raw.sent),
      failed: count(raw.failed),
      failedByKind: failures(raw.failed_by_kind),
      noOutcome: count(raw.no_outcome),
      lastSentAt: isoOrNull(raw.last_sent_at),
      skippedByReason: skips(raw.skipped_by_reason),
    };
    row.cells[channel as AdminV2EmailCountChannel] = cell;
    if (
      OUTBOUND.has(channel as AdminV2EmailCountChannel) &&
      cell.lastSentAt !== null &&
      (row.lastSent === null ||
        Date.parse(cell.lastSentAt) > Date.parse(row.lastSent.at))
    ) {
      row.lastSent = {
        at: cell.lastSentAt,
        channel: channel as AdminV2EmailCountChannel,
      };
    }
    byId.set(id, row);
  }

  const rows: CountTableRow[] = [];
  let quietOpsKinds = 0;
  for (const row of byId.values()) {
    const quiet = Object.values(row.cells).every((cell) => !active(cell));
    if (row.ledger === "ops" && quiet) {
      quietOpsKinds += 1;
      continue;
    }
    rows.push(row);
  }
  return { rows, quietOpsKinds };
}

/** Why sends failed, in plain words (the ledger's `provider_error_kind`). */
const KIND_WORDS: Readonly<Record<string, string>> = {
  rate_limited: "rate limited",
  quota_exceeded: "over the sending quota",
  provider_error: "provider error",
  network: "no answer from the provider",
  rejected: "refused by the provider",
  not_configured: "email not set up",
  no_message_id: "no message id back",
  internal: "failed on our side",
  unknown: "reason not recorded",
};

export function failureKindWord(kind: string): string {
  return KIND_WORDS[kind] ?? kind.replace(/_/g, " ");
}

const numberFormat = new Intl.NumberFormat("en-US");

export function countWord(value: number): string {
  return numberFormat.format(value);
}

/**
 * #5813: why a send was skipped, in plain words that follow a number ("1,204
 * opted out"). Typed on the contract's list, so a reason added there does not
 * compile here until it has its words.
 */
const SKIP_REASON_WORDS: Readonly<Record<AdminV2EmailSkipReason, string>> = {
  opted_out: "opted out",
  no_verified_email: "no verified email",
  unknown_user: "unknown member",
  undeliverable: "address marked undeliverable",
  duplicate: "a repeat of a send",
  not_in_rollout: "not in the push rollout",
  no_line_account: "no LINE account linked",
  channel_off: "channel switched off",
  not_configured: "no ops mailbox set",
};

/** A reason in words; one this page does not know, by its own name. */
export function skipReasonWord(reason: string): string {
  return Object.prototype.hasOwnProperty.call(SKIP_REASON_WORDS, reason)
    ? SKIP_REASON_WORDS[reason as AdminV2EmailSkipReason]
    : reason.replace(/_/g, " ");
}

/** The lines one channel cell draws: sent, then failed, no outcome and skipped when any. */
export function cellWords(cell: CountCell): {
  sent: string;
  failed: string | null;
  noOutcome: string | null;
  skipped: string | null;
} {
  const kinds = cell.failedByKind
    .map((entry) => `${countWord(entry.count)} ${failureKindWord(entry.kind)}`)
    .join(", ");
  const skippedTotal = cell.skippedByReason.reduce(
    (total, entry) => total + entry.count,
    0,
  );
  const reasons = cell.skippedByReason
    .map((entry) => `${countWord(entry.count)} ${skipReasonWord(entry.reason)}`)
    .join(", ");
  return {
    sent: `${countWord(cell.sent)} sent`,
    failed:
      cell.failed > 0
        ? `${countWord(cell.failed)} failed${kinds ? `: ${kinds}` : ""}`
        : null,
    noOutcome:
      cell.noOutcome > 0
        ? `${countWord(cell.noOutcome)} with no outcome yet`
        : null,
    skipped:
      skippedTotal > 0
        ? `${countWord(skippedTotal)} skipped: ${reasons}`
        : null,
  };
}

export const CHANNEL_WORDS: Readonly<Record<AdminV2EmailCountChannel, string>> =
  {
    email: "Email",
    push: "Push",
    line: "LINE",
    in_app: "In app",
  };

/**
 * The window, from the server's own `from`, on the Bangkok clock: "From
 * 09/10/2026 to now, Bangkok time." Never the viewer's zone, so Los Angeles
 * reads the same first day as Bangkok.
 */
export function windowWords(
  window: Partial<AdminV2EmailCountsResponse["window"]> | undefined,
): string {
  const from =
    typeof window?.from === "string" ? Date.parse(window.from) : Number.NaN;
  const day = Number.isFinite(from)
    ? bangkokDayKey(from, { format: "DD/MM/YYYY" })
    : null;
  return day
    ? `The last 30 days: from ${day} to now, Bangkok time.`
    : "The last 30 days, Bangkok time.";
}

/**
 * Why a send is skipped, as the greyed preview draws it while the server does
 * not count skips yet (#5813): each reason of the contract's list, capitalised,
 * in its order.
 */
export const SKIP_REASONS: readonly string[] = ADMIN_V2_EMAIL_SKIP_REASONS.map(
  (reason) =>
    SKIP_REASON_WORDS[reason].charAt(0).toUpperCase() +
    SKIP_REASON_WORDS[reason].slice(1),
);

const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The one line under the table that says how far back the counted skips reach,
 * or null when there is nothing to add (#5813). The server's `skips_since` is
 * the first day with a counted skip, not the day counting began, so the page
 * says only since when skips are counted ("Skips counted since 02/11/2026,
 * Bangkok time.") and never that the days before had none: it cannot know
 * (#6111 review). The day is the server's own Bangkok date (`YYYY-MM-DD`),
 * written as DD/MM/YYYY without a `Date`, so no viewer zone can move it.
 *
 * Null while the server does not count skips (the waiting preview speaks
 * then), when the first counted skip is on the window's first Bangkok day or
 * earlier, and when the server sent no day or one that is not a day: nothing
 * is claimed that the server did not say.
 */
export function skipsNote(
  counts:
    | (Pick<AdminV2EmailCountsResponse, "skips_recorded"> &
        Partial<Pick<AdminV2EmailCountsResponse, "skips_since" | "window">>)
    | undefined,
): string | null {
  if (!counts || counts.skips_recorded !== true) return null;
  const since = counts.skips_since;
  if (since === null)
    return "No skipped sends have been counted in these 30 days.";
  if (typeof since !== "string" || !DAY_KEY.test(since)) return null;
  const from =
    typeof counts.window?.from === "string"
      ? Date.parse(counts.window.from)
      : Number.NaN;
  const firstDay = Number.isFinite(from) ? bangkokDayKey(from) : null;
  if (firstDay !== null && since <= firstDay) return null;
  const [year, month, day] = since.split("-");
  return `Skips counted since ${day}/${month}/${year}, Bangkok time.`;
}
