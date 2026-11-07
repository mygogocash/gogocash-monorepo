"use client";

import { useEffect } from "react";

/** The admin's name, last in every tab title. */
export const TITLE_SUFFIX = "GoGoCash Admin";

/**
 * The browser tab's title for a page (WCAG 2.4.2, #5705 P1-8):
 * `<page heading> · <record name if any> | GoGoCash Admin`. The one place that
 * spells it; every redesigned page's heading component calls
 * `useDocumentTitle`, so the title cannot drift from the H1.
 */
export function documentTitle(heading: string, record?: string | null): string {
  const name = record?.trim();
  return `${heading}${name ? ` · ${name}` : ""} | ${TITLE_SUFFIX}`;
}

/**
 * Sets `document.title` from the page's heading. The route's own metadata
 * title paints first and stays for pages with no redesigned heading.
 */
export function useDocumentTitle(
  heading: string,
  record?: string | null,
): void {
  const title = documentTitle(heading, record);
  useEffect(() => {
    document.title = title;
  }, [title]);
}
