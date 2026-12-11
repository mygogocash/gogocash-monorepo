import type {
  CashbackRule,
  PromotionMethodOption,
  ProgrammeRulesView,
} from "@/lib/api/programmeRulesApi";

/**
 * #3130 slice D: words for a programme's promotion rules. The server decides
 * whether a programme may go live (409 PROGRAMME_RULES_MISSING or
 * PROGRAMME_RULES_PROHIBIT_CASHBACK); the admin only says what it answered.
 */

export const CASHBACK_RULE_LABEL: Record<CashbackRule, string> = {
  allowed: "Allowed",
  prohibited: "Prohibited",
  unknown: "Not clear",
};

export function methodLabels(
  keys: readonly string[],
  methods: readonly PromotionMethodOption[],
): string {
  const labelByKey = new Map(
    methods.map((method) => [method.key, method.label] as const),
  );
  return keys.map((key) => labelByKey.get(key) ?? key).join(", ");
}

export type RulesStatusLine = { tone: "ok" | "warn" | "block"; text: string };

/** The lines the brand page shows above the programme's rules. */
export function programmeRulesStatusLines(
  view: ProgrammeRulesView,
): RulesStatusLine[] {
  const { status, current, partner_terms: terms } = view;
  const lines: RulesStatusLine[] = [];
  if (!current) {
    lines.push({
      tone: "block",
      text: "No rules recorded yet. This programme cannot go live until they are.",
    });
  } else if (current.cashback === "prohibited") {
    lines.push({
      tone: "block",
      text: "The recorded rules prohibit cashback. This programme cannot go live.",
    });
  } else {
    lines.push({
      tone: "ok",
      text: `Rules allow cashback. Checked ${current.checked_on}${
        current.recorded_by_label ? ` by ${current.recorded_by_label}` : ""
      }.`,
    });
  }
  if (status.terms_changed_since_check) {
    lines.push({
      tone: status.go_live_block ? "block" : "warn",
      text:
        terms?.cashback === "prohibited"
          ? "The partner's terms changed since the last check and now read as prohibiting cashback. Check them and record the rules again."
          : "The partner's terms changed since the last check. Check them and record the rules again.",
    });
  }
  if (status.recheck_due) {
    lines.push({
      tone: "warn",
      text: `Re-check due: the rules were checked more than ${view.recheck_after_days} days ago.`,
    });
  }
  return lines;
}

/** What the partner's own text appears to say, in one sentence. */
export function partnerTermsSummary(view: ProgrammeRulesView): string | null {
  const terms = view.partner_terms;
  if (!terms) return null;
  const where =
    terms.from === "sync"
      ? `The partner's terms text${terms.seen_at ? ` (seen ${terms.seen_at.slice(0, 10)})` : ""}`
      : "The partner text stored on this programme";
  if (terms.parse_status === "unparsed") {
    return `${where} names no promotion rules we can read. Check the partner's programme page.`;
  }
  const prohibited = methodLabels(terms.prohibited_methods, view.methods);
  const allowed = methodLabels(terms.allowed_methods, view.methods);
  return [
    `${where} reads as: cashback ${CASHBACK_RULE_LABEL[terms.cashback].toLowerCase()}.`,
    prohibited ? `Prohibited: ${prohibited}.` : "",
    allowed ? `Allowed: ${allowed}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** True when recording Allowed needs a note (the partner text says otherwise). */
export function allowedNeedsNote(view: ProgrammeRulesView): boolean {
  return view.partner_terms?.cashback === "prohibited";
}

/** `YYYY-MM-DD` for today on the Bangkok clock (the API checks the same). */
export function bangkokToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 7 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}
