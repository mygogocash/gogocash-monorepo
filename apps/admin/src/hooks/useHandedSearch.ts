"use client";

import { useState } from "react";

import {
  readLinkedSearch,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";

type Params = Parameters<typeof readLinkedSearch>[0];

/**
 * #5862 review L2: a search the top search box handed over (`?ref=`), read
 * once per address and then kept.
 *
 * The tab keeps only the last `LINKED_SEARCH_PARKED_MAX` searches typed into
 * the top search box, so the `?ref=` a page opened with can drop out of
 * memory while the page is still on screen. Reading it again on every render
 * would then lose the search at the page's next re-render (a sort change, a
 * finished fetch): a list would drop its filter and fetch every account, and
 * Find linked records would say the search was not kept. So the answer is
 * kept for as long as the address names the same search and `ref`, and read
 * again only when one of them changes (a new link, or Back and Forward).
 */
function useReadOncePerAddress<T>(
  params: Params,
  key: string,
  read: (params: Params) => T,
): T {
  const address = `${params?.get(key) ?? ""}\n${params?.get("ref") ?? ""}`;
  const [held, setHeld] = useState(() => ({ address, value: read(params) }));
  if (held.address === address) return held.value;
  // A new address: read it now, and keep that answer from here on.
  const next = { address, value: read(params) };
  setHeld(next);
  return next.value;
}

/** `readMemberListSearch`, read once per address (the Members and MyCashback lists). */
export function useMemberListSearch(
  params: Params,
): ReturnType<typeof readMemberListSearch> {
  return useReadOncePerAddress(params, "search", readMemberListSearch);
}

/** `readLinkedSearch`, read once per address (both Find linked records pages). */
export function useLinkedSearch(
  params: Params,
): ReturnType<typeof readLinkedSearch> {
  return useReadOncePerAddress(params, "q", readLinkedSearch);
}
