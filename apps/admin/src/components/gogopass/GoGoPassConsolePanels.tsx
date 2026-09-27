"use client";

import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";

import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import Badge from "@/components/ui/badge/Badge";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import {
  getGoGoPassInboxFailures,
  getGoGoPassLedger,
  getGoGoPassMembers,
  getGoGoPassRedemptions,
  getGoGoPassStaleVerification,
} from "@/lib/api/gogopassConsoleApi";
import { formatDate, formatDateTime } from "@/lib/dateFormat";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { formatMinorUnits, gogopassStoreLabel } from "@/lib/gogopassMoney";
import {
  GOGOPASS_INBOX_FAILURE_KINDS,
  GOGOPASS_LEDGER_EVENT_TYPES,
  GOGOPASS_MEMBER_STATUSES,
  type GoGoPassConsolePage,
  type GoGoPassInboxFailureKind,
  type GoGoPassMemberRow,
} from "@/types/gogopassConsole";

import {
  GGP_DESCRIPTION,
  GGP_EMPTY,
  GGP_HINT,
  GGP_LINK,
  GGP_MONO,
  GGP_NEGATIVE,
  GGP_SUB,
  GGP_TABLE,
  GGP_TBODY,
  GGP_TD,
  GGP_TH,
  GGP_THEAD,
} from "./gogopassConsoleStyle";

const PAGE_SIZE = 20;
const ACCOUNT_ID = /^[a-f0-9]{24}$/i;
const STORES = ["app_store", "play_store", "stripe", "rc_billing"] as const;

/* ------------------------------ labels ------------------------------ */

const MEMBER_STATUS_LABEL: Record<string, string> = {
  active: "Active",
  cancelled: "Cancelled",
  expired: "Expired",
};

/** RevenueCat's view of the subscription, in an operator's words. */
const PROVIDER_STATUS_LABEL: Record<string, string> = {
  active: "Paid and current",
  grace_period: "Grace period (store retrying payment)",
  billing_issue: "Billing issue",
  cancelled: "Auto-renew off at the store",
  expired: "Expired at the store",
};

const PERIOD_LABEL: Record<string, string> = {
  trial: "Trial",
  intro: "Intro price",
  normal: "Paid",
};

const EVENT_LABEL: Record<string, string> = {
  initial: "First purchase",
  renewal: "Renewal",
  product_change: "Plan change",
  cancel: "Auto-renew off",
  uncancel: "Auto-renew on",
  billing_issue: "Billing issue",
  expiration: "Expired",
  refund: "Refund",
  refund_reversed: "Refund reversed",
  transfer: "Transfer",
};

const INBOX_KIND_LABEL: Record<GoGoPassInboxFailureKind, string> = {
  failed: "Failed",
  unmatched: "No matching account",
  stuck: "Stuck",
};

function labelOf(map: Record<string, string>, key: string | null): string {
  if (!key) return "—";
  return map[key] ?? key;
}

/* ------------------------------ shared ------------------------------ */

function useDebounced(value: string, ms = 400): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

function MemberLink({
  userId,
  children,
}: {
  userId: string | null;
  children: ReactNode;
}) {
  if (!userId) return <span className={GGP_SUB}>Not linked</span>;
  return (
    <Link href={`/withdraw/${userId}?tab=subscription`} className={GGP_LINK}>
      {children}
    </Link>
  );
}

function Toolbar({ children }: { children: ReactNode }) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
      {children}
    </div>
  );
}

/** Loading, refusal/error, empty and paged table, the same way on every tab. */
function PagedTable<T>({
  query,
  errorTitle,
  empty,
  head,
  row,
  onPageChange,
}: {
  query: {
    data?: GoGoPassConsolePage<T>;
    error: unknown;
    isError: boolean;
    isLoading: boolean;
    refetch: () => unknown;
  };
  errorTitle: string;
  empty: string;
  head: string[];
  row: (item: T) => ReactNode;
  onPageChange: (page: number) => void;
}) {
  if (query.isLoading) return <AdminTableSkeleton rows={5} />;
  if (query.isError) {
    return (
      <div className="mt-4">
        <AdminQueryError
          title={errorTitle}
          message={getApiErrorMessage(
            query.error,
            "Please refresh the page, or contact an administrator if it continues.",
          )}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }
  const data = query.data;
  if (!data || data.data.length === 0) {
    return <p className={GGP_EMPTY}>{empty}</p>;
  }
  return (
    <>
      <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
        <table className={GGP_TABLE}>
          <thead className={GGP_THEAD}>
            <tr>
              {head.map((label) => (
                <th key={label} scope="col" className={GGP_TH}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className={GGP_TBODY}>{data.data.map(row)}</tbody>
        </table>
      </div>
      <AdminPaginationBar
        page={data.page}
        totalPages={data.totalPages}
        total={data.total}
        limit={data.limit}
        onPageChange={onPageChange}
      />
    </>
  );
}

/** A 24-hex account id filter: sent only once it is a whole id. */
function useAccountFilter() {
  const [raw, setRaw] = useState("");
  const debounced = useDebounced(raw.trim());
  const valid = ACCOUNT_ID.test(debounced);
  return {
    raw,
    setRaw,
    value: valid ? debounced : undefined,
    invalid: debounced !== "" && !valid,
  };
}

function AccountFilter({
  filter,
  onChange,
}: {
  filter: ReturnType<typeof useAccountFilter>;
  onChange: () => void;
}) {
  return (
    <>
      {filter.invalid && (
        <span className={GGP_HINT}>Enter a whole 24-character account id.</span>
      )}
      <SearchBar
        aria-label="Account id"
        placeholder="Account id…"
        value={filter.raw}
        onChange={(e) => {
          filter.setRaw(e.target.value);
          onChange();
        }}
      />
    </>
  );
}

/* ------------------------------ members ----------------------------- */

function memberStatusBadge(status: string) {
  const color =
    status === "active"
      ? "success"
      : status === "cancelled"
        ? "warning"
        : "light";
  return (
    <Badge size="sm" color={color}>
      {labelOf(MEMBER_STATUS_LABEL, status)}
    </Badge>
  );
}

function MemberCells({ m }: { m: GoGoPassMemberRow }) {
  const name = m.username ?? m.email ?? "Account";
  return (
    <tr>
      <td className={GGP_TD}>
        <MemberLink userId={m.userId}>{name}</MemberLink>
        {m.email && m.username && <div className={GGP_SUB}>{m.email}</div>}
        {!m.userId && <div className={GGP_SUB}>Account deleted</div>}
      </td>
      <td className={GGP_TD}>
        {memberStatusBadge(m.status)}
        <div className={`${GGP_SUB} mt-1`}>
          {labelOf(PROVIDER_STATUS_LABEL, m.providerStatus)}
        </div>
        {m.benefitsTerminatedAt && (
          <div className={GGP_SUB}>
            Benefits ended {formatDate(m.benefitsTerminatedAt)}
          </div>
        )}
      </td>
      <td className={GGP_TD}>
        <div>{gogopassStoreLabel(m.store)}</div>
        <div className={GGP_MONO}>{m.productId ?? "—"}</div>
        <div className={`${GGP_SUB} flex items-center gap-1`}>
          {m.periodType
            ? labelOf(PERIOD_LABEL, m.periodType)
            : "Period not recorded"}
          {m.environment === "sandbox" && (
            <Badge size="sm" color="warning">
              Sandbox
            </Badge>
          )}
        </div>
      </td>
      <td className={GGP_TD}>
        <div>
          {formatDate(m.startDate)} to {formatDate(m.endDate)}
        </div>
        <div className={GGP_SUB}>
          {m.willRenew === true
            ? "Renews"
            : m.willRenew === false
              ? "Will not renew"
              : "Renewal unknown"}
        </div>
      </td>
      <td className={GGP_TD}>
        <div>{formatDateTime(m.lastVerifiedAt, { seconds: false })}</div>
        {m.verificationStale && (
          <div className="mt-1">
            <Badge size="sm" color="warning">
              Not verified in 24h
            </Badge>
          </div>
        )}
      </td>
    </tr>
  );
}

const MEMBER_HEAD = ["Member", "Status", "Plan", "Period", "Last verified"];

export function MembersPanel() {
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("");
  const [store, setStore] = useState("");
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebounced(search.trim());

  const query = useQuery({
    queryKey: [
      "admin",
      "gogopass",
      "members",
      page,
      status,
      store,
      debouncedSearch,
    ],
    queryFn: () =>
      getGoGoPassMembers({
        page,
        limit: PAGE_SIZE,
        search: debouncedSearch || undefined,
        status: status || undefined,
        store: store || undefined,
      }),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <p className={GGP_DESCRIPTION}>
        Every GoGoPass membership recorded from a verified store purchase.
        Status here follows RevenueCat; change a subscription in the store or
        RevenueCat, never here.
      </p>
      <Toolbar>
        <SortByDropdown
          aria-label="Member status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All statuses</option>
          {GOGOPASS_MEMBER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {MEMBER_STATUS_LABEL[s]}
            </option>
          ))}
        </SortByDropdown>
        <SortByDropdown
          aria-label="Store"
          value={store}
          onChange={(e) => {
            setStore(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All stores</option>
          {STORES.map((s) => (
            <option key={s} value={s}>
              {gogopassStoreLabel(s)}
            </option>
          ))}
        </SortByDropdown>
        <SearchBar
          aria-label="Search members"
          placeholder="Email, username or account id…"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
      </Toolbar>
      <PagedTable
        query={query}
        errorTitle="Couldn't load GoGoPass members"
        empty="No GoGoPass members match."
        head={MEMBER_HEAD}
        row={(m) => <MemberCells key={m.membershipId} m={m} />}
        onPageChange={setPage}
      />
    </>
  );
}

export function StaleVerificationPanel() {
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["admin", "gogopass", "stale", page],
    queryFn: () => getGoGoPassStaleVerification({ page, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <p className={GGP_DESCRIPTION}>
        Active members whose last RevenueCat check is more than 24 hours old.
        Their benefits pause until the next successful check; the hourly refresh
        and the daily reconciliation retry them. Many rows at once usually means
        RevenueCat could not be reached.
      </p>
      <PagedTable
        query={query}
        errorTitle="Couldn't load stale verifications"
        empty="Every active member was verified in the last 24 hours."
        head={MEMBER_HEAD}
        row={(m) => <MemberCells key={m.membershipId} m={m} />}
        onPageChange={setPage}
      />
    </>
  );
}

/* ------------------------------ ledger ------------------------------ */

export function LedgerPanel() {
  const [page, setPage] = useState(1);
  const [eventType, setEventType] = useState("");
  const [store, setStore] = useState("");
  const account = useAccountFilter();

  const query = useQuery({
    queryKey: [
      "admin",
      "gogopass",
      "ledger",
      page,
      eventType,
      store,
      account.value,
    ],
    queryFn: () =>
      getGoGoPassLedger({
        page,
        limit: PAGE_SIZE,
        eventType: eventType || undefined,
        store: store || undefined,
        userId: account.value,
      }),
    placeholderData: keepPreviousData,
  });

  return (
    <>
      <p className={GGP_DESCRIPTION}>
        One row per store billing event RevenueCat reported, recorded once and
        never edited. Amounts are what the store reported (refunds are
        negative), before store fees. Entitlement never comes from this ledger.
      </p>
      <Toolbar>
        <SortByDropdown
          aria-label="Ledger event type"
          value={eventType}
          onChange={(e) => {
            setEventType(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All events</option>
          {GOGOPASS_LEDGER_EVENT_TYPES.map((t) => (
            <option key={t} value={t}>
              {EVENT_LABEL[t]}
            </option>
          ))}
        </SortByDropdown>
        <SortByDropdown
          aria-label="Ledger store"
          value={store}
          onChange={(e) => {
            setStore(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All stores</option>
          {STORES.map((s) => (
            <option key={s} value={s}>
              {gogopassStoreLabel(s)}
            </option>
          ))}
        </SortByDropdown>
        <AccountFilter filter={account} onChange={() => setPage(1)} />
      </Toolbar>
      <PagedTable
        query={query}
        errorTitle="Couldn't load the billing ledger"
        empty="No billing events match."
        head={[
          "Observed",
          "Event",
          "Store and product",
          "Amount",
          "Transaction",
          "Member",
        ]}
        row={(e) => (
          <tr key={e.id}>
            <td className={GGP_TD}>
              {formatDateTime(e.observedAt, { seconds: false })}
            </td>
            <td className={GGP_TD}>
              <div>{labelOf(EVENT_LABEL, e.eventType)}</div>
              <div className={GGP_MONO}>{e.providerEventType}</div>
              {e.reason && <div className={GGP_SUB}>{e.reason}</div>}
            </td>
            <td className={GGP_TD}>
              <div className="flex items-center gap-1">
                {gogopassStoreLabel(e.store)}
                {e.environment === "sandbox" && (
                  <Badge size="sm" color="warning">
                    Sandbox
                  </Badge>
                )}
              </div>
              <div className={GGP_MONO}>
                {e.newProductId
                  ? `${e.productId ?? "—"} to ${e.newProductId}`
                  : (e.productId ?? "—")}
              </div>
              {e.periodType && (
                <div className={GGP_SUB}>
                  {labelOf(PERIOD_LABEL, e.periodType)}
                </div>
              )}
            </td>
            <td
              className={`${GGP_TD} tabular-nums ${
                (e.priceMinor ?? 0) < 0 ? GGP_NEGATIVE : ""
              }`}
            >
              {formatMinorUnits(e.priceMinor, e.currency, "Not reported")}
            </td>
            <td className={GGP_TD}>
              <div className={GGP_MONO}>{e.storeTransactionId || "—"}</div>
              {e.originalTransactionId &&
                e.originalTransactionId !== e.storeTransactionId && (
                  <div className={GGP_SUB}>
                    Original{" "}
                    <span className="font-mono">{e.originalTransactionId}</span>
                  </div>
                )}
            </td>
            <td className={GGP_TD}>
              <MemberLink userId={e.userId}>
                <span className="font-mono">{e.userId}</span>
              </MemberLink>
            </td>
          </tr>
        )}
        onPageChange={setPage}
      />
    </>
  );
}

/* ------------------------------- inbox ------------------------------ */

export function InboxFailuresPanel() {
  const [page, setPage] = useState(1);
  const [kind, setKind] = useState("");
  const query = useQuery({
    queryKey: ["admin", "gogopass", "inbox", page, kind],
    queryFn: () =>
      getGoGoPassInboxFailures({
        page,
        limit: PAGE_SIZE,
        kind: kind || undefined,
      }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <p className={GGP_DESCRIPTION}>
        RevenueCat webhook deliveries that did not finish. RevenueCat retries
        failed and stuck deliveries, and the hourly refresh and daily
        reconciliation re-check members anyway. &ldquo;No matching
        account&rdquo; means no GoGoCash account holds the RevenueCat id in the
        event.
      </p>
      <Toolbar>
        <SortByDropdown
          aria-label="Failure kind"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setPage(1);
          }}
        >
          <option value="">All problems</option>
          {GOGOPASS_INBOX_FAILURE_KINDS.map((k) => (
            <option key={k} value={k}>
              {INBOX_KIND_LABEL[k]}
            </option>
          ))}
        </SortByDropdown>
      </Toolbar>
      <PagedTable
        query={query}
        errorTitle="Couldn't load webhook failures"
        empty="No webhook failures. Every delivery was processed."
        head={["Received", "Event", "Problem", "Error", "Last update"]}
        row={(f) => (
          <tr key={f.id}>
            <td className={GGP_TD}>
              {formatDateTime(f.receivedAt, { seconds: false })}
            </td>
            <td className={GGP_TD}>
              <div>{f.eventType}</div>
              <div className={GGP_MONO}>{f.eventId}</div>
            </td>
            <td className={GGP_TD}>
              <Badge
                size="sm"
                color={f.kind === "failed" ? "error" : "warning"}
              >
                {INBOX_KIND_LABEL[f.kind]}
              </Badge>
            </td>
            <td className={GGP_TD}>
              <span className={GGP_MONO}>{f.failureCode ?? "—"}</span>
            </td>
            <td className={GGP_TD}>
              {formatDateTime(f.updatedAt, { seconds: false })}
            </td>
          </tr>
        )}
        onPageChange={setPage}
      />
    </>
  );
}

/* ---------------------------- redemptions --------------------------- */

export function RedemptionsPanel() {
  const [page, setPage] = useState(1);
  const account = useAccountFilter();
  const query = useQuery({
    queryKey: ["admin", "gogopass", "redemptions", page, account.value],
    queryFn: () =>
      getGoGoPassRedemptions({
        page,
        limit: PAGE_SIZE,
        userId: account.value,
      }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <p className={GGP_DESCRIPTION}>
        Withdrawal-fee waivers members have used: up to 2 a membership month,
        each up to 20 THB, on Thai baht withdrawals.
      </p>
      <Toolbar>
        <AccountFilter filter={account} onChange={() => setPage(1)} />
      </Toolbar>
      <PagedTable
        query={query}
        errorTitle="Couldn't load waiver redemptions"
        empty="No waiver has been used yet."
        head={[
          "Used",
          "Member",
          "Waiver",
          "Withdrawal fee",
          "Waived",
          "Member paid",
          "Membership month",
        ]}
        row={(r) => (
          <tr key={r.id}>
            <td className={GGP_TD}>
              {formatDateTime(r.createdAt, { seconds: false })}
            </td>
            <td className={GGP_TD}>
              <MemberLink userId={r.userId}>
                <span className="font-mono">{r.userId}</span>
              </MemberLink>
            </td>
            <td className={GGP_TD}>
              <div>{r.slot ? `${r.slot} of 2` : "—"}</div>
              {r.satangSource === "derived" && (
                <div className={GGP_SUB}>From legacy amounts</div>
              )}
              {r.satangSource === "unavailable" && (
                <div className={GGP_HINT}>Amount unavailable</div>
              )}
            </td>
            <td className={`${GGP_TD} tabular-nums`}>
              {formatMinorUnits(r.baseFeeMinor, "THB")}
            </td>
            <td className={`${GGP_TD} tabular-nums`}>
              {formatMinorUnits(r.discountMinor, "THB")}
            </td>
            <td className={`${GGP_TD} tabular-nums`}>
              {formatMinorUnits(r.finalFeeMinor, "THB")}
            </td>
            <td className={GGP_TD}>
              {formatDate(r.periodStart)} to {formatDate(r.periodEnd)}
            </td>
          </tr>
        )}
        onPageChange={setPage}
      />
    </>
  );
}
