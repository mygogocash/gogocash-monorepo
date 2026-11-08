/**
 * Page 22 · Refresh from partner (#4207): the words and numbers the boards
 * draw from the server's Involve preview and apply answers. Pure: no React,
 * no requests. Money stays the server's exact decimal strings; only counts
 * are added up here.
 */
import type {
  CountAndCommission,
  MoneyAmounts,
  PartnerRefreshResult,
  PartnerRefreshSummary,
} from "@/lib/api/moneyOperationsApi";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isSuperadminApiRole, meetsApiRoleFloor } from "@/lib/rbac/roles";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { FormFieldOption } from "../ui/FormField";
import type { StatusTone } from "../ui/statusTones";
import type { IdsRereadResult } from "./refreshApi";

/** Decision 1 (27 Oct): Involve Asia only for now. */
export const PARTNER_NAME = "Involve Asia";
export const PARTNER_OPTIONS: readonly FormFieldOption[] = [
  { value: "involve", label: PARTNER_NAME },
];

/** "Refresh these conversion IDs": the server's batch limit (#5211). */
export const MAX_REREAD_IDS = 20;

/** The switch as the preview names it, when the switch read does not. */
export const RECONCILIATION_SWITCH = "Involve reconciliation";

/**
 * Why a re-read is off: the switch read's own words, or the page's. Apply and
 * the IDs box give the same reason, because one switch stops every partner
 * re-read (founder, 2 Nov).
 */
export function switchOffReason(whenOff: string): string {
  return whenOff || `${RECONCILIATION_SWITCH} is switched off on this server.`;
}

/** The server's confirm DTO: 10 to 500 characters. */
const REASON_MIN = 10;
const REASON_MAX = 500;

/** How far back the month box reaches. */
const MONTH_CHOICES = 24;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const COHORT = /^(\d{4})-(0[1-9]|1[0-2])$/;

const COUNT = new Intl.NumberFormat("en-US");

/** "18,417". */
export function countWords(value: number): string {
  return COUNT.format(value);
}

/**
 * The server's own month, "2026-11". It refuses a month after its own and
 * reads the clock in UTC, so the newest choice follows UTC, not Bangkok.
 */
export function utcMonth(now: Date): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "October 2026"; anything that is not a month comes back as it came. */
export function monthWords(cohort: string): string {
  const match = COHORT.exec(cohort);
  if (!match) return cohort;
  return `${MONTH_NAMES[Number(match[2]) - 1]} ${match[1]}`;
}

/** The month box: 24 months, newest (the server's own month) first. */
export function monthOptions(now: Date): FormFieldOption[] {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return Array.from({ length: MONTH_CHOICES }, (_, back) => {
    const at = new Date(Date.UTC(year, month - back, 1));
    const value = utcMonth(at);
    return { value, label: monthWords(value) };
  });
}

/** A plain decimal string: its whole part, then up to 2 decimals kept. */
const TO_SATANG = /^(-?\d+)(\.\d{1,2})?\d*$/;

/**
 * "14880.405" > "14880.40": cut to 2 decimals as text, never rounded (#3106
 * owner call 3). The server keeps fractional satang on purpose, so this is
 * string work only; nothing becomes a float. A cut to zero drops its minus,
 * so it never prints "-0.00". Anything else comes back as it came, and
 * `formatMoney` prints it as the empty mark.
 */
function cutToSatang(amount: string): string {
  const cut = amount.trim().replace(TO_SATANG, "$1$2");
  return /^-0(?:\.0*)?$/.test(cut) ? cut.slice(1) : cut;
}

/** The server's key for an amount that came with no currency (#5211 round 2). */
const NO_CURRENCY = "unknown";

/**
 * "1,920.00 THB · 7.50 USD": each currency as it came, cut, never summed. An
 * amount that came with no currency prints with no code, never as THB or as
 * "unknown" (#5211 round 2 review L4).
 */
export function moneyWords(amounts: MoneyAmounts | undefined): string {
  const entries = Object.entries(amounts ?? {});
  if (entries.length === 0) return EMPTY_VALUE;
  return entries
    .map(([currency, amount]) =>
      formatMoney(
        cutToSatang(amount),
        currency === NO_CURRENCY ? "" : currency,
      ).trimEnd(),
    )
    .join(" · ");
}

/** "not known for 2": rows whose commission the server could not read (#5211 round 2). */
export function unknownWords(count: number): string {
  return `not known for ${countWords(count)}`;
}

/**
 * A status's commission: each currency as `moneyWords` gives it, and (#5211
 * round 2 review M1) how many rows' commission the server could not read:
 * "588.20 THB; not known for 2", or "Not known for 1" when no amount is
 * known. An unknown amount is never drawn as 0 or a guess.
 */
function commissionWords(total: CountAndCommission): string {
  const known = moneyWords(total.payout_by_currency);
  const unknown = total.payout_unknown ?? 0;
  if (unknown <= 0) return known;
  if (known !== EMPTY_VALUE) return `${known}; ${unknownWords(unknown)}`;
  const words = unknownWords(unknown);
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const STATUS_WORDS: Record<string, { label: string; tone: StatusTone }> = {
  new: { label: "New", tone: "info" },
  pending: { label: "Pending", tone: "warning" },
  approved: { label: "Approved", tone: "positive" },
  rejected: { label: "Rejected", tone: "danger" },
  reversed: { label: "Reversed", tone: "danger" },
  cancelled: { label: "Cancelled", tone: "danger" },
  declined: { label: "Declined", tone: "danger" },
};

/** A stored or partner status as a pill: its words and tone. */
export function statusWords(status: string): {
  label: string;
  tone: StatusTone;
} {
  const key = status.trim().toLowerCase();
  if (key === "") return { label: "No status", tone: "neutral" };
  // #5211 round 2 review L3: own keys only, so a word such as "constructor"
  // or "__proto__" gets its own words, never an empty pill.
  const known = Object.hasOwn(STATUS_WORDS, key) ? STATUS_WORDS[key] : null;
  if (known) return known;
  const words = key.replace(/_/g, " ").trim() || key;
  return {
    label: words.charAt(0).toUpperCase() + words.slice(1),
    tone: "neutral",
  };
}

export type ChangeRow = {
  key: string;
  from: string;
  /**
   * Null for rows not stored yet when the server does not say their status:
   * a server before #5211 PR 3.
   */
  to: string | null;
  /**
   * #5211 round 2 review L1: words under a row not stored yet that has a
   * status: it is Involve's, before our checks, which may still hold the row.
   */
  toNote?: string;
  count: number;
  /** Null when the server does not send it: drawn "Waiting on the server". */
  money: string | null;
};

const NEW_STATUS_NOTE = "Involve's status, before our checks";

/**
 * The changes table: one row per "from→to" the server counted, then the rows
 * GoGoCash has never stored, one per status Involve gives them, each with its
 * commission, in the server's order (#5211). A server before #5211 PR 3 sends
 * neither their status nor their commission: they are then one row, its
 * commission drawn greyed, "Waiting on the server", never 0 or a guess.
 */
export function changeRows(summary: PartnerRefreshSummary): ChangeRow[] {
  const rows: ChangeRow[] = Object.entries(summary.transitions).map(
    ([key, value]) => {
      const [from, to] = key.split("→");
      return {
        key,
        from: from ?? key,
        to: to ?? null,
        count: value.count,
        money: moneyWords(value.payout_by_currency),
      };
    },
  );
  const byStatus = summary.new_rows_by_status;
  if (byStatus) {
    for (const [status, value] of Object.entries(byStatus)) {
      rows.push({
        key: `new:${status}`,
        from: "new",
        to: status,
        toNote: NEW_STATUS_NOTE,
        count: value.count,
        money: commissionWords(value),
      });
    }
  } else if (summary.new_rows > 0) {
    rows.push({
      key: "new",
      from: "new",
      to: null,
      count: summary.new_rows,
      money: null,
    });
  }
  return rows;
}

function transitionTotal(summary: PartnerRefreshSummary): number {
  return Object.values(summary.transitions).reduce(
    (total, value) => total + value.count,
    0,
  );
}

type TakeBack = { to: string; count: number; money: string };

/**
 * Moves out of approved: the partner now turns down an order we approved. A
 * move from a final status back to an open one is skipped before it is
 * counted, so every move out of approved that reaches the transitions is a
 * final-to-final move, and the ingest takes the member's cashback on it back
 * (#3107 D3-B). One entry per status, its money as it came, never summed.
 */
function takeBacks(summary: PartnerRefreshSummary): TakeBack[] {
  return Object.entries(summary.transitions).flatMap(([key, value]) => {
    const [from, to] = key.split("→");
    if (from !== "approved" || !to || to === "approved") return [];
    return [
      {
        to,
        count: value.count,
        money: moneyWords(value.payout_by_currency),
      },
    ];
  });
}

/**
 * The three frames. "Will become approved" is the server's own count (moves
 * to approved plus new rows that arrive approved); "Other changes" is every
 * other move or new row, so no row is counted twice. `takenBack` is the part
 * of "Other changes" that moves out of approved.
 */
export function previewFrames(summary: PartnerRefreshSummary): {
  approved: number;
  approvedMoney: string;
  /** #5211 round 2: approved rows whose commission the server could not read. */
  approvedUnknown: number;
  other: number;
  takenBack: number;
  read: number;
} {
  const approved = summary.newly_approved.count;
  return {
    approved,
    approvedMoney: moneyWords(summary.newly_approved.payout_by_currency),
    approvedUnknown: summary.newly_approved.payout_unknown ?? 0,
    other: Math.max(0, transitionTotal(summary) + summary.new_rows - approved),
    takenBack: takeBacks(summary).reduce(
      (total, back) => total + back.count,
      0,
    ),
    read: summary.partner_rows,
  };
}

/** "conversion" for 1, "conversions" otherwise. */
export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/**
 * A preview that stopped at its page cap (the server previews 50 pages and
 * applies up to 500): how far it read, and that the apply reads further. Its
 * counts and money are then the first rows' only, never what Apply does.
 * Null when the preview read the whole month.
 */
export function previewCapWords(summary: PartnerRefreshSummary): string | null {
  if (!summary.truncated) return null;
  const rows = summary.partner_rows;
  const pages = summary.pages_read;
  return `The preview stopped after the first ${countWords(rows)} ${plural(rows, "row", "rows")} (${countWords(pages)} ${plural(pages, "page", "pages")}) from ${PARTNER_NAME}. Applying reads up to ${countWords(summary.bounds.apply_max_pages)} pages, so it may approve more conversions and move more commission than the preview shows.`;
}

/**
 * When a member can withdraw an approved row's share. Never "at once": while
 * PAID_ONLY_WITHDRAW_FROM is set (#3107 D3), an Involve order approved after
 * the cut-over is withdrawable only once the partner has paid, and a row the
 * held-order exclusion keeps back is not withdrawable either.
 */
export const WITHDRAW_WHEN =
  "members can withdraw their share once it is payable";

/**
 * "Of them, 40 approved conversions are now rejected by Involve Asia, with
 * 2,400.50 THB commission: the members' cashback on them is taken back."
 * Empty when nothing moves out of approved.
 */
function takeBackWords(summary: PartnerRefreshSummary): string {
  const backs = takeBacks(summary);
  if (backs.length === 0) return "";
  const total = backs.reduce((sum, back) => sum + back.count, 0);
  const moves = backs
    .map(
      (back) =>
        `${countWords(back.count)} approved ${plural(back.count, "conversion is", "conversions are")} now ${statusWords(back.to).label.toLowerCase()} by ${PARTNER_NAME}, with ${back.money} commission`,
    )
    .join(", and ");
  return ` Of them, ${moves}: ${plural(total, "the member's cashback on it", "the members' cashback on them")} is taken back.`;
}

/**
 * Held rows go to the apply too. The preview counts a held row only as held,
 * but the apply's pull releases a row held until Involve confirms it, with
 * Involve's status, so it can become approved and its commission moves
 * (#5191 review M1). "5 held conversions go to our checks, ..."; empty when
 * nothing is held.
 */
function heldWords(summary: PartnerRefreshSummary): string {
  const held = summary.held_rows;
  if (held === 0) return "";
  return `${countWords(held)} held ${plural(held, "conversion goes", "conversions go")} to our checks, which can release ${plural(held, "it", "them")} with ${PARTNER_NAME}'s status, so ${plural(held, "it", "some")} can become approved. ${plural(held, "Its", "Their")} commission is not in this preview.`;
}

/**
 * The "Will become approved" frame's foot for held rows, which its count
 * leaves out. Null when nothing is held.
 */
export function heldFoot(summary: PartnerRefreshSummary): string | null {
  const held = summary.held_rows;
  if (held === 0) return null;
  return `Not counted here: ${countWords(held)} held, which can still become approved`;
}

/**
 * Board 1B's facts: what moves, the money, the partner. A capped preview says
 * so first, and its counts are then given as the rows read only: the apply
 * reads further, so it may approve more and move more money. With rows held,
 * it never says that no conversion becomes approved: the apply can release
 * them as approved.
 */
export function confirmConsequence(summary: PartnerRefreshSummary): string {
  const { approved, approvedMoney, approvedUnknown, other } =
    previewFrames(summary);
  const cap = previewCapWords(summary);
  const held = heldWords(summary);
  let approvedPart = "";
  if (approved > 0) {
    const unknown =
      approvedUnknown > 0 ? `, ${unknownWords(approvedUnknown)}` : "";
    approvedPart = `${countWords(approved)} ${plural(approved, "conversion becomes", "conversions become")} approved, with ${approvedMoney} commission${unknown}; ${WITHDRAW_WHEN}.`;
  } else if (!held) {
    approvedPart = `${cap ? "no" : "No"} conversion becomes approved.`;
  }
  const facts = [approvedPart, held].filter(Boolean).join(" ");
  const opening = cap ? `${cap} In those rows, ${facts}` : facts;
  return `${opening} ${countWords(other)} other ${plural(other, "change", "changes")}.${takeBackWords(summary)} Partner: ${PARTNER_NAME}. Statuses move forward only, and members see the change at once.`;
}

/** The one quiet line under the table. */
export function quietLine(summary: PartnerRefreshSummary): string[] {
  const items = [
    `Unchanged: ${countWords(summary.unchanged)}`,
    `Held, our checks decide: ${countWords(summary.held_rows)}`,
    `Skipped, would move a final status back: ${countWords(summary.skipped_backwards)}`,
  ];
  if (!summary.in_lookback && summary.skipped_final > 0) {
    items.push(
      `Final rows left alone, month older than 4 months: ${countWords(summary.skipped_final)}`,
    );
  }
  const neverStored = summary.skipped_never_stored_before_floor ?? 0;
  if (neverStored > 0) {
    const floor = summary.never_stored_floor_cohort;
    items.push(
      `Never stored before ${floor ? monthWords(floor) : "the first month"}, not brought in: ${countWords(neverStored)}`,
    );
  }
  return items;
}

/**
 * Board 1E: nothing moves, nothing is new and nothing is held. A preview that
 * stopped at its page cap never says this: the apply reads further. Held rows
 * keep Apply on offer, because the apply passes them to our checks, which may
 * still decide them; skipped rows stay skipped on the apply too.
 */
export function nothingWouldChange(summary: PartnerRefreshSummary): boolean {
  return (
    !summary.truncated &&
    summary.new_rows === 0 &&
    summary.held_rows === 0 &&
    summary.newly_approved.count === 0 &&
    transitionTotal(summary) === 0
  );
}

/**
 * Whether board 1E may say the partner reports the same statuses we have: no
 * partner row was skipped. A row that would move a final status back, a final
 * row left alone in an old month, or a row never stored before the first
 * month is one the partner may report differently; then 1E says only that
 * nothing would move forward, and draws the quiet line.
 */
export function sameAsPartner(summary: PartnerRefreshSummary): boolean {
  return (
    summary.skipped_backwards === 0 &&
    summary.skipped_final === 0 &&
    (summary.skipped_never_stored_before_floor ?? 0) === 0
  );
}

/**
 * Who may do what, as the server's RolesGuard decides it. The preview and
 * the per-ID re-read are `@Roles('approver')` with conversion:manage: a
 * built-in role passes on rank alone (so an Editor, API rank `support`, is
 * refused even though the admin matrix lists conversion:manage for it), and
 * a custom role passes only with the permission. The apply is `superadmin`
 * (the mock sign-in calls it `super_admin`). Both are head office only.
 */
export function refreshGates(input: {
  isHq: boolean;
  apiRole: string | undefined;
  can: (permission: "conversion:manage") => boolean;
}): { mayPreview: boolean; mayApply: boolean } {
  return {
    mayPreview:
      input.isHq &&
      meetsApiRoleFloor(input.apiRole, "approver", () =>
        input.can("conversion:manage"),
      ),
    mayApply: input.isHq && isSuperadminApiRole(input.apiRole),
  };
}

/** The server's reason rule, said before anything is sent. */
export function reasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length < REASON_MIN) {
    return `Write at least ${REASON_MIN} characters, so Platform activity says what you checked.`;
  }
  if (length > REASON_MAX) {
    return `Keep the reason to ${REASON_MAX} characters.`;
  }
  return null;
}

export type ApplyOutcome = {
  /**
   * `toast`: it worked. `notice`: it ran in part, and stays on the page.
   * `refusal`: the server refused it; it stays on the page as an alert.
   */
  kind: "toast" | "notice" | "refusal";
  title: string;
  text: string;
};

const SAVED = "Saved in Platform activity.";

const REFUSAL_WORDS: Record<string, string> = {
  reconciliation_disabled:
    "Involve reconciliation is switched off on this server",
};

const REPLAYED = "This request ran before, so nothing ran twice.";

/**
 * Board 1C from the apply's answer. The answer says how many rows were read
 * again, not how many became approved, so the words say only that. A replay
 * is the stored answer of the run that already happened, warnings included:
 * it adds one sentence and, when that run was clean, its own title, but a
 * partial run stays the amber notice either way.
 */
export function applyOutcome(
  result: PartnerRefreshResult,
  cohort: string,
): ApplyOutcome {
  const month = monthWords(cohort);
  if (result.operation_status === "refused") {
    const reason = result.reason ?? "refused";
    return {
      kind: "refusal",
      title: `${month} was not refreshed`,
      text: `${REFUSAL_WORDS[reason] ?? reason}. Nothing was written.`,
    };
  }
  const parts = [`${countWords(result.ingested ?? 0)} rows read again`];
  if (result.skipped_backwards) {
    parts.push(
      `${countWords(result.skipped_backwards)} skipped, would move a final status back`,
    );
  }
  if (result.skipped_final) {
    parts.push(`${countWords(result.skipped_final)} final rows left alone`);
  }
  if (result.skipped_never_stored_before_floor) {
    const floor = result.never_stored_floor_cohort;
    parts.push(
      `${countWords(result.skipped_never_stored_before_floor)} never stored before ${floor ? monthWords(floor) : "the first month"}, not brought in`,
    );
  }
  const warnings: string[] = [];
  if (result.failed_rows) {
    warnings.push(
      `${countWords(result.failed_rows)} rows failed and are tried again tonight`,
    );
  }
  if (result.partner_read_failed) {
    warnings.push(
      `${PARTNER_NAME} could not be read; the nightly run tries again`,
    );
  }
  if (result.truncated || result.deferred) {
    warnings.push("stopped at the per-run limit; the nightly run carries on");
  }
  const ran = `${[...parts, ...warnings].join(", ")}. ${SAVED}`;
  const text = result.replayed ? `${REPLAYED} ${ran}` : ran;
  if (warnings.length > 0) {
    return { kind: "notice", title: `${month} refreshed in part`, text };
  }
  return {
    kind: "toast",
    title: result.replayed
      ? `${month} was already refreshed`
      : `${month} refreshed`,
    text,
  };
}

/** "Insufficient role" > "Insufficient role." */
export function sentence(words: string): string {
  return /[.!?]$/.test(words) ? words : `${words}.`;
}

/**
 * The HTTP status the server answered with, if any. `@/lib/axios/client`
 * rejects with the response itself (`{status, data}`); a raw AxiosError
 * carries it under `response`. A transport failure or a timeout is a plain
 * Error with no status: no answer came back.
 */
function answerStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const flat = (error as { status?: unknown }).status;
  if (typeof flat === "number") return flat;
  const nested = (error as { response?: { status?: unknown } }).response
    ?.status;
  return typeof nested === "number" ? nested : undefined;
}

/**
 * Gateway and proxy answers (a proxy's 408 and Cloudflare's 524 among them):
 * the request was cut off in front of the server, which may still be running
 * it, so the words never say nothing was written.
 */
const NO_ANSWER_STATUSES: ReadonlySet<number> = new Set([
  408, 502, 503, 504, 524,
]);

const NO_ANSWER_WORDS =
  "We did not hear back from the server. The refresh may still be running; check Platform activity before you apply again.";

/**
 * The server's 409 when this same request id is still running (`replay()`,
 * OPERATION_IN_PROGRESS). The words are matched: the code reaches the browser
 * only since #5710 (the error kit reads it), and an API from before that
 * sends the words alone. A server that rewords it gets its own words shown
 * instead, and the request id is kept either way.
 */
const STILL_RUNNING = /still running/i;

const STILL_RUNNING_WORDS =
  "This refresh is still running on the server. Keep this page open and press Apply refresh again when it finishes to see its result. It is the same request, so it does not run twice.";

/**
 * The server's 409 when this request id's run ended without finishing
 * (`replay()`, OPERATION_FAILED_EARLIER: a run the server stopped part-way
 * and ended after its stale time, or one that failed). Matched by its words,
 * like "still running".
 */
const FAILED_EARLIER = /failed earlier/i;

/**
 * #5211 review L3: what the month's confirm says to "failed earlier". The run
 * may have re-read part of the month, and Platform activity may hold only its
 * start entry (#5211 M1). The same id cannot run again, so the next step is a
 * new preview, which starts a new id.
 */
const MONTH_STOPPED_WORDS =
  "This refresh stopped before it finished, so part of the month may already be refreshed, and Platform activity may show only its start entry. Cancel, then press Preview changes again and apply: refreshing a month again is safe, as statuses only move forward.";

/**
 * What the confirm dialog says when the apply fails. The page keeps the same
 * request id for every press on one preview, whatever the failure, so a retry
 * is the same attempt: the server replays a finished run, says a running one
 * is still running, and a refusal stored nothing under the id. The words
 * never claim nothing was written unless the server refused it.
 */
export function applyFailure(error: unknown): string {
  const status = answerStatus(error);
  if (status === undefined || NO_ANSWER_STATUSES.has(status)) {
    return NO_ANSWER_WORDS;
  }
  if (status >= 500) {
    return `${sentence(getApiErrorMessage(error, "The server stopped with an error"))} Part of the month may already be refreshed; check Platform activity before you apply again.`;
  }
  const words = getApiErrorMessage(
    error,
    "The refresh was not applied. Nothing was written.",
  );
  if (status === 409 && STILL_RUNNING.test(words)) {
    return STILL_RUNNING_WORDS;
  }
  return status === 409 && FAILED_EARLIER.test(words)
    ? MONTH_STOPPED_WORDS
    : words;
}

/**
 * The IDs box's confirm (#5211): what it asks, what happens, and the button
 * that names the result. The reason goes to Platform activity.
 */
export function idsConfirm(count: number): {
  title: string;
  consequence: string;
} {
  return {
    title: `Read ${countWords(count)} ${plural(count, "conversion", "conversions")} again from ${PARTNER_NAME}?`,
    consequence: `${PARTNER_NAME} is asked again for ${plural(count, "this conversion", "each of them, one at a time")}, and our checks decide what is stored. Statuses move forward only, and members see the change at once.`,
  };
}

/** Why the server did not read one ID again (#5211), in the page's words. */
const ID_NOT_READ: Record<string, string> = {
  not_found: `${PARTNER_NAME} has no conversion with this ID, or more than one.`,
  read_failed: `${PARTNER_NAME} could not be read for this conversion, or it could not be stored. Try it again later.`,
};

/**
 * #5211 round 2 review Low 4: the pill of a row whose read failed after our
 * stored status had moved. The ingest writes the status first and the
 * partner word and approval time last, so a read can move the status and
 * still fail; that row is not "Not read".
 */
const CHANGED_NOT_FINISHED = "Changed, not finished";

/** One row of the results table: its pill and the words under it. */
export type IdResultRow = {
  id: string;
  ok: boolean;
  label: string;
  tone: StatusTone;
  words: string;
  /** Set when the read failed after the stored status moved (Low 4). */
  unfinished?: true;
};

/** A stored status as the table says it; null is no stored row. */
function storedWords(status: string | null | undefined): string {
  return typeof status === "string" ? statusWords(status).label : "Not stored";
}

/** "Pending to Approved", or "New: Pending" for a row we did not hold. */
function moveWords(
  before: string | null | undefined,
  after: string | null | undefined,
): string {
  return typeof before === "string"
    ? `${storedWords(before)} to ${storedWords(after)}`
    : `New: ${storedWords(after)}`;
}

/**
 * The results table's rows, in the server's order (#5211 review L3): what
 * happened to our stored status for each ID. Changed shows the move, "No
 * status change" the status it kept (an amount may still have moved), "Not
 * stored" an order our checks did not take, and "Not read" why. An outcome
 * the page does not know gets general words. A missing list is no rows.
 */
export function idsResultRows(answer: IdsRereadResult): IdResultRow[] {
  return (Array.isArray(answer.results) ? answer.results : []).map((row) => {
    const id = String(row.conversion_id);
    const ok = row.ok === true;
    switch (row.outcome) {
      case "changed":
        return {
          id,
          ok,
          label: "Changed",
          tone: "positive",
          words: moveWords(row.before, row.after),
        };
      case "unchanged":
        return {
          id,
          ok,
          label: "No status change",
          tone: "neutral",
          words: storedWords(row.after),
        };
      case "not_stored":
        return {
          id,
          ok,
          label: "Not stored",
          tone: "warning",
          words: `${PARTNER_NAME} sent it, but our checks did not store it.`,
        };
      case "not_found":
      case "read_failed":
        // #5211 round 2 review Low 4: our status moved, yet the read failed.
        // Reading it again is safe; a read that stored the status shows No
        // status change the next time.
        if ((row.before ?? null) !== (row.after ?? null)) {
          return {
            id,
            ok,
            label: CHANGED_NOT_FINISHED,
            tone: "warning",
            words: `${moveWords(row.before, row.after)}, but the read did not finish. Reading it again is safe.`,
            unfinished: true,
          };
        }
        return {
          id,
          ok,
          label: "Not read",
          tone: "danger",
          words: ID_NOT_READ[row.outcome],
        };
      default:
        return ok
          ? { id, ok, label: "Read again", tone: "positive", words: "" }
          : {
              id,
              ok,
              label: "Not read",
              tone: "danger",
              words: `${PARTNER_NAME} could not read this conversion.`,
            };
    }
  });
}

/**
 * The IDs box's last word on a batch the server answered (#5211): how many
 * were read again, which were not, and that Platform activity has it. A
 * replay says so first.
 */
export function idsDoneWords(answer: IdsRereadResult): string {
  const done = `${batchDoneWords(idsResultRows(answer))} ${SAVED}`;
  return answer.replayed ? `${REPLAYED} ${done}` : done;
}

/**
 * Why the IDs box could not get ready (#5211). The preview reads nothing
 * from the partner, so nothing was read again whatever happened. A refusal
 * keeps the server's own words.
 */
export function idsPreviewFailure(error: unknown): string {
  const status = answerStatus(error);
  if (status !== undefined && status < 500 && !NO_ANSWER_STATUSES.has(status)) {
    return getApiErrorMessage(error, "These IDs cannot be read again.");
  }
  return `${sentence(getApiErrorMessage(error, "The server did not answer"))} Nothing was read again.`;
}

const IDS_NO_ANSWER_WORDS =
  "We did not hear back from the server. These IDs may already have been read again; check Platform activity before you send them again. Sending them again here is the same request, so nothing is read twice.";

const IDS_STILL_RUNNING_WORDS =
  "These IDs are still being read on the server. Press Read again when it finishes to see the result. It is the same request, so nothing is read twice.";

/**
 * A batch that stopped usually has only its start entry in Platform activity
 * (#5211, founder 4 Nov 2026), which names the IDs but not which were read.
 * Rarely its finish entry exists too: storing the run's end failed after the
 * entry was written, or a batch still running past its 30 minutes finished
 * after its own request id ended it (PR 6 review Low 1). So the words say it
 * may have none, and do not send the admin there for an outcome.
 */
const IDS_STOPPED_WORDS =
  "This batch stopped before it finished, so some of these IDs may have been read again, and Platform activity may have no entry saying how it ended. Cancel, then press Read these again: every ID is read again, and reading one twice is safe.";

/**
 * What the IDs box's confirm says when the apply fails (#5211). The words
 * never say nothing was read unless the server refused it: with no answer,
 * a gateway's answer or a 5xx, some IDs may already have been read again.
 */
export function idsApplyFailure(error: unknown): string {
  const status = answerStatus(error);
  if (status === undefined || NO_ANSWER_STATUSES.has(status)) {
    return IDS_NO_ANSWER_WORDS;
  }
  if (status >= 500) {
    return `${sentence(getApiErrorMessage(error, "The server stopped with an error"))} Some of these IDs may already have been read again; check Platform activity before you send them again.`;
  }
  const words = getApiErrorMessage(
    error,
    "These IDs were not read again. Nothing was written.",
  );
  if (status === 409 && STILL_RUNNING.test(words)) {
    return IDS_STILL_RUNNING_WORDS;
  }
  return status === 409 && FAILED_EARLIER.test(words)
    ? IDS_STOPPED_WORDS
    : words;
}

/**
 * Whether a failed apply settled its request id (#5211): the server refused
 * it (a 4xx other than "still running"), so nothing more can come of that id.
 * With no answer, a gateway's answer, a 5xx or "still running", the batch may
 * have run, and the same IDs sent again keep the id so the server replays it.
 */
export function refusedAttempt(error: unknown): boolean {
  const status = answerStatus(error);
  if (status === undefined || NO_ANSWER_STATUSES.has(status) || status >= 500) {
    return false;
  }
  return !(status === 409 && STILL_RUNNING.test(getApiErrorMessage(error, "")));
}

/**
 * The IDs box's last word on a batch, kept in its live region so the end of
 * the batch is announced: "Finished: 1 of 2 IDs read again. Not read:
 * 670041412." A row whose status moved before its read failed is named with
 * its pill, never as not read (#5211 round 2 review Low 4).
 */
export function batchDoneWords(
  results: readonly { id: string; ok: boolean; unfinished?: true }[],
): string {
  const total = results.length;
  const read = results.filter((result) => result.ok).length;
  const notRead = results.filter((result) => !result.ok);
  const moved = notRead
    .filter((result) => result.unfinished)
    .map((result) => result.id);
  const failed = notRead
    .filter((result) => !result.unfinished)
    .map((result) => result.id);
  const words = [
    `Finished: ${countWords(read)} of ${countWords(total)} ${plural(total, "ID", "IDs")} read again.`,
  ];
  if (moved.length > 0) {
    words.push(`${CHANGED_NOT_FINISHED}: ${moved.join(", ")}.`);
  }
  if (failed.length > 0) words.push(`Not read: ${failed.join(", ")}.`);
  return words.join(" ");
}

/**
 * The switch went off part-way through a batch: the batch stopped before the
 * next ID, so how far it got and which IDs the partner could not read.
 */
export function batchStoppedWords(
  results: readonly { id: string; ok: boolean }[],
  total: number,
  switchName: string,
): string {
  const read = results.filter((result) => result.ok).length;
  const failed = results
    .filter((result) => !result.ok)
    .map((result) => result.id);
  const done = `Stopped: ${switchName} is switched off. ${countWords(read)} of ${countWords(total)} ${plural(total, "ID", "IDs")} read again; the rest were not read.`;
  return failed.length > 0 ? `${done} Not read: ${failed.join(", ")}.` : done;
}

/**
 * Digits, at most 20: an Involve conversion ID, the only kind the server
 * reads again (#5211).
 */
const CONVERSION_ID = /^\d{1,20}$/;

/**
 * "670041412 | 671101377": IDs split on "|", commas, spaces or new lines,
 * each once, in the order typed. Nothing is read until every ID is valid.
 */
export function parseConversionIds(text: string): {
  ids: string[];
  error: string | null;
} {
  const parts = text.split(/[\s,|]+/).filter((part) => part !== "");
  if (parts.length === 0) {
    return { ids: [], error: "Enter at least one conversion ID." };
  }
  const bad = parts.find((part) => !CONVERSION_ID.test(part));
  if (bad !== undefined) {
    return { ids: [], error: `Not a conversion ID: ${bad}` };
  }
  const ids = [...new Set(parts)];
  if (ids.length > MAX_REREAD_IDS) {
    return {
      ids: [],
      error: `Up to ${MAX_REREAD_IDS} IDs at a time. You entered ${ids.length}.`,
    };
  }
  return { ids, error: null };
}
