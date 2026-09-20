"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getReferralUnpaid } from "@/lib/api/adminModulesApi";
import type { ReferralUnpaidRow } from "@/types/adminModules";
import CopyButton from "@/components/ui/CopyButton";
import ReferralPersonCell from "@/components/referral/ReferralPersonCell";
import {
  REFERRAL_TABLE,
  REFERRAL_TBODY,
  REFERRAL_TD,
  REFERRAL_TH,
  REFERRAL_THEAD,
  REFERRAL_TILE,
  REFERRAL_TILE_FOOT,
  REFERRAL_TILE_LABEL,
  REFERRAL_TILE_VALUE,
  REFERRAL_TR,
} from "@/components/referral/referralTableStyle";
import { useState } from "react";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";

const CURRENCY = "THB";

/**
 * Why a bonus has not been paid, in the words support would say out loud.
 *
 * Not a status code. Whoever answers the ticket should be able to read the
 * sentence to the customer without translating it first.
 */
const REASONS: Record<string, { label: string; tone: string; says: string }> = {
  gave_up: {
    label: "Gave up",
    tone: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
    says: "Tried on 8 nights and stopped. Nothing will retry this on its own.",
  },
  stuck: {
    label: "Stuck",
    tone: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300",
    says: "A retry fell due days ago and never happened.",
  },
  rounded_away: {
    label: "Rounded to zero",
    tone: "bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-amber-600",
    says: "Was under ฿1 when it was paid, so it paid nothing and was recorded as correct.",
  },
};

function reasonOf(key: string) {
  return (
    REASONS[key] ?? {
      label: key || "Unknown",
      tone: "bg-gray-100 text-gray-800 dark:bg-white/[0.06] dark:text-gray-300",
      says: "No reason was recorded. A person has to look at this one.",
    }
  );
}

/** Money, as a person reads it. Null means we could not work it out at all. */
function money(value: number | null) {
  return value === null ? "—" : value.toFixed(2);
}

/**
 * The unpaid half of the referral payouts screen.
 *
 * Support is asked "I invited someone and got nothing" and, until this existed,
 * the only money screen listed what WAS paid — so the person asking simply was
 * not on it, and the honest answer looked identical to "you earned nothing".
 */
export default function ReferralUnpaidBody() {
  const cardList = useAdminCardList();
  const [page, setPage] = useState(1);

  const listQ = useQuery({
    queryKey: ["referral-unpaid", page],
    queryFn: () => getReferralUnpaid({ page, limit: 20 }),
    placeholderData: keepPreviousData,
  });

  if (listQ.isLoading) return <AdminTableSkeleton />;
  if (listQ.isError) {
    return (
      <AdminQueryError
        title="Could not load unpaid bonuses"
        onRetry={() => void listQ.refetch()}
      />
    );
  }

  const rows = listQ.data?.data ?? [];
  const owedTotal = listQ.data?.owedTotal ?? 0;
  const byReason = listQ.data?.byReason ?? {};
  const total = listQ.data?.total ?? 0;

  const tiles = [
    { key: "gave_up", label: "Gave up" },
    { key: "rounded_away", label: "Rounded to zero" },
    { key: "stuck", label: "Stuck" },
  ].filter((t) => byReason[t.key]);

  const owedCell = (r: ReferralUnpaidRow) => (
    <>
      <div className="text-head-sm font-medium text-gray-900 tabular-nums dark:text-white">
        {money(r.owed)}
      </div>
      <div className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        {CURRENCY}
      </div>
    </>
  );

  const whyCell = (r: ReferralUnpaidRow) => {
    const reason = reasonOf(r.reason);
    return (
      <div className="max-w-xs whitespace-normal">
        <span
          className={`text-head-sm-desc inline-block rounded-full px-2.5 py-0.5 font-medium ${reason.tone}`}
        >
          {reason.label}
        </span>
        <div className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          {reason.says}
        </div>
      </div>
    );
  };

  return (
    <div>
      <p className="text-head-sm-desc mt-1 max-w-2xl text-gray-600 dark:text-gray-400">
        Every bonus an inviter is owed and has not been paid. One row is one
        purchase by one friend whose inviter never received their share.
      </p>

      {total > 0 && (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className={REFERRAL_TILE}>
            <span className={REFERRAL_TILE_LABEL}>Owed and unpaid</span>
            <span className={REFERRAL_TILE_VALUE}>{owedTotal.toFixed(2)}</span>
            <span className={REFERRAL_TILE_FOOT}>
              {CURRENCY} · {total} {total === 1 ? "purchase" : "purchases"}
            </span>
          </div>
          {tiles.map((t) => (
            <div key={t.key} className={REFERRAL_TILE}>
              <span className={REFERRAL_TILE_LABEL}>{t.label}</span>
              <span className={REFERRAL_TILE_VALUE}>
                {byReason[t.key].owed.toFixed(2)}
              </span>
              <span className={REFERRAL_TILE_FOOT}>
                {byReason[t.key].count}{" "}
                {byReason[t.key].count === 1 ? "purchase" : "purchases"}
              </span>
            </div>
          ))}
        </div>
      )}

      {rows.length === 0 ? (
        /*
         * An empty page has to prove it is empty. Today a referral screen with
         * nothing on it and a completely broken one look identical, and that is
         * the whole reason this went unnoticed for months.
         */
        <p className="text-head-sm mt-4 text-gray-600 dark:text-gray-400">
          Nothing is owed. Every completed purchase has been checked and its
          inviter either paid or correctly owed nothing.
        </p>
      ) : cardList ? (
        <div className="mt-4 flex flex-col gap-3">
          {rows.map((r) => (
            <AdminListCard
              key={r.id}
              title={r.friendName}
              subtitle={`invited by ${r.inviterName || "—"}`}
              facts={[
                { label: "Conversion", value: r.conversionId || "—" },
                {
                  label: "Owed",
                  value: `${money(r.owed)} ${CURRENCY}`,
                },
                { label: "Why not paid", value: reasonOf(r.reason).says },
              ]}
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
                <th className={REFERRAL_TH}>Conversion</th>
                <th className={REFERRAL_TH}>Owed</th>
                <th className={REFERRAL_TH}>Why not paid</th>
              </tr>
            </thead>
            <tbody className={REFERRAL_TBODY}>
              {rows.map((r) => (
                <tr key={r.id} className={REFERRAL_TR}>
                  <td className={REFERRAL_TD}>
                    <ReferralPersonCell
                      id={r.inviterId}
                      name={r.inviterName}
                      who="inviter"
                    />
                  </td>
                  <td className={REFERRAL_TD}>
                    <ReferralPersonCell
                      id={r.friendId}
                      name={r.friendName}
                      who="friend"
                    />
                  </td>
                  <td className={REFERRAL_TD}>
                    <div className="text-head-sm-desc flex items-center text-gray-600 dark:text-gray-400">
                      <span className="font-mono">{r.conversionId || "—"}</span>
                      <CopyButton
                        value={r.conversionId}
                        title="Copy conversion ID"
                      />
                    </div>
                  </td>
                  <td className={REFERRAL_TD}>{owedCell(r)}</td>
                  <td className={REFERRAL_TD}>{whyCell(r)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <AdminPaginationBar
        page={listQ.data?.page ?? page}
        totalPages={listQ.data?.totalPages ?? 1}
        total={total}
        limit={listQ.data?.limit ?? 20}
        onPageChange={setPage}
      />
    </div>
  );
}
