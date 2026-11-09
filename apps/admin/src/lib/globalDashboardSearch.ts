import type { DataWithdrawsList, Offer, RegularUser } from "@/types/api";
import {
  hasUniversalResults,
  isLinkedSearchQuery,
  type UniversalSearchClaim,
  type UniversalSearchConversion,
  type UniversalSearchMember,
  type UniversalSearchPayout,
  type UniversalSearchResult,
} from "@/lib/api/universalSearchApi";
import {
  linkedSearchHref,
  memberListSearchHref,
} from "@/lib/linkedSearchHandoff";

export type GlobalSearchMyCashbackHit = {
  _id: string;
  email?: string;
  firstName?: string;
  lastName?: string;
};

export type GlobalDashboardSearchResults = {
  users: RegularUser[];
  mycashbackUsers: GlobalSearchMyCashbackHit[];
  offers: Offer[];
  withdraws: DataWithdrawsList[];
  /**
   * #3132 linked member / partner record / claim / payout chains. Null when
   * the search was not run or failed (for example a custom role without one
   * of its read permissions), so the box simply shows the other groups.
   */
  universal: UniversalSearchResult | null;
};

const DEFAULT_PREVIEW_LIMIT = 5;

export type SearchGenerationGate = {
  begin: () => number;
  isCurrent: (seq: number) => boolean;
};

/** Ignore in-flight ⌘K catalog results after a newer query has started. */
export function createSearchGenerationGate(): SearchGenerationGate {
  let current = 0;
  return {
    begin() {
      current += 1;
      return current;
    },
    isCurrent(seq: number) {
      return seq === current;
    },
  };
}

type ListFn<T> = (query: {
  search: string;
  limit: number;
  page: number;
}) => Promise<{ data?: T[] | null }>;

export type GlobalDashboardSearchDeps = {
  getUsers: ListFn<RegularUser>;
  getOffers: ListFn<Offer>;
  getWithdraws: ListFn<DataWithdrawsList>;
  listMyCashbackUsers: (query: {
    page: number;
    limit: number;
    search: string;
  }) => Promise<{ data?: GlobalSearchMyCashbackHit[] | null }>;
  universalSearch?: (
    q: string,
    options?: { limit?: number },
  ) => Promise<UniversalSearchResult>;
};

function settledData<T>(
  result: PromiseSettledResult<{ data?: T[] | null }>,
): T[] {
  if (result.status !== "fulfilled") {
    return [];
  }
  return result.value.data ?? [];
}

export async function searchGlobalAdminCatalog(
  rawQuery: string,
  deps: GlobalDashboardSearchDeps,
  options?: { limit?: number },
): Promise<GlobalDashboardSearchResults> {
  const search = rawQuery.trim();
  const limit = options?.limit ?? DEFAULT_PREVIEW_LIMIT;
  if (!search) {
    return {
      users: [],
      mycashbackUsers: [],
      offers: [],
      withdraws: [],
      universal: null,
    };
  }

  const pageQuery = { search, limit, page: 1 };
  const [users, offers, withdraws, mycashbackUsers, universal] =
    await Promise.allSettled([
      deps.getUsers(pageQuery),
      deps.getOffers(pageQuery),
      deps.getWithdraws(pageQuery),
      deps.listMyCashbackUsers({ page: 1, limit, search }),
      // Only text the linked search can match exactly; a brand name or a
      // partial name never reaches it (no access-log row, no rate budget).
      deps.universalSearch && isLinkedSearchQuery(search)
        ? deps.universalSearch(search, { limit })
        : Promise.resolve(null),
    ]);

  return {
    users: settledData(users),
    offers: settledData(offers),
    withdraws: settledData(withdraws),
    mycashbackUsers: settledData(mycashbackUsers),
    universal: universal.status === "fulfilled" ? universal.value : null,
  };
}

export function resolveGlobalSearchHref(
  rawQuery: string,
  results: Pick<
    GlobalDashboardSearchResults,
    "users" | "mycashbackUsers" | "offers" | "withdraws" | "universal"
  >,
): string {
  const search = rawQuery.trim();
  if (hasUniversalResults(results.universal)) {
    return opsSearchHref(search);
  }
  if (results.users[0]?._id) {
    return `/users?highlight=${encodeURIComponent(results.users[0]._id)}`;
  }
  if (results.mycashbackUsers[0]) {
    return myCashbackSearchHref(search);
  }
  if (results.offers[0]?._id) {
    return `/brands/${encodeURIComponent(results.offers[0]._id)}`;
  }
  if (results.withdraws[0]?._id) {
    return `/withdraw/${encodeURIComponent(results.withdraws[0]._id)}`;
  }
  return usersSearchHref(search);
}

/**
 * #5862 P-L4: the Members list for what was typed. An exact member ID stays
 * as `?search=<id>`; an email, phone number or name is handed over in memory
 * (`?ref=`), as Find linked records does.
 */
export function usersSearchHref(query: string): string {
  return memberListSearchHref("/users", query);
}

/** #5862 P-L4: the MyCashback list for what was typed, by the same rule. */
export function myCashbackSearchHref(query: string): string {
  return memberListSearchHref("/users/mycashback", query);
}

/**
 * #3132 — the linked results page for a typed query. An exact ID stays in the
 * address; anything else (an email, a phone number, a name) is handed to the
 * page in memory, so it never sits in the address bar (#5796 L4).
 */
export function opsSearchHref(query: string): string {
  return linkedSearchHref(query);
}

/** The linked results page for a record ID the caller already holds. */
export function opsSearchIdHref(id: string): string {
  return `/ops-search?q=${encodeURIComponent(id.trim())}`;
}

/** The Conversions list, filtered to this one partner record. */
export function conversionSearchHref(hit: UniversalSearchConversion): string {
  return `/conversion?key=conversion_id&search=${encodeURIComponent(hit.conversion_id)}`;
}

/** Missing Conversions, with this claim's detail open. */
export function claimSearchHref(hit: UniversalSearchClaim): string {
  return `/missing-orders?claim=${encodeURIComponent(hit._id)}`;
}

/** The Members list, filtered to this member's id. */
export function memberSearchHref(member: UniversalSearchMember): string {
  return `/users?search=${encodeURIComponent(member._id)}`;
}

export function payoutHref(payout: UniversalSearchPayout): string {
  return `/withdraw/${encodeURIComponent(payout._id)}`;
}

export function myCashbackSearchLabel(user: {
  firstName?: string;
  lastName?: string;
  email?: string;
  _id: string;
}): string {
  const name = [user.firstName, user.lastName].filter(Boolean).join(" ").trim();
  return name || user.email || user._id;
}
