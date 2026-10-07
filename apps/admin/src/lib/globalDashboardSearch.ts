import type { DataWithdrawsList, Offer, RegularUser } from "@/types/api";
import type {
  UniversalSearchClaimHit,
  UniversalSearchConversionHit,
  UniversalSearchResult,
} from "@/lib/api/universalSearchApi";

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
  /** #3132 linked order / claim / conversion hits from universal search. */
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

const EMPTY_UNIVERSAL: UniversalSearchResult = {
  query: "",
  chains: [],
  members: [],
  conversions: [],
  claims: [],
  taps: [],
  withdraws: [],
};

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
      deps.universalSearch
        ? deps.universalSearch(search, { limit })
        : Promise.resolve(EMPTY_UNIVERSAL),
    ]);

  return {
    users: settledData(users),
    offers: settledData(offers),
    withdraws: settledData(withdraws),
    mycashbackUsers: settledData(mycashbackUsers),
    universal:
      universal.status === "fulfilled" ? universal.value : EMPTY_UNIVERSAL,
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
  const universal = results.universal;
  if (
    universal &&
    (universal.chains.length > 0 ||
      universal.conversions.length > 0 ||
      universal.claims.length > 0)
  ) {
    return `/ops-search?q=${encodeURIComponent(search)}`;
  }
  if (results.users[0]?._id) {
    return `/users?highlight=${encodeURIComponent(results.users[0]._id)}`;
  }
  if (results.mycashbackUsers[0]) {
    return `/users/mycashback?search=${encodeURIComponent(search)}`;
  }
  if (results.offers[0]?._id) {
    return `/brands/${encodeURIComponent(results.offers[0]._id)}`;
  }
  if (results.withdraws[0]?._id) {
    return `/withdraw/${encodeURIComponent(results.withdraws[0]._id)}`;
  }
  return `/ops-search?q=${encodeURIComponent(search)}`;
}

export function conversionSearchHref(
  hit: UniversalSearchConversionHit,
): string {
  if (hit.adv_sub1) {
    return `/conversion?key=adv_sub1&search=${encodeURIComponent(hit.adv_sub1)}`;
  }
  return `/conversion?key=conversion_id&search=${encodeURIComponent(String(hit.conversion_id))}`;
}

export function claimSearchHref(hit: UniversalSearchClaimHit): string {
  if (hit.order_id) {
    return `/missing-orders?search=${encodeURIComponent(hit.order_id)}`;
  }
  return `/missing-orders?search=${encodeURIComponent(hit._id)}`;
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
