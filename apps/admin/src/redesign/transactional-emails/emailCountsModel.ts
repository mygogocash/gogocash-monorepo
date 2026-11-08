import {
  ADMIN_V2_EMAIL_COUNT_CHANNELS,
  bangkokDayKey,
  type AdminV2EmailCatalogEvent,
  type AdminV2EmailCountChannel,
  type AdminV2EmailCountFailure,
  type AdminV2EmailCountsLedger,
  type AdminV2EmailCountsResponse,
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

function active(cell: CountCell): boolean {
  return cell.sent + cell.failed + cell.noOutcome > 0;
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

/** The lines one channel cell draws: sent, then failed and no outcome when any. */
export function cellWords(cell: CountCell): {
  sent: string;
  failed: string | null;
  noOutcome: string | null;
} {
  const kinds = cell.failedByKind
    .map((entry) => `${countWord(entry.count)} ${failureKindWord(entry.kind)}`)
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

/** Why a send is skipped today, with no ledger row (#5813). */
export const SKIP_REASONS = [
  "Opted out",
  "No verified email",
  "Unknown member",
  "A repeat of a send",
  "No ops mailbox set",
] as const;
