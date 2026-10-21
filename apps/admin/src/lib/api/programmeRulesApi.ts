import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import client from "@/lib/axios/client";

/*
 * #3130 slice D: a partner programme's dated promotion rules.
 *
 * - GET  /admin/programme-rules/offer/:id  one programme (viewer)
 * - POST /admin/programme-rules/offer/:id  record its rules (Super Admin)
 * - GET  /admin/programme-rules/report     live programmes, read only
 *
 * The server decides everything (go-live gate, terms reading, scope); these
 * helpers only normalise its answers. Mock mode answers other shapes, so a
 * read that is not a real answer returns null and the screen shows nothing.
 */

export type CashbackRule = "allowed" | "prohibited" | "unknown";
export type ProgrammeRulesBlockCode =
  "PROGRAMME_RULES_MISSING" | "PROGRAMME_RULES_PROHIBIT_CASHBACK";

export type PromotionMethodOption = { key: string; label: string };

export type ProgrammeRulesStatus = {
  has_rules: boolean;
  cashback: CashbackRule;
  partner_terms_cashback: CashbackRule | null;
  go_live_block: ProgrammeRulesBlockCode | null;
  terms_changed_since_check: boolean;
  recheck_due: boolean;
  prohibits_cashback: boolean;
};

export type OperatorRulesRecord = {
  sequence: number;
  cashback: "allowed" | "prohibited";
  allowed_methods: string[];
  prohibited_methods: string[];
  source_url: string;
  checked_on: string;
  recorded_at: string;
  recorded_by_label: string | null;
  note: string | null;
};

export type PartnerTermsReading = {
  from: "sync" | "stored_text";
  cashback: CashbackRule;
  allowed_methods: string[];
  prohibited_methods: string[];
  parse_status: "parsed" | "unparsed";
  seen_at: string | null;
  text: string;
};

export type ProgrammeRulesHistoryRow = {
  kind: "operator" | "partner_terms";
  sequence: number;
  cashback: CashbackRule;
  allowed_methods: string[];
  prohibited_methods: string[];
  recorded_at: string | null;
  checked_on: string | null;
  source_url: string | null;
  note: string | null;
  recorded_by_label: string | null;
  contradicts_partner_terms: boolean;
};

export type ProgrammeRulesView = {
  offer: {
    id: string;
    name: string;
    source: string | null;
    programme_id: string | null;
  };
  status: ProgrammeRulesStatus;
  block: { code: ProgrammeRulesBlockCode; message: string } | null;
  current: OperatorRulesRecord | null;
  partner_terms: PartnerTermsReading | null;
  history: ProgrammeRulesHistoryRow[];
  methods: PromotionMethodOption[];
  recheck_after_days: number;
};

export type RecordProgrammeRulesBody = {
  allowed_methods: string[];
  prohibited_methods: string[];
  cashback: "allowed" | "prohibited";
  source_url: string;
  checked_on: string;
  note?: string;
};

export type ProgrammeRulesReportRow = {
  offer_id: string;
  name: string;
  source: string;
  programme_id: string | null;
  countries: string[];
  cashback_allowed: boolean | null;
  checked_on: string | null;
  rules_cashback: CashbackRule;
  partner_terms_cashback: CashbackRule | null;
  partner_terms_from: "sync" | "stored_text" | null;
  prohibited_methods: string[];
  has_rules: boolean;
  go_live_block: ProgrammeRulesBlockCode | null;
  terms_changed_since_check: boolean;
  recheck_due: boolean;
  prohibits_cashback: boolean;
};

export type ProgrammeRulesReport = {
  generated_at: string;
  truncated: boolean;
  counts: {
    live: number;
    prohibits_cashback: number;
    no_rules: number;
    terms_changed: number;
    recheck_due: number;
  };
  rows: ProgrammeRulesReportRow[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const textOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

function cashbackRule(value: unknown): CashbackRule {
  return value === "allowed" || value === "prohibited" ? value : "unknown";
}

function blockCode(value: unknown): ProgrammeRulesBlockCode | null {
  return value === "PROGRAMME_RULES_MISSING" ||
    value === "PROGRAMME_RULES_PROHIBIT_CASHBACK"
    ? value
    : null;
}

function normaliseStatus(value: unknown): ProgrammeRulesStatus | null {
  if (!isRecord(value) || typeof value.has_rules !== "boolean") return null;
  return {
    has_rules: value.has_rules,
    cashback: cashbackRule(value.cashback),
    partner_terms_cashback:
      value.partner_terms_cashback == null
        ? null
        : cashbackRule(value.partner_terms_cashback),
    go_live_block: blockCode(value.go_live_block),
    terms_changed_since_check: value.terms_changed_since_check === true,
    recheck_due: value.recheck_due === true,
    prohibits_cashback: value.prohibits_cashback === true,
  };
}

export function normaliseProgrammeRulesView(
  data: unknown,
): ProgrammeRulesView | null {
  if (!isRecord(data) || !isRecord(data.offer)) return null;
  const status = normaliseStatus(data.status);
  if (!status || !Array.isArray(data.methods)) return null;
  const current = isRecord(data.current) ? data.current : null;
  const terms = isRecord(data.partner_terms) ? data.partner_terms : null;
  const block = isRecord(data.block) ? data.block : null;
  return {
    offer: {
      id: text(data.offer.id),
      name: text(data.offer.name),
      source: textOrNull(data.offer.source),
      programme_id: textOrNull(data.offer.programme_id),
    },
    status,
    block:
      block && blockCode(block.code)
        ? {
            code: blockCode(block.code) as ProgrammeRulesBlockCode,
            message: text(block.message),
          }
        : null,
    current:
      current &&
      (current.cashback === "allowed" || current.cashback === "prohibited")
        ? {
            sequence: count(current.sequence),
            cashback: current.cashback,
            allowed_methods: strings(current.allowed_methods),
            prohibited_methods: strings(current.prohibited_methods),
            source_url: text(current.source_url),
            checked_on: text(current.checked_on),
            recorded_at: text(current.recorded_at),
            recorded_by_label: textOrNull(current.recorded_by_label),
            note: textOrNull(current.note),
          }
        : null,
    partner_terms: terms
      ? {
          from: terms.from === "sync" ? "sync" : "stored_text",
          cashback: cashbackRule(terms.cashback),
          allowed_methods: strings(terms.allowed_methods),
          prohibited_methods: strings(terms.prohibited_methods),
          parse_status: terms.parse_status === "parsed" ? "parsed" : "unparsed",
          seen_at: textOrNull(terms.seen_at),
          text: text(terms.text),
        }
      : null,
    history: (Array.isArray(data.history) ? data.history : [])
      .filter(isRecord)
      .map((row) => ({
        kind: row.kind === "operator" ? "operator" : "partner_terms",
        sequence: count(row.sequence),
        cashback: cashbackRule(row.cashback),
        allowed_methods: strings(row.allowed_methods),
        prohibited_methods: strings(row.prohibited_methods),
        recorded_at: textOrNull(row.recorded_at),
        checked_on: textOrNull(row.checked_on),
        source_url: textOrNull(row.source_url),
        note: textOrNull(row.note),
        recorded_by_label: textOrNull(row.recorded_by_label),
        contradicts_partner_terms: row.contradicts_partner_terms === true,
      })),
    methods: data.methods
      .filter(isRecord)
      .filter((method) => typeof method.key === "string")
      .map((method) => ({
        key: String(method.key),
        label: text(method.label) || String(method.key),
      })),
    recheck_after_days: count(data.recheck_after_days) || 31,
  };
}

export function normaliseProgrammeRulesReport(
  data: unknown,
): ProgrammeRulesReport | null {
  if (!isRecord(data) || !isRecord(data.counts) || !Array.isArray(data.rows)) {
    return null;
  }
  return {
    generated_at: text(data.generated_at),
    truncated: data.truncated === true,
    counts: {
      live: count(data.counts.live),
      prohibits_cashback: count(data.counts.prohibits_cashback),
      no_rules: count(data.counts.no_rules),
      terms_changed: count(data.counts.terms_changed),
      recheck_due: count(data.counts.recheck_due),
    },
    rows: data.rows.filter(isRecord).map((row) => ({
      offer_id: text(row.offer_id),
      name: text(row.name),
      source: text(row.source),
      programme_id: textOrNull(row.programme_id),
      countries: strings(row.countries),
      cashback_allowed:
        typeof row.cashback_allowed === "boolean" ? row.cashback_allowed : null,
      checked_on: textOrNull(row.checked_on),
      rules_cashback: cashbackRule(row.rules_cashback),
      partner_terms_cashback:
        row.partner_terms_cashback == null
          ? null
          : cashbackRule(row.partner_terms_cashback),
      partner_terms_from:
        row.partner_terms_from === "sync" ||
        row.partner_terms_from === "stored_text"
          ? row.partner_terms_from
          : null,
      prohibited_methods: strings(row.prohibited_methods),
      has_rules: row.has_rules === true,
      go_live_block: blockCode(row.go_live_block),
      terms_changed_since_check: row.terms_changed_since_check === true,
      recheck_due: row.recheck_due === true,
      prohibits_cashback: row.prohibits_cashback === true,
    })),
  };
}

const offerPath = (offerId: string) =>
  `/admin/programme-rules/offer/${encodeURIComponent(offerId)}`;

export const programmeRulesQueryKey = (offerId: string | undefined) =>
  ["admin", "programme-rules", "offer", offerId ?? ""] as const;

export const PROGRAMME_RULES_REPORT_QUERY_KEY = [
  "admin",
  "programme-rules",
  "report",
] as const;

export async function getProgrammeRules(
  offerId: string,
): Promise<ProgrammeRulesView | null> {
  const response = await client.get<unknown>(offerPath(offerId));
  return normaliseProgrammeRulesView(response?.data);
}

export async function recordProgrammeRules(
  offerId: string,
  body: RecordProgrammeRulesBody,
): Promise<ProgrammeRulesView | null> {
  const response = await client.post<unknown>(offerPath(offerId), body);
  return normaliseProgrammeRulesView(response?.data);
}

export async function getProgrammeRulesReport(): Promise<ProgrammeRulesReport | null> {
  const response = await client.get<unknown>("/admin/programme-rules/report");
  return normaliseProgrammeRulesReport(response?.data);
}

export function useProgrammeRules(offerId: string | undefined) {
  return useQuery({
    queryKey: programmeRulesQueryKey(offerId),
    queryFn: () => getProgrammeRules(offerId ?? ""),
    enabled: Boolean(offerId),
    staleTime: 30_000,
    retry: false,
  });
}

export function useRecordProgrammeRules(offerId: string | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: RecordProgrammeRulesBody) =>
      recordProgrammeRules(offerId ?? "", body),
    onSuccess: (view) => {
      if (view) {
        queryClient.setQueryData(programmeRulesQueryKey(offerId), view);
      }
      void queryClient.invalidateQueries({
        queryKey: PROGRAMME_RULES_REPORT_QUERY_KEY,
      });
    },
  });
}

export function useProgrammeRulesReport() {
  return useQuery({
    queryKey: PROGRAMME_RULES_REPORT_QUERY_KEY,
    queryFn: getProgrammeRulesReport,
    staleTime: 60_000,
  });
}
