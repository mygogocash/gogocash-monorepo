"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  getReferralPayouts,
  getReferralReceipt,
} from "@/lib/api/adminModulesApi";
import type { ReferralPayoutRow } from "@/types/adminModules";
import CopyButton from "@/components/ui/CopyButton";
import ReferralPersonCell from "@/components/referral/ReferralPersonCell";
import ReferralReceiptPanel from "@/components/referral/ReferralReceiptPanel";
import ReferralUnpaidBody from "@/components/referral/ReferralUnpaidBody";
import {
  REFERRAL_SECTION_HEADING,
  REFERRAL_TABLE,
  REFERRAL_TBODY,
  REFERRAL_TD,
  REFERRAL_TH,
  REFERRAL_THEAD,
  REFERRAL_TR,
} from "@/components/referral/referralTableStyle";
import PrimaryButton from "@/components/ui/button/PrimaryButton";
import SearchBar from "@/components/ui/button/SearchBar";
import { Modal } from "@/components/ui/modal";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import toast from "react-hot-toast";
import { downloadCsv, toCsv, type CsvColumn } from "@/lib/csvExport";
import { useEffect, useState } from "react";

/**
 * The payout ledger: every referral bonus the programme has recorded, with where
 * each one stands: paid, waiting for the partner, or voided (#3484 S2b).
 *
 * The only surface on this money. Before it, nobody could answer "who was paid
 * this, and why" — support could not, finance could not, and a wrong payment
 * could not even be found, let alone corrected (#2605).
 *
 * IT STARTS EMPTY, AND THAT IS THE POINT. The payout engine is gated off in
 * production, so nothing has been paid. Building the view first means the
 * money becomes visible the moment it starts moving, rather than a month
 * afterwards.
 *
 * TWO EMPTY STATES, NOT ONE. "Nothing has been paid yet" and "nothing matches
 * what you typed" are different facts. A screen that says the wrong one sends
 * an operator looking for a bug that is not there.
 *
 * ONE SEARCH BOX. Support is handed either an order number or a user id and
 * should not have to know which field it belongs in, so the box takes both and
 * the server works out which it is looking at.
 *
 * NO PAID DATE COLUMN, by the owner's call on 2026-09-13 — it reads on the line
 * in the receipt instead. The From/To filter still narrows by it (a paid bonus by
 * the day it was paid, a waiting or voided one by the day it was minted), and the
 * CSV still carries it, because totalling a period is why finance opens this.
 */

/**
 * #4361: each bonus is printed in the currency its bonus row was credited in
 * (the API's `bonus_currency`). One whose currency cannot be read says so,
 * and is never labelled THB.
 */
const UNKNOWN_CURRENCY = "currency unknown";
const currencyOf = (r: ReferralPayoutRow) =>
  r.bonusCurrency ?? UNKNOWN_CURRENCY;

/** A page big enough to total a month, bounded so an export cannot hang. */
const EXPORT_LIMIT = 1000;

/** Export columns, in the order and under the headers finance reconciles against. */
const PAYOUT_CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "paidAt", header: "paid_at" },
  { key: "inviterName", header: "inviter" },
  { key: "inviterId", header: "inviter_id" },
  { key: "friendName", header: "friend" },
  { key: "friendId", header: "friend_id" },
  { key: "conversionId", header: "conversion_id" },
  { key: "bonus", header: "bonus" },
  // #3484 S2b: last, so the columns finance already reconciles against keep their place.
  { key: "state", header: "status" },
  // #4361: each row's own currency, last so every column before it keeps its
  // place; the bonus header no longer claims THB for every row.
  { key: "currency", header: "currency" },
  // 18B: `open` or `final` for a paid bonus the clawback took back, empty
  // for any other; last, so every column before it keeps its place
  // (founder, 1 Nov 2026, #4812).
  { key: "takenBack", header: "taken_back" },
];

/** Design-set roles rather than raw sizes: the date box is a small field. */
const FIELD =
  "text-head-sm h-9 rounded-lg border border-gray-300 bg-white px-2 text-gray-600 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-400";
import DatePicker from "@/components/form/date-picker";
import { bonusStateLabelOf } from "./referralBonusState";

export default function ReferralPayoutsLedger() {
  const cardList = useAdminCardList();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // The FRIEND whose receipt is open: the pop-up shows every conversion that
  // friend earned on, which is the context for the one row that was clicked.
  const [openFriend, setOpenFriend] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [search]);

  /*
   * Which half of the money is on screen.
   *
   * One page, two questions. Support arrives asking "did this inviter get
   * paid?", and the paid list alone cannot answer it: somebody who was never
   * paid is simply absent from it, which reads exactly like "you earned
   * nothing".
   */
  const [view, setView] = useState<"paid" | "unpaid">("paid");

  const filters = { search: debouncedSearch, from, to };
  const filtered = Boolean(debouncedSearch || from || to);

  const listQ = useQuery({
    queryKey: ["admin", "payouts", page, debouncedSearch, from, to],
    queryFn: () => getReferralPayouts({ page, limit: 20, ...filters }),
    // The filters are part of the query key, so without this every date or
    // search change is an uncached key, `isLoading` flips true, and the early
    // return below swaps the whole panel — toolbar included — for a skeleton.
    // The filter controls are then unmounted and rebuilt on each change, which
    // drops focus and discards anything half-entered. Keeping the previous page
    // on screen while the next one loads is what the other filtered admin
    // tables already do (OffersTable, MissingOrdersManagement, TopBrand…).
    placeholderData: keepPreviousData,
    // The other half fetches its own rows; this one should not run behind it.
    enabled: view === "paid",
  });
  const receiptQ = useQuery({
    queryKey: ["admin", "ref", "receipt", openFriend],
    queryFn: () => getReferralReceipt(openFriend!),
    enabled: Boolean(openFriend),
  });

  if (view === "paid" && listQ.isLoading) return <AdminTableSkeleton />;

  if (view === "paid" && listQ.isError) {
    return (
      <AdminQueryError
        title="Could not load referral payouts"
        onRetry={() => {
          void listQ.refetch();
        }}
      />
    );
  }

  const rows = listQ.data?.data ?? [];

  /*
   * Everything matching the filter, not the page on screen: totalling a month
   * is the reason finance opens this. Bounded, and it says so when it hits the
   * ceiling rather than handing over a short file that looks complete.
   */
  const exportCsv = async () => {
    const all = await getReferralPayouts({
      page: 1,
      limit: EXPORT_LIMIT,
      ...filters,
    });
    downloadCsv(
      "referral-payouts.csv",
      toCsv(
        all.data.map((row) => ({
          ...row,
          currency: row.bonusCurrency ?? "unknown",
        })),
        PAYOUT_CSV_COLUMNS,
      ),
    );
    toast.success(
      all.total > all.data.length
        ? `Exported the first ${all.data.length} of ${all.total} — narrow the dates for the rest`
        : `Exported ${all.data.length}`,
    );
  };

  const actionsMenu = (r: ReferralPayoutRow) => (
    <RowActionsMenu
      actions={[
        {
          key: "receipt",
          label: "View",
          onSelect: () => setOpenFriend(r.friendId),
        },
      ]}
    />
  );

  // 18B (#4812, R119): a paid bonus the clawback took back says so beside its
  // amount; the amount itself stays gross (founder, R119).
  const statusCell = (r: ReferralPayoutRow) => (
    <span className="text-head-sm font-medium text-gray-900 dark:text-white">
      {bonusStateLabelOf(r.state, r.takenBack)}
    </span>
  );

  const bonusCell = (r: ReferralPayoutRow) => (
    <>
      <div className="text-head-sm font-medium text-gray-900 dark:text-white">
        {r.bonus > 0 ? r.bonus.toLocaleString() : "—"}
      </div>
      <div className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {currencyOf(r)}
      </div>
    </>
  );

  const conversionCell = (r: ReferralPayoutRow) => (
    <div className="text-head-sm-desc flex items-center text-gray-600 dark:text-gray-400">
      <span className="font-mono">{r.conversionId || "—"}</span>
      <CopyButton value={r.conversionId} title="Copy conversion ID" />
    </div>
  );

  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className={REFERRAL_SECTION_HEADING}>Referral payouts</h2>
          <div className="flex flex-wrap items-center gap-3">
            <div
              className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 dark:border-gray-800 dark:bg-white/[0.02]"
              role="group"
              aria-label="Which bonuses to show"
            >
              {(
                [
                  ["paid", "Bonuses"],
                  ["unpaid", "Not paid"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setView(key)}
                  className={`text-head-sm rounded-md px-3 py-1.5 font-medium ${
                    view === key
                      ? "shadow-theme-xs bg-white text-gray-900 dark:bg-white/[0.08] dark:text-white"
                      : "text-gray-600 dark:text-gray-400"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            {view === "paid" && (
              <PrimaryButton onClick={() => void exportCsv()}>
                Export CSV
              </PrimaryButton>
            )}
          </div>
        </div>

        {view === "unpaid" && <ReferralUnpaidBody />}
        {view === "paid" && (
          <>
            <p className="text-head-sm-desc mt-1 max-w-2xl text-gray-600 dark:text-gray-400">
              Every referral bonus from GoGoCash&apos;s own fee, and where each
              one stands: paid, waiting for the partner, or voided. One row is
              one purchase by one friend that earned the member who invited
              them.
            </p>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              <div className="text-head-sm-desc flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                <label htmlFor="referral-payouts-from">From</label>
                <DatePicker
                  id="referral-payouts-from"
                  size="S"
                  className={FIELD}
                  value={from}
                  clearable
                  maxDate={to || undefined}
                  onValueChange={(next) => {
                    setFrom(next);
                    setPage(1);
                  }}
                />
              </div>
              <div className="text-head-sm-desc flex items-center gap-1.5 text-gray-600 dark:text-gray-400">
                <label htmlFor="referral-payouts-to">To</label>
                <DatePicker
                  id="referral-payouts-to"
                  size="S"
                  className={FIELD}
                  value={to}
                  clearable
                  minDate={from || undefined}
                  onValueChange={(next) => {
                    setTo(next);
                    setPage(1);
                  }}
                />
              </div>
              {/*
               * One box for both, because support is handed one or the other. The
               * server decides which it is looking at: all digits is an order,
               * otherwise a user id.
               */}
              <SearchBar
                placeholder="Conversion ID or user ID…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            {rows.length === 0 ? (
              <p className="text-head-sm mt-4 text-gray-600 dark:text-gray-400">
                {filtered
                  ? "Nothing matches that search."
                  : "No referral bonus has been paid yet."}
              </p>
            ) : cardList ? (
              <div className="mt-4 flex flex-col gap-3">
                {rows.map((r) => (
                  <AdminListCard
                    key={r.id}
                    title={r.friendName}
                    subtitle={`invited by ${r.inviterName || "—"}`}
                    facts={[
                      // Same columns as the table it replaces at this width.
                      { label: "Conversion", value: r.conversionId || "—" },
                      {
                        label: "Bonus",
                        value:
                          r.bonus > 0
                            ? `${r.bonus.toLocaleString()} ${currencyOf(r)}`
                            : "—",
                      },
                      {
                        label: "Status",
                        value: bonusStateLabelOf(r.state, r.takenBack),
                      },
                    ]}
                    actions={actionsMenu(r)}
                  />
                ))}
              </div>
            ) : (
              <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
                <table className={REFERRAL_TABLE}>
                  <thead className={REFERRAL_THEAD}>
                    <tr>
                      {/*
                       * No Paid column, by the owner's call on 2026-09-13: the date
                       * lives on the line in the receipt. The From/To filter above
                       * still narrows by it (a paid bonus by its paid day), so a
                       * period can be picked without it being on screen.
                       */}
                      <th className={REFERRAL_TH}>Inviter</th>
                      <th className={REFERRAL_TH}>Friend</th>
                      <th className={REFERRAL_TH}>Conversion</th>
                      <th className={REFERRAL_TH}>Bonus</th>
                      <th className={REFERRAL_TH}>Status</th>
                      <th className={REFERRAL_TH}>Actions</th>
                    </tr>
                  </thead>
                  <tbody className={REFERRAL_TBODY}>
                    {rows.map((r) => (
                      <tr key={r.id} className={REFERRAL_TR}>
                        <td className={REFERRAL_TD}>
                          <ReferralPersonCell
                            name={r.inviterName}
                            id={r.inviterId}
                            who="inviter"
                          />
                        </td>
                        <td className={REFERRAL_TD}>
                          <ReferralPersonCell
                            name={r.friendName}
                            id={r.friendId}
                            who="friend"
                          />
                        </td>
                        <td className={REFERRAL_TD}>{conversionCell(r)}</td>
                        <td className={REFERRAL_TD}>{bonusCell(r)}</td>
                        <td className={REFERRAL_TD}>{statusCell(r)}</td>
                        <td className={`relative ${REFERRAL_TD}`}>
                          {actionsMenu(r)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {listQ.data && rows.length > 0 && (
              <AdminPaginationBar
                page={listQ.data.page}
                totalPages={listQ.data.totalPages}
                total={listQ.data.total}
                limit={listQ.data.limit}
                onPageChange={setPage}
              />
            )}
          </>
        )}
      </section>

      <Modal
        isOpen={Boolean(openFriend)}
        onClose={() => setOpenFriend(null)}
        className="max-w-2xl p-6"
      >
        {receiptQ.isError ? (
          <p className="text-head-sm text-red-600 dark:text-red-500">
            Could not load this referral&apos;s conversions.
          </p>
        ) : receiptQ.data ? (
          <ReferralReceiptPanel receipt={receiptQ.data} />
        ) : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            Loading…
          </p>
        )}
      </Modal>
    </div>
  );
}
