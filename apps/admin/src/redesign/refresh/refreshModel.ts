/**
 * Page 22 · Refresh from partner (#4207): the words and numbers the boards
 * draw from the server's Involve preview and apply answers. Pure: no React,
 * no requests. Money stays the server's exact decimal strings; only counts
 * are added up here.
 */
import type {
  MoneyAmounts,
  PartnerRefreshResult,
  PartnerRefreshSummary,
} from "@/lib/api/moneyOperationsApi";

import { EMPTY_VALUE, formatMoney } from "../format";
import type { FormFieldOption } from "../ui/FormField";
import type { StatusTone } from "../ui/statusTones";

/** Decision 1 (27 Oct): Involve Asia only for now. */
export const PARTNER_NAME = "Involve Asia";
export const PARTNER_OPTIONS: readonly FormFieldOption[] = [
  { value: "involve", label: PARTNER_NAME },
];

/** "Refresh these conversion IDs": one request per ID, so a bounded batch. */
export const MAX_REREAD_IDS = 20;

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

/** "1,920.00 THB · 7.50 USD": each currency as it came, never summed. */
export function moneyWords(amounts: MoneyAmounts | undefined): string {
  const entries = Object.entries(amounts ?? {});
  if (entries.length === 0) return EMPTY_VALUE;
  return entries
    .map(([currency, amount]) => formatMoney(amount, currency))
    .join(" · ");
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
  const known = STATUS_WORDS[key];
  if (known) return known;
  const words = key.replace(/_/g, " ");
  return {
    label: words.charAt(0).toUpperCase() + words.slice(1),
    tone: "neutral",
  };
}

export type ChangeRow = {
  key: string;
  from: string;
  /** Null for rows not stored yet: the preview does not say their status. */
  to: string | null;
  count: number;
  money: string;
};

/**
 * The changes table: one row per "from→to" the server counted, then the rows
 * GoGoCash has never stored. The preview gives no status or commission for
 * those, so their commission shows the empty mark, never 0.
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
  if (summary.new_rows > 0) {
    rows.push({
      key: "new",
      from: "new",
      to: null,
      count: summary.new_rows,
      money: EMPTY_VALUE,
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

/**
 * The three frames. "Will become approved" is the server's own count (moves
 * to approved plus new rows that arrive approved); "Other changes" is every
 * other move or new row, so no row is counted twice.
 */
export function previewFrames(summary: PartnerRefreshSummary): {
  approved: number;
  approvedMoney: string;
  other: number;
  read: number;
} {
  const approved = summary.newly_approved.count;
  return {
    approved,
    approvedMoney: moneyWords(summary.newly_approved.payout_by_currency),
    other: Math.max(0, transitionTotal(summary) + summary.new_rows - approved),
    read: summary.partner_rows,
  };
}

/** "conversion" for 1, "conversions" otherwise. */
export function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

/** Board 1B's facts in one sentence: what moves, the money, the partner. */
export function confirmConsequence(summary: PartnerRefreshSummary): string {
  const { approved, approvedMoney, other } = previewFrames(summary);
  const approvedPart =
    approved === 0
      ? "No conversion becomes approved."
      : `${countWords(approved)} ${plural(approved, "conversion becomes", "conversions become")} approved, with ${approvedMoney} commission; members can withdraw their share at once.`;
  return `${approvedPart} ${countWords(other)} other ${plural(other, "change", "changes")}. Partner: ${PARTNER_NAME}. Statuses move forward only, and members see the change at once.`;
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
 * Board 1E: nothing moves and nothing is new. A preview that stopped at its
 * page cap never says this: the apply reads further.
 */
export function nothingWouldChange(summary: PartnerRefreshSummary): boolean {
  return (
    !summary.truncated &&
    summary.new_rows === 0 &&
    summary.newly_approved.count === 0 &&
    transitionTotal(summary) === 0
  );
}

/**
 * The API names the role `superadmin`; the mock sign-in carries the admin's
 * own word, `super_admin` (as BrandFirstCreateForm reads it).
 */
const SUPER_ADMIN_API_ROLES: ReadonlySet<string> = new Set([
  "superadmin",
  "super_admin",
]);

/**
 * Who may do what, as the server decides it: the preview is `approver` with
 * conversion:manage, the apply is `superadmin`; both are head office only.
 */
export function refreshGates(input: {
  isHq: boolean;
  apiRole: string | undefined;
  can: (permission: "conversion:manage") => boolean;
}): { mayPreview: boolean; mayApply: boolean } {
  return {
    mayPreview: input.isHq && input.can("conversion:manage"),
    mayApply: input.isHq && SUPER_ADMIN_API_ROLES.has(input.apiRole ?? ""),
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
  /** `toast`: it worked. `notice`: something did not, and stays on the page. */
  kind: "toast" | "notice";
  title: string;
  text: string;
};

const SAVED = "Saved in Platform activity.";

const REFUSAL_WORDS: Record<string, string> = {
  reconciliation_disabled:
    "Involve reconciliation is switched off on this server",
};

/**
 * Board 1C from the apply's answer. The answer says how many rows were read
 * again, not how many became approved, so the words say only that.
 */
export function applyOutcome(
  result: PartnerRefreshResult,
  cohort: string,
): ApplyOutcome {
  const month = monthWords(cohort);
  if (result.operation_status === "refused") {
    const reason = result.reason ?? "refused";
    return {
      kind: "notice",
      title: `${month} was not refreshed`,
      text: `${REFUSAL_WORDS[reason] ?? reason}. Nothing was written.`,
    };
  }
  if (result.replayed) {
    return {
      kind: "toast",
      title: `${month} was already refreshed`,
      text: `This request ran before, so nothing ran twice. ${SAVED}`,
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
  const text = `${[...parts, ...warnings].join(", ")}. ${SAVED}`;
  return warnings.length > 0
    ? { kind: "notice", title: `${month} refreshed in part`, text }
    : { kind: "toast", title: `${month} refreshed`, text };
}

/** Letters, digits, "_" and "-": what a partner conversion ID is made of. */
const CONVERSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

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
