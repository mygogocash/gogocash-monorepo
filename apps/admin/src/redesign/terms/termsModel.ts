import {
  asNonEmptyParsed,
  buildUnifiedPolicySavePlan,
  parseStoredPolicy,
  type UnifiedPolicySavePlan,
} from "@/lib/policyPayload";
import { normalizePolicyCategoryName } from "@/lib/policyAggregateCommand";
import type { ResCategoryList } from "@/types/category";

/**
 * Page 38, Terms by category (#4226): the pure rules behind the list, the
 * edit pop-up and the save. The page and the dialog only draw what these
 * return.
 */

/**
 * The server's cap per language (`MAX_TRANSLATION_LENGTH` in
 * apps/api/src/policy/policy.service.ts), counted the server's way:
 * JavaScript `String.length`, so a Thai mark counts on its own.
 */
export const TERMS_MAX_CHARACTERS = 50_000;

export const TERMS_EMPTY_MESSAGE =
  "Write the terms in at least one language before you save.";

/**
 * The languages this page writes. Vietnamese is drawn on the board but the
 * server's list (`ALLOWED_POLICY_LOCALES`) has no "vi" yet, so the page
 * shows it greyed as Waiting on the server.
 */
export const TERMS_EDIT_LOCALES = ["th", "en"] as const;
export type TermsLocale = (typeof TERMS_EDIT_LOCALES)[number];

/** Every language the server stores, in the order the toast names them. */
const STORED_LOCALES = ["th", "en", "ja", "ko", "zh"] as const;

const LANGUAGE_NAMES: Record<string, string> = {
  th: "Thai",
  en: "English",
  ja: "Japanese",
  ko: "Korean",
  zh: "Chinese",
};

export function languageName(code: string): string {
  return LANGUAGE_NAMES[code] ?? code;
}

/** One row of `GET /policy/category-list`. */
export type CategoryPolicyEntry = {
  category_id: string;
  banner?: unknown;
  terms?: unknown;
  /** Mongo timestamps on the real API; the admin mock sends none. */
  updatedAt?: string | null;
};

export type TermsRow = {
  id: string;
  name: string;
  written: boolean;
  /** Words in the language written first; 0 when not written. */
  words: number;
  updatedAt: string | null;
  /** Language names with terms text, A to Z: ["English", "Thai"]. */
  languages: string[];
};

export type TermsFrame = "written" | "notWritten";

export type TermsText = Record<TermsLocale, string>;

export type TermsDraft = {
  terms: TermsText;
  banner: TermsText;
  /** A banner picture picked and not saved yet. */
  bannerFile: File | null;
};

export type TooLongField = {
  field: "terms" | "banner";
  locale: TermsLocale;
  /** `String.length` of the text. */
  length: number;
};

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** The categories the list shows: active ones and legacy ones with no status. */
export function activeTermsCategories(
  categories: readonly ResCategoryList[],
): ResCategoryList[] {
  return categories.filter(
    (category) =>
      !category.lifecycle_status || category.lifecycle_status === "active",
  );
}

/** Words as a reader counts them, Thai included (no spaces between words). */
function countWords(text: string, locale: string): number {
  const words = new Intl.Segmenter(locale, { granularity: "word" });
  let count = 0;
  for (const part of words.segment(text)) {
    if (part.isWordLike) count += 1;
  }
  return count;
}

/** The language written first: the stored one when it has text, else Thai, English, … */
function firstLanguage(
  stored: string,
  translations: Record<string, string>,
): string | null {
  if (hasText(translations[stored])) return stored;
  for (const code of STORED_LOCALES) {
    if (hasText(translations[code])) return code;
  }
  const other = Object.keys(translations).find((code) =>
    hasText(translations[code]),
  );
  return other ?? null;
}

function textLocales(translations: Record<string, string>): string[] {
  return Object.keys(translations).filter((code) =>
    hasText(translations[code]),
  );
}

export function buildTermsRows(
  categories: readonly ResCategoryList[],
  policies: readonly CategoryPolicyEntry[],
): TermsRow[] {
  const byCategory = new Map<string, CategoryPolicyEntry>();
  for (const policy of policies) {
    if (policy?.category_id) byCategory.set(String(policy.category_id), policy);
  }
  return categories.map((category) => {
    const policy = byCategory.get(category._id);
    const terms = parseStoredPolicy(policy?.terms);
    const first = firstLanguage(terms.primary_locale, terms.translations);
    const written = first !== null;
    return {
      id: category._id,
      name: category.name,
      written,
      words: first ? countWords(terms.translations[first], first) : 0,
      updatedAt:
        written && typeof policy?.updatedAt === "string"
          ? policy.updatedAt
          : null,
      languages: textLocales(terms.translations)
        .map(languageName)
        .sort((a, b) => a.localeCompare(b, "en")),
    };
  });
}

/** "English, Thai". */
export function languagesLine(languages: readonly string[]): string {
  return languages.join(", ");
}

/** "Thai", "Thai and English", "Thai, English and Japanese". */
export function savedLanguagesLine(
  translations: Record<string, string>,
): string {
  const codes = textLocales(translations).sort(
    (a, b) => localeOrder(a) - localeOrder(b),
  );
  const names = codes.map(languageName);
  if (names.length < 2) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function localeOrder(code: string): number {
  const index = (STORED_LOCALES as readonly string[]).indexOf(code);
  return index === -1 ? STORED_LOCALES.length : index;
}

export function termsFrameCounts(rows: readonly TermsRow[]): {
  written: number;
  notWritten: number;
} {
  const written = rows.filter((row) => row.written).length;
  return { written, notWritten: rows.length - written };
}

export function filterTermsRows(
  rows: readonly TermsRow[],
  { frame, search }: { frame: TermsFrame | null; search: string },
): TermsRow[] {
  const needle = search.trim().toLocaleLowerCase();
  return rows.filter((row) => {
    if (frame === "written" && !row.written) return false;
    if (frame === "notWritten" && row.written) return false;
    return needle ? row.name.toLocaleLowerCase().includes(needle) : true;
  });
}

function editableText(raw: unknown): TermsText {
  const { translations } = parseStoredPolicy(raw);
  return {
    th: typeof translations.th === "string" ? translations.th : "",
    en: typeof translations.en === "string" ? translations.en : "",
  };
}

export function draftFromPolicy(
  policy: CategoryPolicyEntry | undefined,
): TermsDraft {
  return {
    terms: editableText(policy?.terms),
    banner: editableText(policy?.banner),
    bannerFile: null,
  };
}

function changedLocales(next: TermsText, saved: TermsText): TermsLocale[] {
  return TERMS_EDIT_LOCALES.filter((code) => next[code] !== saved[code]);
}

/** Each changed box (terms or banner text, per language) and a picked picture count once. */
export function draftChangeCount(
  draft: TermsDraft,
  baseline: TermsDraft,
): number {
  return (
    changedLocales(draft.terms, baseline.terms).length +
    changedLocales(draft.banner, baseline.banner).length +
    (draft.bannerFile ? 1 : 0)
  );
}

/** The first box over the server's cap, terms before banner, Thai before English. */
export function firstTooLong(draft: TermsDraft): TooLongField | null {
  for (const field of ["terms", "banner"] as const) {
    for (const locale of TERMS_EDIT_LOCALES) {
      const length = draft[field][locale].length;
      if (length > TERMS_MAX_CHARACTERS) return { field, locale, length };
    }
  }
  return null;
}

/**
 * The server's copy with only the languages this admin changed laid over it.
 * Every other language, Japanese, Korean and Chinese included, stays as the
 * server holds it now, so a save never puts back text this tab read earlier.
 */
function mergedTranslations(
  raw: unknown,
  text: TermsText,
  changed: readonly TermsLocale[],
): Record<string, string> {
  const merged = { ...parseStoredPolicy(raw).translations };
  for (const code of changed) merged[code] = text[code];
  return merged;
}

/** The terms in every language after the save, for the toast's language line. */
export function termsAfterSave(
  policy: CategoryPolicyEntry | undefined,
  baseline: TermsDraft,
  draft: TermsDraft,
): Record<string, string> {
  return mergedTranslations(
    policy?.terms,
    draft.terms,
    changedLocales(draft.terms, baseline.terms),
  );
}

/**
 * The save writes the category name the way the server stores it (NFKC, one
 * space between words). A name that would change is renamed on Category, not
 * quietly here, because brands are matched to a category by its name.
 */
export function termsNameProblem(name: string): string | null {
  const normalized = normalizePolicyCategoryName(name);
  if (normalized === name) return null;
  return `Saving terms here would rename “${name}” to “${normalized}”. Rename it on Category first.`;
}

function hasAnyText(draft: TermsDraft): boolean {
  return TERMS_EDIT_LOCALES.some(
    (code) => draft.terms[code] !== "" || draft.banner[code] !== "",
  );
}

/**
 * A box this admin changed that the server changed too since Edit: saving
 * would overwrite someone else's newer text, so the save is refused. A box
 * the server changed to the very same text is not a conflict. Terms deleted
 * since Edit (Delete content on the classic tab) are refused too, rather than
 * asking for terms that are still on screen (review round 2, finding 3).
 */
function saveConflict(
  policy: CategoryPolicyEntry | undefined,
  baseline: TermsDraft,
  draft: TermsDraft,
): string | null {
  if (!policy && hasAnyText(baseline)) {
    return "The saved terms were deleted after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.";
  }
  const saved = draftFromPolicy(policy);
  for (const field of ["terms", "banner"] as const) {
    for (const code of changedLocales(draft[field], baseline[field])) {
      const now = saved[field][code];
      if (now !== baseline[field][code] && now !== draft[field][code]) {
        const what = field === "terms" ? "terms" : "banner text";
        return `The saved ${languageName(code)} ${what} changed after you pressed Edit. Copy your text, press Discard, and press Edit again to start from the saved copy.`;
      }
    }
  }
  return null;
}

function block(raw: unknown, text: TermsText, changed: readonly TermsLocale[]) {
  const stored = parseStoredPolicy(raw);
  const translations = mergedTranslations(raw, text, changed);
  return asNonEmptyParsed({
    primary_locale:
      firstLanguage(stored.primary_locale, translations) ??
      stored.primary_locale,
    translations,
    // An edit on this page is the admin's own text: the classic editor's
    // template hints no longer describe it.
    contentSource: "custom",
    templateId: null,
    additionalTerms: {},
  });
}

/**
 * The `policy` part of `PUT /policy/aggregate`. `policy` is the server's copy
 * read right before the save, and `baseline` the copy Edit started from: only
 * the changed boxes are laid over the server's copy, and only changed blocks
 * are sent, so the other block is never overwritten. A box someone else
 * changed since Edit is refused. Terms can never be emptied here: a category
 * with no terms yet needs them first, and a written one keeps text in at
 * least one language.
 */
export function buildTermsSavePlan({
  categoryId,
  policy,
  baseline,
  draft,
}: {
  categoryId: string;
  policy: CategoryPolicyEntry | undefined;
  baseline: TermsDraft;
  draft: TermsDraft;
}): UnifiedPolicySavePlan {
  const conflict = saveConflict(policy, baseline, draft);
  if (conflict) return { ok: false, message: conflict };
  const isNewPolicy = !policy;
  const termsChanged = changedLocales(draft.terms, baseline.terms);
  const bannerChanged = changedLocales(draft.banner, baseline.banner);
  const termsDirty = termsChanged.length > 0;
  const bannerDirty = bannerChanged.length > 0;
  const termsParsed = block(policy?.terms, draft.terms, termsChanged);
  const bannerParsed = block(policy?.banner, draft.banner, bannerChanged);
  if (!termsParsed && (isNewPolicy || termsDirty)) {
    return { ok: false, message: TERMS_EMPTY_MESSAGE };
  }
  return buildUnifiedPolicySavePlan({
    categoryId,
    isNewPolicy,
    termsDirty,
    bannerDirty,
    termsParsed,
    bannerParsed,
  });
}
