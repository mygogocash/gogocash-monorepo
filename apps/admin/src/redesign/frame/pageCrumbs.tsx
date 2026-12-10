"use client";

import { createContext, useContext, useEffect } from "react";

import type { FrameCrumb } from "./frameNav";

/**
 * A crumb a page adds: its words, or its words and the page it opens. A
 * member's name opens the member's hub on each section page (review r2 on
 * #8894, L2); the last crumb is the page you are on, so it stays words.
 */
export type PageCrumb = string | FrameCrumb;

/**
 * Crumbs a page adds after the frame's own trail, for what only the page
 * knows: a member page ends "… › GoGoCash users › Somchai Jaidee".
 */
const PageCrumbsContext = createContext<(crumbs: readonly PageCrumb[]) => void>(
  () => undefined,
);

export const PageCrumbsProvider = PageCrumbsContext.Provider;

/**
 * The menu item a page lives under when its address says otherwise. The
 * breadcrumb and the menu show where a page lives, not how it was reached
 * (owner, 25 Oct 2026): a member opened from Withdraw requests is still under
 * Members › GoGoCash users; its back link is what returns to the list.
 */
const PagePlaceContext = createContext<(path: string | null) => void>(
  () => undefined,
);

export const PagePlaceProvider = PagePlaceContext.Provider;

export function useFramePagePlace(path: string | null): void {
  const publish = useContext(PagePlaceContext);
  useEffect(() => {
    publish(path);
    return () => publish(null);
  }, [publish, path]);
}

/**
 * `useFramePageCrumbs` for a page that learns its crumbs after an early
 * return (a loading or error block), where a hook cannot go: render this in
 * the loaded page's markup.
 */
export function FramePageCrumbs({ crumbs }: { crumbs: readonly PageCrumb[] }) {
  useFramePageCrumbs(crumbs);
  return null;
}

export function useFramePageCrumbs(crumbs: readonly PageCrumb[]): void {
  const publish = useContext(PageCrumbsContext);
  // The crumbs' JSON keys the effect, so a new array holding the same crumbs
  // publishes nothing new.
  const key = JSON.stringify(crumbs);
  useEffect(() => {
    publish(JSON.parse(key) as PageCrumb[]);
    return () => publish([]);
  }, [publish, key]);
}
