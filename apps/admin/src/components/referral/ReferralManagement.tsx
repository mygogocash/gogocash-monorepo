"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { useQuery } from "@tanstack/react-query";
import {
  getFriendJourney,
  getReferralReceipt,
  getReferrals,
} from "@/lib/api/adminModulesApi";
import type { Referral } from "@/types/adminModules";
import ReferralPersonCell from "@/components/referral/ReferralPersonCell";
import {
  REFERRAL_SECTION_HEADING,
  REFERRAL_TABLE,
  REFERRAL_TBODY,
  REFERRAL_TD,
  REFERRAL_TH,
  REFERRAL_THEAD,
  REFERRAL_TR,
} from "@/components/referral/referralTableStyle";
import BonusPeriodSection from "@/components/referral/BonusPeriodSection";
import ReferralProgrammeGuide, {
  REFERRAL_SECTION_SCROLL_CLASS,
} from "@/components/referral/ReferralProgrammeGuide";
import InviterRewardSection from "@/components/referral/InviterRewardSection";
import ReferralInsightsPanel from "@/components/referral/ReferralInsightsPanel";
import FriendJourneyPanel from "@/components/referral/FriendJourneyPanel";
import ReferralReceiptPanel from "@/components/referral/ReferralReceiptPanel";
import PrimaryButton from "@/components/ui/button/PrimaryButton";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { Modal } from "@/components/ui/modal";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import toast from "react-hot-toast";
import { downloadCsv, toCsv, type CsvColumn } from "@/lib/csvExport";
import { useEffect, useState } from "react";

/**
 * The referrals table: one row per invited friend, and what that friend has
 * earned the person who invited them.
 *
 * ONE STATE ONLY. "Create Ac." is always Done, because every row here is an
 * account — the list is built from users who signed up through an invite link.
 * A friend who opened a link and stopped cannot appear: we hold nothing about
 * them, and under PDPA we should not.
 *
 * WHAT WAS REMOVED, AND WHY. Pending / Qualified / Paid / Rejected, the
 * Sender / Receiver payout figures, and the Approve and Reject buttons all
 * described a referral record that does not exist. No code sets those statuses,
 * the friend has never received a referral reward, and approve/reject wrote to
 * a Point row nothing creates any more using an id that could never match one.
 * Every one of them rendered convincingly against the mock and blank against
 * the real API (#2604).
 *
 * BOTH COME FROM THE PAYOUT LEDGER, AND THEY ARE NOT THE SAME THING (#3484 S2b).
 * Conversions counts the friend's slots: every bonus but a voided one, so a waiting
 * bonus holds its slot. Earn is paid money only, and a waiting bonus is shown beside
 * it as pending. Counting every approved purchase instead would read higher again
 * for the paying limit and the per-payout cap, so the figures come from the ledger.
 */

/**
 * The friend's account exists — the only state a row in this table can be in.
 *
 * design-ok: copied class for class from the Live pill in OffersTable, which is
 * the pill the owner pointed at. Matching it exactly is the point; a tag's
 * colour is how an operator reads a row at a glance, and two greens a shade
 * apart on neighbouring screens read as two different meanings.
 */
const CREATE_AC_PILL =
  // design-ok: copied class for class from the Live pill in OffersTable, the
  // pill the owner pointed at. Two greens a shade apart on neighbouring
  // screens read as two different meanings.
  "inline-flex rounded-full px-2 py-1 text-xs font-semibold bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200";

/**
 * The market this table reads in. `Earn` is stored without a currency and paid
 * in the friend's own, so the label is only true while the page is Thailand.
 * Named here rather than typed inline so widening the table to another market
 * has to come past it.
 */
const EARN_CURRENCY = "THB";

/** Export columns, in the order and under the headers of the referrals CSV. */
const REFERRAL_CSV_COLUMNS: readonly CsvColumn[] = [
  { key: "inviterName", header: "inviter" },
  { key: "inviterId", header: "inviterId" },
  { key: "friendName", header: "friend" },
  { key: "friendId", header: "friendId" },
  { key: "createdAt", header: "createdAt" },
  { key: "conversions", header: "conversions" },
  { key: "earned", header: `earned_${EARN_CURRENCY}` },
  // #3484 S2b: last, so the columns finance already reconciles against keep their place.
  { key: "pending", header: `pending_${EARN_CURRENCY}` },
];

function createdOn(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function ReferralManagement() {
  const cardList = useAdminCardList();
  const [page, setPage] = useState(1);
  // The friend whose receipt is open. One row is one friend, so this is the row.
  const [openFriend, setOpenFriend] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [search]);

  const listQ = useQuery({
    queryKey: ["admin", "ref", "list", page, debouncedSearch],
    queryFn: () =>
      getReferrals({
        page,
        limit: 10,
        search: debouncedSearch,
      }),
  });
  const receiptQ = useQuery({
    queryKey: ["admin", "ref", "receipt", openFriend],
    queryFn: () => getReferralReceipt(openFriend!),
    enabled: Boolean(openFriend),
  });
  /*
   * Fetched alongside the receipt rather than behind a tab: both answer the
   * same "who is this friend" question, and an operator who has to click again
   * to see how somebody arrived mostly does not.
   *
   * Its own query, so a friend with no trail — the ordinary state while
   * recording is off — still gets a receipt. One request failing must not blank
   * the other.
   */
  const journeyQ = useQuery({
    queryKey: ["admin", "ref", "journey", openFriend],
    queryFn: () => getFriendJourney(openFriend!),
    enabled: Boolean(openFriend),
  });

  if (listQ.isLoading) return <AdminTableSkeleton />;

  if (listQ.isError) {
    return (
      <AdminQueryError
        title="Could not load referrals"
        onRetry={() => {
          void listQ.refetch();
        }}
      />
    );
  }

  const rows = listQ.data?.data ?? [];
  const maxConversions = listQ.data?.maxConversions ?? 0;

  const exportCsv = () => {
    downloadCsv(
      "referrals.csv",
      toCsv(
        rows.map((row) => ({ ...row })),
        REFERRAL_CSV_COLUMNS,
      ),
    );
    toast.success("Export started");
  };

  const referralActionsMenu = (r: Referral) => (
    <RowActionsMenu
      actions={[
        {
          key: "receipt",
          label: "View",
          // The FRIEND, not the inviter: one row is one friend, and the old
          // action opened on the inviter — so clicking a row about one person
          // showed you somebody else's.
          onSelect: () => setOpenFriend(r.friendId),
        },
      ]}
    />
  );

  /** "3 of 10" — the denominator is the limit set in Inviter reward above. */
  const conversionCell = (r: Referral) => (
    <>
      <div
        className={`text-head-sm font-medium ${
          maxConversions > 0 && r.conversions >= maxConversions
            ? "text-amber-600"
            : "text-gray-900 dark:text-white"
        }`}
      >
        {r.conversions}
      </div>
      <div className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {maxConversions > 0 ? `of ${maxConversions}` : "no limit"}
      </div>
    </>
  );

  /** Amount over its currency — the pattern the offers table already uses. */
  const earnCell = (r: Referral) => (
    <>
      <div className="text-head-sm font-medium text-gray-900 dark:text-white">
        {r.earned > 0 ? r.earned.toLocaleString() : "—"}
      </div>
      <div className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {r.pending > 0
          ? `${EARN_CURRENCY} · ${r.pending.toLocaleString()} pending`
          : EARN_CURRENCY}
      </div>
    </>
  );

  return (
    <div className="space-y-8">
      {/*
       * How the programme is doing, above the offer that sets it and the table
       * it measures (#2609). First on the page deliberately: the figures are
       * the question an operator opens this screen with, and the settings below
       * are what they change in answer.
       *
       * Owns its own range, query and error state, so a slow or failed read of
       * five numbers never takes the referrals table down with it.
       */}
      {/* What is editable here and what only reports, plus the jump list. The
          page is five screens long, and the operator arrives looking for one
          of them. Borrowed from the offer-edit screen wholesale. */}
      <ReferralProgrammeGuide />

      {/* Owns its own load and save; it is not gated on the list query. */}
      <div
        id="referral-section-reward"
        className={REFERRAL_SECTION_SCROLL_CLASS}
      >
        <InviterRewardSection />
      </div>

      {/* Directly under the everyday numbers, because it overrides them while
          it runs. Dashed and tinted, the way the offer screen marks its upsize
          window: a temporary override of the solid card above it. Owns its own
          anchor, so there is no wrapper here. */}
      <BonusPeriodSection />

      {/* The figures come AFTER the settings that produce them. An operator
          opens this page to change the offer; the numbers are how they check
          what the change did, which is the second question, not the first. */}
      <div
        id="referral-section-performance"
        className={REFERRAL_SECTION_SCROLL_CLASS}
      >
        <ReferralInsightsPanel />
      </div>

      <section
        id="referral-section-list"
        className={`rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03] ${REFERRAL_SECTION_SCROLL_CLASS}`}
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className={REFERRAL_SECTION_HEADING}>Referrals</h2>
          <div className="flex items-center gap-2">
            <PrimaryButton onClick={exportCsv}>Export CSV</PrimaryButton>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <label className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
            Sort by
            {/*
             * One option, because one is all the API offers: the list comes
             * back newest friend first and takes no sort parameter. Sorting by
             * earnings would mean ordering on a joined total, which is a
             * different query shape — kept out until it is asked for, rather
             * than offered here and silently ignored.
             */}
            <SortByDropdown value="newest" onChange={() => {}}>
              <option value="newest">Newest friend</option>
            </SortByDropdown>
          </label>
          <SearchBar
            placeholder="Search inviter or friend…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {cardList ? (
          <div className="mt-4 flex flex-col gap-3">
            {rows.map((r: Referral) => (
              <AdminListCard
                key={r.id}
                title={r.friendName}
                subtitle={`invited by ${r.inviterName || "—"}`}
                status={<span className={CREATE_AC_PILL}>Done</span>}
                facts={[
                  { label: "Create Ac.", value: createdOn(r.createdAt) },
                  {
                    label: "Conversions",
                    value:
                      maxConversions > 0
                        ? `${r.conversions} of ${maxConversions}`
                        : String(r.conversions),
                  },
                  {
                    label: "Earn",
                    value:
                      r.earned > 0
                        ? `${r.earned.toLocaleString()} ${EARN_CURRENCY}`
                        : "—",
                  },
                  // #3484 S2b: the waiting money, shown only when there is some.
                  ...(r.pending > 0
                    ? [
                        {
                          label: "Pending",
                          value: `${r.pending.toLocaleString()} ${EARN_CURRENCY}`,
                        },
                      ]
                    : []),
                ]}
                actions={referralActionsMenu(r)}
              />
            ))}
          </div>
        ) : (
          <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
            <table className={REFERRAL_TABLE}>
              <thead className={REFERRAL_THEAD}>
                <tr>
                  <th className={REFERRAL_TH}>Inviter</th>
                  <th className={REFERRAL_TH}>Friend</th>
                  <th className={REFERRAL_TH}>Create Ac.</th>
                  {/*
                   * "Conversions", not "Friend conversion(s)": the word sits
                   * directly beside the Friend column, so the owner already
                   * reads it as that friend's. The long form set the column's
                   * width and took it from Inviter and Friend, which are the
                   * two that need the room.
                   */}
                  <th className={REFERRAL_TH}>Conversions</th>
                  <th className={REFERRAL_TH}>Earn</th>
                  <th className={REFERRAL_TH}>Actions</th>
                </tr>
              </thead>
              <tbody className={REFERRAL_TBODY}>
                {rows.map((r: Referral) => (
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
                    <td className={REFERRAL_TD}>
                      <span className={CREATE_AC_PILL}>Done</span>
                      <div className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                        {createdOn(r.createdAt)}
                      </div>
                    </td>
                    <td className={REFERRAL_TD}>{conversionCell(r)}</td>
                    <td className={REFERRAL_TD}>{earnCell(r)}</td>
                    <td className={`relative ${REFERRAL_TD}`}>
                      {referralActionsMenu(r)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {listQ.data && (
          <AdminPaginationBar
            page={listQ.data.page}
            totalPages={listQ.data.totalPages}
            total={listQ.data.total}
            limit={listQ.data.limit}
            onPageChange={setPage}
          />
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
          <>
            <ReferralReceiptPanel receipt={receiptQ.data} />
            <div className="mt-6 border-t border-gray-200 pt-5 dark:border-gray-800">
              <FriendJourneyPanel journeys={journeyQ.data ?? []} />
            </div>
          </>
        ) : (
          <p className="text-head-sm text-gray-600 dark:text-gray-400">
            Loading…
          </p>
        )}
      </Modal>
    </div>
  );
}
