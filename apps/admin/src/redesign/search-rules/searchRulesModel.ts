/**
 * Search rules redesign (#4222 / tab 35): board words for treatments and
 * draft shaping for the Add / Edit panel.
 */

import type {
  SearchRule,
  SearchRuleInput,
  SearchRuleTreatment,
} from "@/types/adminModules";

import type { ChartColor } from "../ui/SummaryFrames";
import type { StatusTone } from "../ui/statusTones";

/** Board words for what a rule does (1A). */
export type SearchTreatmentLabel = "Shows first" | "Moves up" | "Hidden";

const TREATMENT_WORDS: Record<SearchRuleTreatment, SearchTreatmentLabel> = {
  pinned: "Shows first",
  boost: "Moves up",
  blocked: "Hidden",
};

const TREATMENT_TONES: Record<SearchTreatmentLabel, StatusTone> = {
  "Shows first": "positive",
  "Moves up": "info",
  Hidden: "danger",
};

export const TREATMENT_COLORS: Record<SearchRuleTreatment, ChartColor> = {
  pinned: "green",
  boost: "blue",
  blocked: "red",
};

export const TREATMENT_OPTIONS: ReadonlyArray<{
  value: SearchRuleTreatment;
  label: SearchTreatmentLabel;
}> = [
  { value: "pinned", label: "Shows first" },
  { value: "boost", label: "Moves up" },
  { value: "blocked", label: "Hidden" },
];

export const SEARCH_RULES_QUERY_KEY = ["admin", "search", "rules"] as const;

export type SearchRuleDraft = {
  id: string | null;
  offerId: string;
  offerName: string;
  treatment: SearchRuleTreatment;
  keywords: string[];
  weight: number;
  isActive: boolean;
};

export type SearchRuleRow = {
  id: string;
  brandLabel: string;
  partnerLine: string;
  keywordsLabel: string;
  treatment: SearchTreatmentLabel;
  treatmentTone: StatusTone;
  weightLabel: string | null;
  activeLabel: "On" | "Off";
  activeTone: StatusTone;
};

export function emptyDraft(): SearchRuleDraft {
  return {
    id: null,
    offerId: "",
    offerName: "",
    treatment: "pinned",
    keywords: [],
    weight: 5,
    isActive: true,
  };
}

export function draftFromRule(rule: SearchRule): SearchRuleDraft {
  return {
    id: rule.id,
    offerId: rule.offer_id,
    offerName: rule.offer_name?.trim() || rule.offer_id,
    treatment: rule.treatment,
    keywords: [...rule.keywords],
    weight: rule.weight ?? 5,
    isActive: rule.is_active,
  };
}

export function draftToInput(draft: SearchRuleDraft): SearchRuleInput {
  return {
    offer_id: draft.offerId,
    treatment: draft.treatment,
    keywords: normalizeKeywords(draft.keywords),
    ...(draft.treatment === "boost"
      ? { weight: clampWeight(draft.weight) }
      : {}),
    is_active: draft.isActive,
  };
}

export function normalizeKeywords(value: string | readonly string[]): string[] {
  const keywords = typeof value === "string" ? value.split(",") : value;
  return [
    ...new Set(
      keywords.map((keyword) => keyword.trim().toLowerCase()).filter(Boolean),
    ),
  ];
}

export function clampWeight(value: number): number {
  if (!Number.isFinite(value)) return 5;
  return Math.min(10, Math.max(1, Math.round(value)));
}

export function treatmentLabel(
  treatment: SearchRuleTreatment,
): SearchTreatmentLabel {
  return TREATMENT_WORDS[treatment];
}

function ruleBrandLabel(rule: SearchRule): string {
  return rule.offer_name?.trim() || rule.offer_id;
}

export function countByTreatment(
  rules: readonly SearchRule[],
): Record<SearchRuleTreatment, number> {
  const counts: Record<SearchRuleTreatment, number> = {
    pinned: 0,
    boost: 0,
    blocked: 0,
  };
  for (const rule of rules) {
    counts[rule.treatment] += 1;
  }
  return counts;
}

export function filterRules(
  rules: readonly SearchRule[],
  {
    treatment,
    query,
  }: {
    treatment: SearchRuleTreatment | null;
    query: string;
  },
): SearchRule[] {
  const q = query.trim().toLowerCase();
  return rules.filter((rule) => {
    if (treatment && rule.treatment !== treatment) return false;
    if (!q) return true;
    const hay = [
      rule.offer_name ?? "",
      rule.offer_id,
      ...rule.keywords,
      TREATMENT_WORDS[rule.treatment],
    ]
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  });
}

export function searchRuleRows(rules: readonly SearchRule[]): SearchRuleRow[] {
  return rules.map((rule) => {
    const treatment = treatmentLabel(rule.treatment);
    const keywords = rule.keywords.filter(Boolean);
    return {
      id: rule.id,
      brandLabel: ruleBrandLabel(rule),
      partnerLine: rule.offer_id,
      keywordsLabel: keywords.length > 0 ? keywords.join(", ") : "—",
      treatment,
      treatmentTone: TREATMENT_TONES[treatment],
      weightLabel:
        rule.treatment === "boost" ? `Weight ${rule.weight ?? 5}` : null,
      activeLabel: rule.is_active ? "On" : "Off",
      activeTone: rule.is_active ? "positive" : "neutral",
    };
  });
}
