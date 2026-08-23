import { useMemo } from "react";

import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import {
  profileHubMenuItems,
  webDesktopFooter,
} from "@mobile/design/webDesignParity";
import { useLocale, useRegion } from "@mobile/i18n/LocaleProvider";
import { useAppChrome } from "@mobile/navigation/appChrome";
import {
  filterChromeProfileMenuItems,
  resolveBottomNavMarket,
} from "@mobile/navigation/bottomNavMarketItems";
import { useLegalDocumentIndex } from "./useLegalDocumentIndex";
import type { LegalDocumentSummary } from "./runtimeLegalDocuments";

// Every app locale; legal documents carry en/th labels only, so any other
// locale (vi, M2) reads the English label until translated legal documents
// exist for it (terms-vn is a separate M2 work item).
type LegalLocale = "en" | "th" | "vi";
type NavigationItem = {
  activePrefix?: string;
  /**
   * #1344 — a grouped row is active for ANY of its children's routes, which a
   * single prefix cannot express. Only the legal group sets this today.
   */
  activePrefixes?: readonly string[];
  external?: true;
  href: string;
  label: string;
};
type FooterSection = {
  items: NavigationItem[];
  title: string;
};

function legalHref(slug: string): string {
  if (slug === "terms-of-service") return "/terms-of-service";
  if (slug === "privacy-notice") return "/privacy-notice";
  return `/legal/${slug}`;
}

/** Where the document index lives; every published document sits under it. */
const LEGAL_DOCUMENT_INDEX_HREF = "/legal";

const CANONICAL_LEGAL_HREFS = new Set([
  "/privacy-notice",
  "/term-of-use",
  "/terms-of-service",
]);

function legalLabel(
  document: LegalDocumentSummary,
  locale: LegalLocale,
): string {
  return locale === "th"
    ? document.navigation.labelTh
    : document.navigation.labelEn;
}

function appendBeforeExternal(
  items: NavigationItem[],
  additions: NavigationItem[],
): NavigationItem[] {
  const firstExternal = items.findIndex((item) => item.external === true);
  const insertionIndex = firstExternal === -1 ? items.length : firstExternal;
  return [
    ...items.slice(0, insertionIndex),
    ...additions,
    ...items.slice(insertionIndex),
  ];
}

export function mergeLegalProfileMenuItems(
  staticItems: readonly NavigationItem[],
  documents: readonly LegalDocumentSummary[],
  locale: LegalLocale,
): NavigationItem[] {
  // The hook supplies the bundled documents as its loading/offline fallback.
  // Once the API index resolves, its visibility and labels are authoritative.
  const items = staticItems
    .filter((item) => !CANONICAL_LEGAL_HREFS.has(item.href))
    .map((item) => ({ ...item }));
  const existingHrefs = new Set(items.map((item) => item.href));
  const additions = documents
    .filter((document) => document.navigation.profile)
    .map((document) => ({
      activePrefix: legalHref(document.slug),
      href: legalHref(document.slug),
      label: legalLabel(document, locale),
    }))
    .filter((item) => {
      if (existingHrefs.has(item.href)) return false;
      existingHrefs.add(item.href);
      return true;
    });
  return appendBeforeExternal(items, additions);
}

export function mergeLegalFooterSections(
  staticSections: readonly {
    readonly items: readonly NavigationItem[];
    readonly title: string;
  }[],
  documents: readonly LegalDocumentSummary[],
  locale: LegalLocale,
): FooterSection[] {
  return staticSections.map((section) => {
    const items = section.items
      .filter((item) => !CANONICAL_LEGAL_HREFS.has(item.href))
      .map((item) => ({ ...item }));
    if (section.title !== "Resources") return { items, title: section.title };
    const existingHrefs = new Set(items.map((item) => item.href));
    const additions = documents
      .filter((document) => document.navigation.footer)
      .map((document) => ({
        href: legalHref(document.slug),
        label: legalLabel(document, locale),
      }))
      .filter((item) => {
        if (existingHrefs.has(item.href)) return false;
        existingHrefs.add(item.href);
        return true;
      });
    return { items: [...items, ...additions], title: section.title };
  });
}

/** #1344 — the single profile row that now fronts every legal destination. */
export const LEGAL_GROUP_HREF = "/legal-terms";
/**
 * Split the legal menu into the row a member CHANGES and the rows they READ (founder call
 * 2026-08-14).
 *
 * The predicate is the ROUTE, deliberately, not a list of known labels. Documents are
 * merged from a backend index, so the menu can grow at any time — and a hardcoded list
 * would drop every new document into the wrong group, silently, only in production. Where
 * a row goes is the one thing a new document is guaranteed to have.
 *
 * Anything that is not a document route counts as a choice. That is the safer default: a
 * setting listed under Documents is merely odd, whereas a document under "Your choices"
 * tells the member it is something they can change.
 */
export function isLegalDocumentHref(href: string): boolean {
  return (
    href === LEGAL_DOCUMENT_INDEX_HREF ||
    href.startsWith(`${LEGAL_DOCUMENT_INDEX_HREF}/`) ||
    CANONICAL_LEGAL_HREFS.has(href)
  );
}

export function partitionLegalGroupChildren(
  items: readonly NavigationItem[],
): { choices: NavigationItem[]; documents: NavigationItem[] } {
  const choices: NavigationItem[] = [];
  const documents: NavigationItem[] = [];
  for (const item of items) {
    (isLegalDocumentHref(item.href) ? documents : choices).push(item);
  }
  return { choices, documents };
}

export const LEGAL_GROUP_LABEL = "GoGoCash Terms and Conditions";

/**
 * Legal rows are not a fixed list: `mergeLegalProfileMenuItems` appends every
 * published document whose index marks `navigation.profile`, so the set grows
 * whenever legal publishes something. Membership is therefore decided by route
 * shape, not by matching four hard-coded labels — a new document lands inside
 * the group automatically instead of reappearing as a loose top-level row.
 */
function isLegalNavigationItem(item: NavigationItem): boolean {
  if (item.external === true) {
    return false;
  }
  return (
    item.href === "/privacy-center" ||
    item.href === "/legal" ||
    item.href.startsWith("/legal/") ||
    CANONICAL_LEGAL_HREFS.has(item.href)
  );
}

/**
 * Collapse the legal rows into one parent, keeping the position the first legal
 * row occupied so the surrounding menu order is untouched. Returns the children
 * too — the group page renders exactly what was removed from the menu, so the
 * two can never drift.
 */
export function groupLegalProfileMenuItems(
  items: readonly NavigationItem[],
): { children: NavigationItem[]; items: NavigationItem[] } {
  const children = items.filter(isLegalNavigationItem);
  if (children.length === 0) {
    return { children, items: items.map((item) => ({ ...item })) };
  }

  const rest = items.filter((item) => !isLegalNavigationItem(item));
  // Everything before the first legal row is non-legal, so its index in the
  // original list is also its index in `rest`.
  const insertAt = items.findIndex(isLegalNavigationItem);
  const parent: NavigationItem = {
    activePrefix: LEGAL_GROUP_HREF,
    activePrefixes: [
      LEGAL_GROUP_HREF,
      ...children.map((child) => child.activePrefix ?? child.href),
    ],
    href: LEGAL_GROUP_HREF,
    label: LEGAL_GROUP_LABEL,
  };

  return {
    children,
    items: [...rest.slice(0, insertAt), parent, ...rest.slice(insertAt)],
  };
}

export function useLegalProfileMenuItems(): NavigationItem[] {
  const { locale } = useLocale();
  const { region } = useRegion();
  const session = useMobileSessionSnapshot();
  const chrome = useAppChrome(
    resolveBottomNavMarket(
      typeof session?.market === "string" ? session.market : undefined,
      region,
    ),
  );
  const documents = useLegalDocumentIndex();
  return useMemo(
    () =>
      filterChromeProfileMenuItems(
        groupLegalProfileMenuItems(
          mergeLegalProfileMenuItems(profileHubMenuItems, documents, locale),
        ).items,
        chrome,
      ),
    [chrome, documents, locale],
  );
}

/** The rows shown inside `GoGoCash Terms and Conditions`. */
export function useLegalGroupChildren(): NavigationItem[] {
  const { locale } = useLocale();
  const documents = useLegalDocumentIndex();
  return useMemo(
    () =>
      groupLegalProfileMenuItems(
        mergeLegalProfileMenuItems(profileHubMenuItems, documents, locale),
      ).children,
    [documents, locale],
  );
}

export function useLegalFooterSections(): FooterSection[] {
  const { locale } = useLocale();
  const documents = useLegalDocumentIndex();
  return useMemo(
    () =>
      mergeLegalFooterSections(webDesktopFooter.sections, documents, locale),
    [documents, locale],
  );
}
