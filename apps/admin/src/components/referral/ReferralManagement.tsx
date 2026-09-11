"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { useQuery } from "@tanstack/react-query";
import { getReferralReceipt, getReferrals } from "@/lib/api/adminModulesApi";
import type { Referral } from "@/types/adminModules";
import CopyButton from "@/components/ui/CopyButton";
import InviterRewardSection from "@/components/referral/InviterRewardSection";
import ReferralReceiptPanel from "@/components/referral/ReferralReceiptPanel";
import PrimaryButton from "@/components/ui/button/PrimaryButton";
import SearchBar from "@/components/ui/button/SearchBar";
import SortByDropdown from "@/components/ui/button/SortByDropdown";
import { Modal } from "@/components/ui/modal";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import toast from "react-hot-toast";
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
 * THE TWO NUMBERS RECONCILE BY CONSTRUCTION. Conversions and Earn are both read
 * from the payout ledger, so a count can never disagree with the money beside
 * it. Counting every approved purchase instead would routinely read higher —
 * the paying limit, the per-payout cap and purchases predating the engine all
 * split the two — and an operator comparing them would report the payout engine
 * as broken.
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

/** Name on top, the id underneath with a copy button — as in Users Management. */
function Party({ name, id, who }: { name: string; id: string; who: string }) {
  return (
    <>
      <div className="font-medium">{name || "—"}</div>
      <div className="text-head-sm-desc flex items-center text-gray-600 dark:text-gray-400">
        <span>{id ? `ID: ${id}` : "ID: -"}</span>
        {/*
         * The id, not the email: a member can sign up with a phone number and
         * never have an email, and the id is what every other admin screen
         * searches on.
         */}
        <CopyButton value={id} title={`Copy ${who} user ID`} />
      </div>
    </>
  );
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
    const header = `inviter,inviterId,friend,friendId,createdAt,conversions,earned_${EARN_CURRENCY}\n`;
    const lines = rows
      .map((r) =>
        [
          r.inviterName,
          r.inviterId,
          r.friendName,
          r.friendId,
          r.createdAt,
          r.conversions,
          r.earned,
        ].join(","),
      )
      .join("\n");
    const blob = new Blob([header + lines], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "referrals.csv";
    a.click();
    URL.revokeObjectURL(url);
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
        {EARN_CURRENCY}
      </div>
    </>
  );

  return (
    <div className="space-y-8">
      {/* Owns its own load and save; it is not gated on the list query. */}
      <InviterRewardSection />

      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">
            Referrals
          </h2>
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
                ]}
                actions={referralActionsMenu(r)}
              />
            ))}
          </div>
        ) : (
          <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
            <table className="min-w-full text-left text-sm">
              <thead className="bg-gray-50 dark:bg-white/[0.02]">
                <tr>
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Inviter
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Friend
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Create Ac.
                  </th>
                  {/*
                   * "Conversions", not "Friend conversion(s)": the word sits
                   * directly beside the Friend column, so the owner already
                   * reads it as that friend's. The long form set the column's
                   * width and took it from Inviter and Friend, which are the
                   * two that need the room.
                   */}
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Conversions
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Earn
                  </th>
                  <th className="px-3 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
                {rows.map((r: Referral) => (
                  <tr key={r.id} className="text-gray-800 dark:text-gray-200">
                    <td className="px-3 py-3">
                      <Party
                        name={r.inviterName}
                        id={r.inviterId}
                        who="inviter"
                      />
                    </td>
                    <td className="px-3 py-3">
                      <Party name={r.friendName} id={r.friendId} who="friend" />
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      <span className={CREATE_AC_PILL}>Done</span>
                      <div className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
                        {createdOn(r.createdAt)}
                      </div>
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      {conversionCell(r)}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap">
                      {earnCell(r)}
                    </td>
                    <td className="relative px-3 py-3">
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
