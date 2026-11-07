"use client";

import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef } from "react";

/** A change to the address: a value sets its key; null, undefined or "" removes it. */
export type AddressPatch = Readonly<
  Record<string, string | number | null | undefined>
>;

export type AddressView = {
  /** The address's query for this render. */
  params: URLSearchParams;
  /** `page`: a whole number from 1. Anything else reads as 1. */
  page: number;
  /** `open`: the open record's id, or null. A value that is not an id reads as null. */
  openId: string | null;
  /** Filters and page: rewrites this history entry. Takes a patch or a whole address. */
  replace: (to: string | AddressPatch) => void;
  /** A new view (a sub-page or a tab): a new history entry, so Back returns. */
  push: (href: string) => void;
  /** Opens a record: a new history entry, so Back closes it. */
  openRecord: (id: string) => void;
  /** Closes the open record without leaving the page. */
  closeRecord: () => void;
};

const PAGE_KEY = "page";
const RECORD_KEY = "open";
/** Mongo ids, and the mock's short ones (`w5`): never a name, an email or a phone. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A whole page number with no sign, spaces or exponent, under a million. */
const PAGE_NUMBER = /^[1-9]\d{0,5}$/;
/**
 * The history state of an entry that `openRecord` pushed: the entry behind it
 * is the same view with no record open, so closing can step Back to it.
 */
const OPENED_HERE = "ggcOpenedRecord";

function readPage(value: string | null): number | null {
  return value !== null && PAGE_NUMBER.test(value) ? Number(value) : null;
}

function readRecordId(value: string | null): string | null {
  return value !== null && RECORD_ID.test(value) ? value : null;
}

/** The current address with `patch` applied; page 1 is the default, so it is dropped. */
function patched(patch: AddressPatch): string {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(patch)) {
    if (
      value === null ||
      value === undefined ||
      value === "" ||
      (key === PAGE_KEY && String(value) === "1")
    ) {
      url.searchParams.delete(key);
    } else {
      url.searchParams.set(key, String(value));
    }
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function here(): string {
  const { pathname, search, hash } = window.location;
  return `${pathname}${search}${hash}`;
}

function openedHere(): unknown {
  const state: unknown = window.history.state;
  return state && typeof state === "object"
    ? (state as Record<string, unknown>)[OPENED_HERE]
    : undefined;
}

/**
 * The view in the address, for redesign queue and list pages (#5707 S13).
 *
 * The page reads its filters, page and open record from the address on every
 * render and writes them back through this hook, so a copied link reproduces
 * the view and Back steps through views:
 *
 * - `replace`: filters and page. It rewrites this history entry
 *   (`history.replaceState`), so picking through filters does not fill Back.
 * - `push`: a new view, such as a sub-page or a tab: a new entry.
 * - `openRecord`: a new entry with `open=<id>`, so Back closes the record and
 *   Back again steps through earlier views. Opening another record while one
 *   is open rewrites that entry, so one Back still closes the panel.
 * - `closeRecord`: steps Back when `openRecord` made this entry and nothing
 *   has rewritten it since; otherwise (a deep link, or a page change while
 *   open) it rewrites the entry without `open`, so closing never leaves the
 *   page and never undoes a change.
 *
 * Next's app router (14.1 and later) keeps `useSearchParams` in step with
 * `history.pushState` and `replaceState` and with Back and Forward, so no
 * write is a server round trip. Each write hands history a state object of
 * its own, never `history.state`: Next copies its tree into it, and skips that
 * sync for a state that already carries its `__NA` mark.
 *
 * Only ids and fixed words belong in the address, never search words, names,
 * emails or phones. `page` reads as a whole number from 1 and `open` as an id
 * (letters, digits, `_` and `-`, at most 64); anything else reads as the
 * default and is removed from the address. A well-formed id that is not in
 * the page's list is the page's call: look it up only in rows the server
 * already sent, never fetch it, and drop it with `replace({ open: null })`.
 */
export function useAddressView(): AddressView {
  const params = useSearchParams();
  const rawPage = params.get(PAGE_KEY);
  const rawOpen = params.get(RECORD_KEY);
  const page = readPage(rawPage) ?? 1;
  const openId = readRecordId(rawOpen);
  // A Back that `closeRecord` started and the browser has not answered yet.
  const closing = useRef<string | null>(null);

  const write = useCallback(
    (how: "push" | "replace", href: string, state: object = {}) => {
      if (how === "replace" && href === here()) return;
      if (how === "push") window.history.pushState(state, "", href);
      else window.history.replaceState(state, "", href);
    },
    [],
  );

  const replace = useCallback(
    (to: string | AddressPatch) =>
      write("replace", typeof to === "string" ? to : patched(to)),
    [write],
  );

  const push = useCallback((href: string) => write("push", href), [write]);

  const openRecord = useCallback(
    (id: string) => {
      if (readRecordId(id) === null) return;
      const current = readRecordId(
        new URLSearchParams(window.location.search).get(RECORD_KEY),
      );
      if (current === id) return;
      const href = patched({ [RECORD_KEY]: id });
      if (current === null) {
        write("push", href, { [OPENED_HERE]: id });
        return;
      }
      // One entry per open panel: the entry keeps its mark only if it had one.
      write("replace", href, openedHere() ? { [OPENED_HERE]: id } : {});
    },
    [write],
  );

  const closeRecord = useCallback(() => {
    const current = new URLSearchParams(window.location.search).get(RECORD_KEY);
    if (current === null || closing.current === current) return;
    if (openedHere() === current) {
      closing.current = current;
      window.history.back();
      return;
    }
    write("replace", patched({ [RECORD_KEY]: null }));
  }, [write]);

  useEffect(() => {
    if (closing.current !== rawOpen) closing.current = null;
  }, [rawOpen]);

  // A bad value falls back to its default and leaves the address.
  const badPage = rawPage !== null && page === 1;
  const badOpen = rawOpen !== null && openId === null;
  useEffect(() => {
    if (!badPage && !badOpen) return;
    replace({
      ...(badPage ? { [PAGE_KEY]: null } : {}),
      ...(badOpen ? { [RECORD_KEY]: null } : {}),
    });
  }, [badPage, badOpen, replace]);

  return useMemo(
    () => ({ params, page, openId, replace, push, openRecord, closeRecord }),
    [params, page, openId, replace, push, openRecord, closeRecord],
  );
}
