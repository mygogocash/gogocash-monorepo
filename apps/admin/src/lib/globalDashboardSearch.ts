import type { DataWithdrawsList, Offer, RegularUser } from "@/types/api";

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
    return { users: [], mycashbackUsers: [], offers: [], withdraws: [] };
  }

  const pageQuery = { search, limit, page: 1 };
  const [users, offers, withdraws, mycashbackUsers] = await Promise.allSettled([
    deps.getUsers(pageQuery),
    deps.getOffers(pageQuery),
    deps.getWithdraws(pageQuery),
    deps.listMyCashbackUsers({ page: 1, limit, search }),
  ]);

  return {
    users: settledData(users),
    offers: settledData(offers),
    withdraws: settledData(withdraws),
    mycashbackUsers: settledData(mycashbackUsers),
  };
}

export function resolveGlobalSearchHref(
  rawQuery: string,
  results: Pick<
    GlobalDashboardSearchResults,
    "users" | "mycashbackUsers" | "offers" | "withdraws"
  >,
): string {
  const search = rawQuery.trim();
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
  return `/users?search=${encodeURIComponent(search)}`;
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
