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
 * The titles the mounted headings ask for, oldest first. The newest one shows;
 * one shared watcher keeps it there, so two headings never take turns.
 */
type Claim = { title: string };
const claims: Claim[] = [];
let watcher: MutationObserver | null = null;
/** The title the route itself last wrote (its metadata), put back at the end. */
let routeTitle: string | null = null;

function wanted(): string | undefined {
  return claims[claims.length - 1]?.title;
}

function show(): void {
  const title = wanted();
  if (title !== undefined && document.title !== title) document.title = title;
}

/**
 * Next writes the route's metadata `<title>` into the head again on a soft
 * navigation, even one that only changes the query, and after this page's
 * effects have run (#5705 review round 1, H1: Withdraw > Pending, then a tab,
 * read "Withdraw requests" over the heading "Pending"). Any other title that
 * lands while a heading is mounted is the route's; remember it and put the
 * heading's back.
 */
function onHeadChange(): void {
  const title = wanted();
  if (title === undefined || document.title === title) return;
  routeTitle = document.title;
  document.title = title;
}

function claim(entry: Claim): void {
  if (claims.length === 0) {
    routeTitle = document.title;
    if (typeof MutationObserver !== "undefined") {
      watcher = new MutationObserver(onHeadChange);
      watcher.observe(document.head, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
  }
  claims.push(entry);
  show();
}

function release(entry: Claim): void {
  const index = claims.indexOf(entry);
  if (index === -1) return;
  claims.splice(index, 1);
  if (claims.length > 0) {
    show();
    return;
  }
  // A title the route wrote that the watcher has not been told of yet is the
  // next page's: it shows already, so leave it.
  watcher?.takeRecords();
  watcher?.disconnect();
  watcher = null;
  if (document.title === entry.title && routeTitle !== null) {
    document.title = routeTitle;
  }
  routeTitle = null;
}

/**
 * Sets `document.title` from the page's heading and keeps it there while the
 * heading is mounted. The route's own metadata title paints first, stays for
 * pages with no redesigned heading, and comes back when the heading goes.
 */
export function useDocumentTitle(
  heading: string,
  record?: string | null,
): void {
  const title = documentTitle(heading, record);
  useEffect(() => {
    const mine: Claim = { title };
    claim(mine);
    return () => release(mine);
  }, [title]);
}
