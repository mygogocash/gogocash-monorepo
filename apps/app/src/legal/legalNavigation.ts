import { useMemo } from "react";

import { useLocale } from "@mobile/i18n/LocaleProvider";
import {
  profileHubMenuItems,
  webDesktopFooter,
} from "@mobile/design/webDesignParity";
import { useLegalDocumentIndex } from "./useLegalDocumentIndex";
import type { LegalDocumentSummary } from "./runtimeLegalDocuments";

type LegalLocale = "en" | "th";
type NavigationItem = {
  activePrefix?: string;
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

export function useLegalProfileMenuItems(): NavigationItem[] {
  const { locale } = useLocale();
  const documents = useLegalDocumentIndex();
  return useMemo(
    () => mergeLegalProfileMenuItems(profileHubMenuItems, documents, locale),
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
