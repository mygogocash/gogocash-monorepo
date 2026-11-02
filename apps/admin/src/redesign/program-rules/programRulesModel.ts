import type {
  CashbackRule,
  ProgrammeRulesReportRow,
} from "@/lib/api/programmeRulesApi";
import { CASHBACK_RULE_LABEL } from "@/lib/programmeRules";
import { formatDate } from "@/lib/dateFormat";

import { EMPTY_VALUE } from "../format";
import type { ChartColor } from "../ui/SummaryFrames";

/**
 * Page 37 Program rules (#4225): the four problem frames. Always exactly one
 * is pressed; the first is the default. Counts come from the server's
 * `counts`, never from counting the listed rows.
 */
export const PROGRAM_RULE_FRAMES = [
  {
    key: "prohibit-cashback",
    label: "Prohibit cashback",
    color: "red" as ChartColor,
    countKey: "prohibits_cashback" as const,
    match: (row: ProgrammeRulesReportRow) => row.prohibits_cashback,
    emptyTitle: "No live program prohibits cashback",
    title: "Show only programs that prohibit cashback",
    pressedTitle: "Showing programs that prohibit cashback",
  },
  {
    key: "terms-changed",
    label: "Terms changed",
    color: "gold" as ChartColor,
    countKey: "terms_changed" as const,
    match: (row: ProgrammeRulesReportRow) => row.terms_changed_since_check,
    emptyTitle: "No live program has terms that changed",
    title: "Show only programs whose terms changed",
    pressedTitle: "Showing programs whose terms changed",
  },
  {
    key: "no-rules-yet",
    label: "No rules yet",
    color: "grey" as ChartColor,
    countKey: "no_rules" as const,
    match: (row: ProgrammeRulesReportRow) => !row.has_rules,
    emptyTitle: "No live program is missing rules",
    title: "Show only programs with no rules yet",
    pressedTitle: "Showing programs with no rules yet",
  },
  {
    key: "check-again",
    label: "Check again",
    color: "blue" as ChartColor,
    countKey: "recheck_due" as const,
    match: (row: ProgrammeRulesReportRow) => row.recheck_due,
    emptyTitle: "No live program needs a check again",
    title: "Show only programs that need a check again",
    pressedTitle: "Showing programs that need a check again",
  },
] as const;

export type ProgramRuleFrameKey = (typeof PROGRAM_RULE_FRAMES)[number]["key"];

export const DEFAULT_PROGRAM_RULE_FRAME: ProgramRuleFrameKey =
  "prohibit-cashback";

export function isProgramRuleFrameKey(
  value: string,
): value is ProgramRuleFrameKey {
  return PROGRAM_RULE_FRAMES.some((frame) => frame.key === value);
}

export function programsUnit(count: number): string {
  return count === 1 ? "program" : "programs";
}

/** Partner id line: `involve:4648`, or just the source when the id is missing. */
export function partnerIdLine(row: ProgrammeRulesReportRow): string {
  if (row.programme_id) return `${row.source}:${row.programme_id}`;
  return row.source || EMPTY_VALUE;
}

/**
 * A Yes / No / Not clear answer. "No" is bold (not red) so the list stays
 * calm while still calling out a refuse.
 */
export type YesNoAnswer = {
  label: string;
  bold: boolean;
};

export function cashbackAnswer(rule: CashbackRule | null): YesNoAnswer {
  if (rule === "allowed") return { label: "Yes", bold: false };
  if (rule === "prohibited") return { label: "No", bold: true };
  return { label: "Not clear", bold: false };
}

/** Our recorded rule line, with the check date when we have one. */
export function recordedRulesLine(row: ProgrammeRulesReportRow): {
  answer: YesNoAnswer;
  detail: string;
} {
  if (!row.has_rules) {
    return { answer: { label: "None yet", bold: false }, detail: "" };
  }
  const answer = cashbackAnswer(row.rules_cashback);
  const checked = row.checked_on
    ? `Checked ${formatDate(row.checked_on, EMPTY_VALUE)}`
    : CASHBACK_RULE_LABEL[row.rules_cashback];
  return { answer, detail: checked };
}

/** What the partner's terms appear to say. */
export function partnerTermsLine(row: ProgrammeRulesReportRow): {
  answer: YesNoAnswer;
  detail: string;
} {
  if (!row.partner_terms_cashback) {
    return { answer: { label: "No partner text", bold: false }, detail: "" };
  }
  const answer = cashbackAnswer(row.partner_terms_cashback);
  const detail =
    row.partner_terms_from === "stored_text"
      ? "Stored text"
      : CASHBACK_RULE_LABEL[row.partner_terms_cashback];
  return { answer, detail };
}

/** Client search: program name, partner id, or source. */
export function rowMatchesSearch(
  row: ProgrammeRulesReportRow,
  query: string,
): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    row.name,
    row.offer_id,
    row.source,
    row.programme_id ?? "",
    partnerIdLine(row),
    row.countries.join(" "),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function emptyCopyFor(frame: ProgramRuleFrameKey): {
  title: string;
  text: string;
} {
  const entry =
    PROGRAM_RULE_FRAMES.find((item) => item.key === frame) ??
    PROGRAM_RULE_FRAMES[0];
  return {
    title: entry.emptyTitle,
    text: "Pick another frame, or open a program from Brands when you have one to check.",
  };
}
