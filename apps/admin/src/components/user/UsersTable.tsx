"use client";

import React, { useState, useEffect, useRef } from "react";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { useApi } from "@/hooks/useApi";
import { Offer, RegularUser, UsersQuery } from "@/types/api";
import FormUpdate from "./FormUpdate";
import { UserForm } from "@/types/user";
import ViewMyCashback from "./ViewMyCashback";
import { useRouter, useSearchParams } from "next/navigation";
import { devError } from "@/lib/devConsole";
import { LINKED_SEARCH_NOT_KEPT } from "@/lib/linkedSearchHandoff";
import { useMemberListSearch } from "@/hooks/useHandedSearch";
import CopyButton from "@/components/ui/CopyButton";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import NoData from "@/components/common/NoData";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import SearchBar from "@/components/ui/button/SearchBar";
import { planCycle, CYCLE_LABEL, CYCLE_BADGE } from "@/lib/subscriptionCycle";
import { tierFromScore, CREDIT_TIER_BADGE } from "@/lib/creditTier";
import { isCreditScoreEnabled, isGoGoPassEnabled } from "@/config/featureFlags";
import {
  hasInvalidMarketParam,
  marketCellLabel,
  parseMarketFilter,
  pathWithMarket,
} from "@/lib/marketFilter";
import { usePermissions } from "@/hooks/usePermissions";
import { useLiveMarketFilterOptions } from "@/hooks/useLiveMarketFilterOptions";
import { canFetchForCountrySet } from "@/lib/rbac";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import {
  AdminListCard,
  type AdminListCardFact,
} from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { isAdminDesignMixOn } from "@/config/adminDesignMix";
import UsersScrollRegion from "./UsersScrollRegion";
import {
  FRAMED_USERS_LIST,
  type UsersListClasses as ClassSet,
} from "@/redesign/framedClassic";

/** Users-table filter dimension; each maps to a second-dropdown value set. */
type FilterDim = "tier" | "membership" | "subscription";

/** Label shown in the dimension dropdown for each filter dimension. */
const DIM_LABEL: Record<FilterDim, string> = {
  tier: "Credit Tier",
  membership: "Membership",
  subscription: "Subscription",
};

/** Second-dropdown options per dimension ([value, label]); "" = no filter. */
const FILTER_VALUES: Record<FilterDim, [string, string][]> = {
  tier: [
    ["", "All tiers"],
    ["bronze", "Bronze"],
    ["silver", "Silver"],
    ["gold", "Gold"],
    ["platinum", "Platinum"],
  ],
  membership: [
    ["", "All memberships"],
    ["Basic", "Basic"],
    ["GoGoPass Plus", "GoGoPass Plus"],
  ],
  subscription: [
    ["", "All subscriptions"],
    ["monthly", "Monthly"],
    ["annual", "Annually"],
    ["none", "Not subscribed"],
  ],
};

/** The classic page as it is today (frame off): not one class changes. */
const CLASSIC: ClassSet = {
  actionButton: "",
  card: "rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]",
  title: "text-base font-medium text-gray-800 dark:text-white/90",
  sub: "mt-1 text-sm text-gray-500 dark:text-gray-400",
  label: "flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400",
  content:
    "border-t border-gray-100 p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.02]",
  table: "min-w-full divide-y divide-gray-200 dark:divide-gray-700",
  thead: "bg-gray-50 dark:bg-white/[0.02]",
  th: "px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400",
  tbody:
    "divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900",
  row: "cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800",
  td: "px-6 py-4 whitespace-nowrap",
  tdEmail: "px-6 py-4 whitespace-nowrap",
  tdText:
    "px-6 py-4 text-sm whitespace-nowrap text-gray-900 dark:text-gray-100",
  tdAction: "relative px-6 py-4 text-sm font-medium whitespace-nowrap",
  text: "text-sm text-gray-900 dark:text-gray-100",
  name: "text-sm font-medium text-gray-900 dark:text-gray-100",
  meta: "flex items-center text-xs text-gray-500 dark:text-gray-400",
  metaValue: "",
  avatar:
    "flex h-10 w-10 items-center justify-center rounded-full bg-gray-300 dark:bg-white/[0.03]",
  avatarText: "text-sm font-medium text-gray-700 dark:text-gray-200",
  rolePill:
    "inline-flex rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200",
  plainPill:
    "bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-300",
  scroll: ADMIN_TABLE_SCROLL_CLASS,
};

/**
 * Inside the frame an address may break once, in front of its "@", and
 * nowhere else (#5809 r1 M1). The text is unchanged: a <wbr> adds no
 * character, so a screen reader, a search and a copy read the whole address.
 */
function emailWithBreak(email: string | undefined): React.ReactNode {
  const at = email ? email.lastIndexOf("@") : -1;
  if (!email || at <= 0) return email;
  return (
    <>
      {email.slice(0, at)}
      <wbr />
      {email.slice(at)}
    </>
  );
}

export default function UsersTable() {
  const framed = isAdminDesignMixOn("frame");
  const c: ClassSet = framed ? FRAMED_USERS_LIST : CLASSIC;
  const tone = framed ? "ggc" : "classic";
  // A plain function, not a component, so the region keeps its scroll
  // position across renders.
  const scrollRegion = (children: React.ReactNode) =>
    framed ? (
      <UsersScrollRegion label="GoGoCash users" className={c.scroll}>
        {children}
      </UsersScrollRegion>
    ) : (
      <div className={c.scroll}>{children}</div>
    );
  // Pre-launch feature-flag gating (build-time constants; see featureFlags.ts).
  // Credit tier is gated by NEXT_PUBLIC_ENABLE_CREDIT_SCORE; membership +
  // subscription by NEXT_PUBLIC_ENABLE_GOGOPASS. `availableDims` is the set of
  // filter dimensions whose flag is on — it drives both the dimension dropdown
  // and the default `filterDim`, so a hidden dimension can never be selected.
  const creditScoreEnabled = isCreditScoreEnabled();
  const goGoPassEnabled = isGoGoPassEnabled();
  const availableDims: FilterDim[] = [
    ...(creditScoreEnabled ? (["tier"] as FilterDim[]) : []),
    ...(goGoPassEnabled ? (["membership", "subscription"] as FilterDim[]) : []),
  ];

  const searchParams = useSearchParams();
  const { loading, error, getUsers, clearError } = useApi();
  const [isLoading, setIsLoading] = useState(false);
  const [form, setForm] = useState<UserForm>({
    id: "",
    mobile: "",
    username: "",
    email: "",
    address: "",
    birthdate: "",
    country: "",
    gender: "",
  });
  const [openModal, setOpenModal] = useState<Offer | boolean>(false);
  const [openModalView, setOpenModalView] = useState<boolean>(false);
  const router = useRouter();
  const { countrySet = "all" } = usePermissions();
  const { options: marketFilterOptions } = useLiveMarketFilterOptions();
  const [users, setUsers] = useState<RegularUser[]>([]);
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 12,
    total: 0,
    totalPages: 1,
  });
  // #1890 — the market scope lives in the URL so a filtered view is linkable
  // and survives a refresh, exactly as it does on the withdrawals list.
  const rawMarketParam = searchParams.get("market");
  const marketFromUrl = parseMarketFilter(rawMarketParam);
  // #5862 P-L4: `?search=<id>`, or a typed email, phone or name the top
  // search handed over in memory (`?ref=`); `lost` after a reload. Read once
  // per address, so a search the tab later drops from memory is not reported
  // as lost while this list still holds it (#5862 review L2).
  const handedSearch = useMemberListSearch(searchParams);
  const [query, setQuery] = useState<UsersQuery>(() => ({
    limit: 12,
    page: 1,
    search: handedSearch.search,
    sort: "newest",
    market: marketFromUrl,
  }));
  // Default to the first visible dimension so the dropdown never starts on a
  // flag-hidden one ("tier" is the fallback only when nothing is available,
  // in which case the whole filter group is not rendered).
  const [filterDim, setFilterDim] = useState<FilterDim>(
    () => availableDims[0] ?? "tier",
  );

  // Guards: ignore out-of-order responses; debounce free-text search.
  const reqIdRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Fetch users
  const fetchUsersWithQuery = async (queryToUse: UsersQuery) => {
    if (!canFetchForCountrySet(countrySet)) {
      setUsers([]);
      setPagination({
        page: 1,
        limit: queryToUse.limit ?? 12,
        total: 0,
        totalPages: 0,
      });
      return;
    }
    const reqId = ++reqIdRef.current;
    try {
      const response = await getUsers(queryToUse);
      if (reqId !== reqIdRef.current) return; // a newer request superseded this
      setUsers(response.data);
      setPagination(response.pagination);
    } catch (err) {
      if (reqId === reqIdRef.current) devError("Failed to fetch users:", err);
    }
  };

  const fetchUsers = async (newQuery?: UsersQuery) => {
    const queryToUse = newQuery ?? query;
    await fetchUsersWithQuery(queryToUse);
  };

  // Apply ?search= from URL on mount (initial query state includes it).
  useEffect(() => {
    queueMicrotask(() => {
      void fetchUsersWithQuery(query);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Strip an unlaunched ?market= so the address bar matches what is shown.
  // Without this the operator reads a full, unfiltered list under a URL that
  // claims `?market=SG`, and sharing the link passes the claim along.
  useEffect(() => {
    if (!hasInvalidMarketParam(rawMarketParam)) return;
    router.replace(pathWithMarket("/users", searchParams, undefined), {
      scroll: false,
    });
  }, [rawMarketParam, router, searchParams]);

  // Keep query.market aligned with the URL during render (React's "adjust
  // state when a prop changes" — avoids a setState-in-effect lint failure).
  const [prevMarketFromUrl, setPrevMarketFromUrl] = useState(marketFromUrl);
  if (marketFromUrl !== prevMarketFromUrl) {
    setPrevMarketFromUrl(marketFromUrl);
    setQuery((prev) => ({ ...prev, page: 1, market: marketFromUrl }));
  }

  // The URL is the single source of truth for the market, so the fetch lives
  // here and NOT in the change handler — doing both double-fetches and makes
  // the table flicker between two loading states.
  const skipMarketFetchOnMount = useRef(true);
  useEffect(() => {
    if (skipMarketFetchOnMount.current) {
      skipMarketFetchOnMount.current = false;
      return;
    }
    void fetchUsersWithQuery({ ...query, page: 1, market: marketFromUrl });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- URL filter only
  }, [marketFromUrl]);

  // Close actions dropdown when clicking outside

  // Handle search (debounced; latest response wins via reqIdRef)
  const handleSearch = (searchValue: string) => {
    const newQuery = { ...query, search: searchValue, page: 1 };
    setQuery(newQuery);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = setTimeout(() => fetchUsers(newQuery), 300);
  };

  useEffect(() => {
    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, []);

  // Handle filter change (dimension + value); reset to first page on change.
  const applyFilter = (dim: FilterDim, value: string) => {
    const newQuery: UsersQuery = {
      ...query,
      tier: undefined,
      membership: undefined,
      subscription: undefined,
      page: 1,
    };
    if (value) newQuery[dim] = value;
    setQuery(newQuery);
    fetchUsers(newQuery);
  };
  const handleDimChange = (dim: FilterDim) => {
    setFilterDim(dim);
    applyFilter(dim, ""); // reset to "All" when the dimension changes
  };

  const handleMarketFilter = (value: string) => {
    // URL-only, like the withdrawals list — the marketFromUrl effect syncs the
    // query and fetches exactly once.
    router.replace(
      pathWithMarket("/users", searchParams, parseMarketFilter(value)),
      { scroll: false },
    );
  };

  // Handle pagination
  const handlePageChange = (newPage: number) => {
    const newQuery = { ...query, page: newPage };
    setQuery(newQuery);
    fetchUsers(newQuery);
  };

  const cardList = useAdminCardList();

  // Only the member ID and fixed words go in the address, never a name or an
  // email (redesign/ui/useAddressView.ts). The detail page's header reads the
  // name from the member record it loads by that ID.
  const navigateToUserInfo = (
    user: RegularUser,
    opts?: { editUser?: boolean },
  ) => {
    const params = new URLSearchParams({ from: "users" });
    if (opts?.editUser) params.set("editUser", "1");
    router.push(`/withdraw/${user._id}?${params.toString()}`);
  };

  return (
    <div className={c.card}>
      {/* Header */}
      <FormUpdate
        fetchData={fetchUsers}
        openModal={openModal}
        setOpenModal={setOpenModal}
        form={form}
        setForm={setForm}
        isLoading={isLoading}
        setIsLoading={setIsLoading}
      />
      <ViewMyCashback
        id={form.id}
        openModal={Boolean(openModalView)}
        setOpenModal={setOpenModalView}
      />
      <div className="flex flex-col gap-3 px-4 py-5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-6">
        <div className="shrink-0">
          {framed ? (
            <h2 className={c.title}>GoGoCash users</h2>
          ) : (
            <h3 className={c.title}>GoGoCash users</h3>
          )}
          <p className={c.sub}>Total: {pagination.total} users</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {availableDims.length > 0 && (
            <>
              <label className={c.label}>
                Sort by
                <SortByDropdown
                  tone={tone}
                  value={filterDim}
                  onChange={(e) => handleDimChange(e.target.value as FilterDim)}
                  aria-label="Filter dimension"
                >
                  {availableDims.map((dim) => (
                    <option key={dim} value={dim}>
                      {DIM_LABEL[dim]}
                    </option>
                  ))}
                </SortByDropdown>
              </label>
              <SortByDropdown
                tone={tone}
                value={query[filterDim] ?? ""}
                onChange={(e) => applyFilter(filterDim, e.target.value)}
                aria-label="Filter value"
              >
                {FILTER_VALUES[filterDim].map(([value, label]) => (
                  <option key={value || "all"} value={value}>
                    {label}
                  </option>
                ))}
              </SortByDropdown>
            </>
          )}
          {/*
            Not inside the availableDims gate above: the market scope is not a
            GoGoPass/credit-score surface and must stay usable when both of
            those flags are off.
          */}
          <SortByDropdown
            tone={tone}
            id="users-filter-market"
            aria-label="Market"
            value={query.market ?? ""}
            onChange={(e) => handleMarketFilter(e.target.value)}
          >
            {marketFilterOptions.map((opt) => (
              <option key={opt.label} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </SortByDropdown>
          <SearchBar
            tone={tone}
            aria-label={framed ? "Search users" : undefined}
            placeholder="Search by email, user ID, or phone"
            value={query.search}
            onChange={(e) => handleSearch(e.target.value)}
          />
        </div>
      </div>

      {/* Content */}
      <div className={c.content}>
        {handedSearch.lost && !query.search ? (
          <p className="text-page-desc mb-4 text-gray-600 dark:text-gray-300">
            {LINKED_SEARCH_NOT_KEPT}
          </p>
        ) : null}
        {error && (
          <div className="mb-4 rounded-lg border border-red-300 bg-red-100 p-3 text-red-700 dark:border-red-700 dark:bg-red-900/20 dark:text-red-400">
            {error}
            <button
              onClick={clearError}
              className="ml-2 text-red-800 hover:text-red-900 dark:text-red-300 dark:hover:text-red-200"
            >
              ×
            </button>
          </div>
        )}

        {loading && (
          <div className="flex items-center justify-center py-8">
            <div className="h-8 w-8 animate-spin rounded-full border-b-2 border-blue-600"></div>
            <span className="ml-2">Loading users...</span>
          </div>
        )}

        {!loading && (
          <>
            {cardList && users && users.length > 0 ? (
              <div className="flex flex-col gap-3">
                {users.map((user) => {
                  const facts: AdminListCardFact[] = [
                    {
                      label: "Email",
                      value: user.email || "—",
                      copy: user.email,
                    },
                    { label: "Market", value: marketCellLabel(user.market) },
                  ];
                  if (creditScoreEnabled) {
                    facts.push({
                      label: "Tier",
                      value:
                        user.creditScore != null
                          ? tierFromScore(user.creditScore)
                          : "—",
                    });
                  }
                  if (goGoPassEnabled) {
                    facts.push({
                      label: "Membership",
                      value: user.membershipTier ?? "—",
                    });
                    facts.push({
                      label: "Subscription",
                      value: user.subscriptionPlan
                        ? CYCLE_LABEL[planCycle(user.subscriptionPlan)]
                        : "—",
                    });
                  }
                  return (
                    <AdminListCard
                      key={user._id}
                      title={user.username || "User"}
                      subtitle={
                        <span className="flex items-center">
                          <span>{user._id ? `ID: ${user._id}` : "ID: -"}</span>
                          <CopyButton value={user._id} title="Copy user ID" />
                        </span>
                      }
                      status={<span className={c.rolePill}>User</span>}
                      leading={
                        <div className={c.avatar}>
                          <span className={c.avatarText}>
                            {user?.username &&
                              user.username.charAt(0).toUpperCase()}
                          </span>
                        </div>
                      }
                      facts={facts}
                      onClick={() => navigateToUserInfo(user)}
                      actions={
                        <RowActionsMenu
                          buttonClassName={c.actionButton || undefined}
                          actions={[
                            {
                              key: "edit",
                              label: "Edit",
                              onSelect: () =>
                                navigateToUserInfo(user, { editUser: true }),
                            },
                            {
                              key: "view",
                              label: "View Info",
                              onSelect: () => navigateToUserInfo(user),
                            },
                          ]}
                        />
                      }
                    />
                  );
                })}
              </div>
            ) : null}

            {/* Users Table */}
            {!cardList
              ? scrollRegion(
                  <table className={c.table}>
                    <thead className={c.thead}>
                      <tr>
                        <th className={c.th}>User</th>
                        <th className={c.th}>Email</th>
                        <th className={c.th}>Role</th>
                        <th className={c.th}>Market</th>
                        {creditScoreEnabled && <th className={c.th}>Tier</th>}
                        {goGoPassEnabled && (
                          <th className={c.th}>Membership</th>
                        )}
                        {goGoPassEnabled && (
                          <th className={c.th}>Subscription</th>
                        )}
                        <th className={c.th}>Actions</th>
                      </tr>
                    </thead>
                    <tbody className={c.tbody}>
                      {users &&
                        users?.map((user) => (
                          <tr
                            key={user._id}
                            className={c.row}
                            onClick={() => navigateToUserInfo(user)}
                          >
                            <td className={c.td}>
                              <div className="flex items-center">
                                <div className="h-10 w-10 flex-shrink-0">
                                  <div className={c.avatar}>
                                    <span className={c.avatarText}>
                                      {user?.username &&
                                        user.username.charAt(0).toUpperCase()}
                                    </span>
                                  </div>
                                </div>
                                <div className="ml-4">
                                  <div
                                    className={c.name}
                                    title={
                                      framed && user.username
                                        ? user.username
                                        : undefined
                                    }
                                  >
                                    {user.username}
                                  </div>
                                  <div className={c.meta}>
                                    <span
                                      className={c.metaValue || undefined}
                                      title={
                                        framed && user._id
                                          ? user._id
                                          : undefined
                                      }
                                    >
                                      {user._id ? `ID: ${user._id}` : "ID: -"}
                                    </span>
                                    <CopyButton
                                      value={user._id}
                                      title="Copy user ID"
                                    />
                                  </div>
                                  <div className={c.meta}>
                                    <span
                                      className={c.metaValue || undefined}
                                      title={
                                        framed && user.address
                                          ? user.address
                                          : undefined
                                      }
                                    >
                                      {user.address
                                        ? `Wallet: ${user.address}`
                                        : "Wallet: -"}
                                    </span>
                                    <CopyButton
                                      value={user.address}
                                      title="Copy wallet address"
                                    />
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className={c.tdEmail}>
                              <div className={c.text}>
                                {framed
                                  ? emailWithBreak(user.email)
                                  : user.email}
                              </div>
                            </td>
                            <td className={c.td}>
                              <span className={c.rolePill}>{"User"}</span>
                            </td>
                            <td className={c.tdText}>
                              {marketCellLabel(user.market)}
                            </td>
                            {creditScoreEnabled && (
                              <td className={c.td}>
                                {user.creditScore != null ? (
                                  <span
                                    className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold capitalize ${CREDIT_TIER_BADGE[tierFromScore(user.creditScore)]}`}
                                  >
                                    {tierFromScore(user.creditScore)}
                                  </span>
                                ) : (
                                  "—"
                                )}
                              </td>
                            )}
                            {goGoPassEnabled && (
                              <td className={c.td}>
                                <span
                                  className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                                    user.membershipTier === "GoGoPass Plus"
                                      ? "bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200"
                                      : c.plainPill
                                  }`}
                                >
                                  {user.membershipTier ?? "—"}
                                </span>
                              </td>
                            )}
                            {goGoPassEnabled && (
                              <td className={c.td}>
                                {user.subscriptionPlan ? (
                                  <span
                                    className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${CYCLE_BADGE[planCycle(user.subscriptionPlan)]}`}
                                  >
                                    {
                                      CYCLE_LABEL[
                                        planCycle(user.subscriptionPlan)
                                      ]
                                    }
                                  </span>
                                ) : null}
                              </td>
                            )}
                            <td className={c.tdAction}>
                              <RowActionsMenu
                                buttonClassName={c.actionButton || undefined}
                                actions={[
                                  {
                                    key: "edit",
                                    label: "Edit",
                                    onSelect: () =>
                                      navigateToUserInfo(user, {
                                        editUser: true,
                                      }),
                                  },
                                  {
                                    key: "view",
                                    label: "View Info",
                                    onSelect: () => navigateToUserInfo(user),
                                  },
                                ]}
                              />
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>,
                )
              : null}

            {/* Pagination */}
            {pagination.totalPages > 1 && (
              <AdminPaginationBar
                page={pagination.page}
                totalPages={pagination.totalPages}
                total={pagination.total}
                limit={pagination.limit}
                onPageChange={handlePageChange}
                tone={tone}
              />
            )}

            {users && users.length === 0 && !loading && (
              <NoData>No users found</NoData>
            )}
          </>
        )}
      </div>
    </div>
  );
}
