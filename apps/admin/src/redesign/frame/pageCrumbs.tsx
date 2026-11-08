"use client";

import { createContext, useContext, useEffect } from "react";

/**
 * Crumbs a page adds after the frame's own trail, for what only the page
 * knows: a member page ends "… › GoGoCash users › Somchai Jaidee".
 */
const PageCrumbsContext = createContext<(crumbs: readonly string[]) => void>(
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

/** Separates crumbs in the effect's key; no name contains it. */
const JOIN = "\u0000";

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
export function FramePageCrumbs({ crumbs }: { crumbs: readonly string[] }) {
  useFramePageCrumbs(crumbs);
  return null;
}

export function useFramePageCrumbs(crumbs: readonly string[]): void {
  const publish = useContext(PageCrumbsContext);
  const key = crumbs.join(JOIN);
  useEffect(() => {
    publish(key ? key.split(JOIN) : []);
    return () => publish([]);
  }, [publish, key]);
}
