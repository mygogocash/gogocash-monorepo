"use client";

import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import RowActionsMenu from "@/components/ui/table/RowActionsMenu";
import { AdminListCard } from "@/components/common/AdminListCard";
import { useAdminCardList } from "@/hooks/useAdminCardList";
import { useQuery } from "@tanstack/react-query";
import {
  getReferralReceipt,
  getUserReferralSummary,
} from "@/lib/api/adminModulesApi";
import type { Referral } from "@/types/adminModules";
import { appLinks } from "@/lib/appLinks";
import { canDrawInviteQr, downloadInviteQrPng } from "@/lib/inviteQr";
import InviteQrMark from "@/components/referral/InviteQrMark";
import ReferralPersonCell from "@/components/referral/ReferralPersonCell";
import {
  REFERRAL_SECTION_HEADING,
  REFERRAL_TABLE,
  REFERRAL_TBODY,
  REFERRAL_TD,
  REFERRAL_TH,
  REFERRAL_THEAD,
  REFERRAL_MEMBER_TILE,
  REFERRAL_TILE_FOOT,
  REFERRAL_TILE_LABEL,
  REFERRAL_TILE_VALUE,
  REFERRAL_TR,
} from "@/components/referral/referralTableStyle";
import CopyButton from "@/components/ui/CopyButton";
import ReferralReceiptPanel from "@/components/referral/ReferralReceiptPanel";
import InviterRepairPanel from "@/components/referral/InviterRepairPanel";
import { Modal } from "@/components/ui/modal";
import { AdminPaginationBar } from "@/components/common/AdminPaginationBar";
import { AdminQueryError } from "@/components/common/AdminQueryError";
import { AdminTableSkeleton } from "@/components/common/AdminTableSkeleton";
import { useState } from "react";

/**
 * The Referrals tab on one member's own page: who invited them, their invite
 * link, and every friend they have invited.
 *
 * SAME ROWS AS THE MAIN TABLE, ON PURPOSE. The server answers this tab by
 * narrowing the Referrals list to one inviter, so a friend's conversions and
 * earnings are read by one code path and the two screens cannot print different
 * numbers for the same person. That divergence is the whole reason the old
 * referral screens could not be trusted (#2604).
 *
 * NO INVITER COLUMN. Every row here was invited by the member whose page this
 * is. Printing their name once per row would spend the widest column on the one
 * fact that never changes.
 *
 * THE TILES ARE THE WHOLE RELATIONSHIP, not this page of it. A headline summed
 * from the page would move as an operator clicked through, which reads as money
 * appearing and disappearing.
 */

/**
 * The friend's account exists — the only state a row here can be in, as on the
 * main table. Same pill, class for class, because a green a shade apart on a
 * neighbouring screen reads as a different meaning.
 *
 * design-ok: matches CREATE_AC_PILL in ReferralManagement, itself copied from
 * the Live pill in OffersTable.
 */
const CREATE_AC_PILL =
  "inline-flex rounded-full px-2 py-1 text-xs font-semibold bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200";

/**
 * The market this tab reads in. Earn is stored without a currency and paid in
 * the friend's own, so the label is only true while the list is Thailand — the
 * server pins that, and this name is here so widening it has to come past both.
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

/**
 * One headline figure. Grouped so the number and its label are read together.
 *
 * `foot` is what the figure is counted in — every tile carries one, so the row
 * reads as one object. Two tiles with a line under the number and one without
 * left a ragged gap where the third should have been.
 */
function Tile({
  label,
  value,
  foot,
}: {
  label: string;
  value: string;
  foot: string;
}) {
  return (
    <div role="group" aria-label={label} className={REFERRAL_MEMBER_TILE}>
      <div className={REFERRAL_TILE_LABEL}>{label}</div>
      <div className={REFERRAL_TILE_VALUE}>{value}</div>
      {/* `mt-auto` in the foot class pins this to the bottom, so the three
          tiles line up whatever length their wording is. */}
      <div className={REFERRAL_TILE_FOOT}>{foot}</div>
    </div>
  );
}

export default function UserReferralsTab({ userId }: { userId: string }) {
  const cardList = useAdminCardList();
  const [page, setPage] = useState(1);
  // The friend whose receipt is open. One row is one friend, so this is the row.
  const [openFriend, setOpenFriend] = useState<string | null>(null);

  const summaryQ = useQuery({
    queryKey: ["admin", "ref", "user", userId, page],
    queryFn: () => getUserReferralSummary(userId, { page, limit: 10 }),
    enabled: Boolean(userId),
  });
  const receiptQ = useQuery({
    queryKey: ["admin", "ref", "receipt", openFriend],
    queryFn: () => getReferralReceipt(openFriend!),
    enabled: Boolean(openFriend),
  });

  if (summaryQ.isLoading) return <AdminTableSkeleton />;

  if (summaryQ.isError) {
    return (
      <AdminQueryError
        title="Could not load this member's referrals"
        onRetry={() => {
          void summaryQ.refetch();
        }}
      />
    );
  }

  const summary = summaryQ.data;
  const rows = summary?.data ?? [];
  const maxConversions = summary?.maxConversions ?? 0;
  const totals = summary?.totals ?? {
    friends: 0,
    conversions: 0,
    earned: 0,
    pending: 0,
  };
  // Empty until the code is allocated. An invite link built around a blank code
  // would be a live URL that silently credits nobody.
  const inviteCode = summary?.user.referralCode ?? "";
  const inviteUrl = inviteCode ? appLinks.invite(inviteCode) : "";

  const actionsMenu = (r: Referral) => (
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
    /*
     * No tint of its own. The card below already paints a surface, and the
     * tiles inside it paint another: a third one underneath made all three
     * near-identical, and the tiles read as a frame around nothing (owner,
     * 2026-09-13). Sitting on the page is also exactly how the Inviter reward
     * card sits, which is the look this tab is meant to match.
     */
    <div className="space-y-6">
      <section className="rounded-2xl border border-gray-200 bg-white p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.03]">
        <h3 className={REFERRAL_SECTION_HEADING}>Referrals</h3>

        <div className="mt-3 space-y-2">
          {/*
           * Said out loud either way. A blank line beside a filled one reads as
           * a screen that failed to load, not as a fact about the member.
           */}
          <div className="text-head-sm-desc flex flex-wrap items-center gap-1 text-gray-600 dark:text-gray-400">
            {summary?.invitedBy ? (
              <>
                <span>Invited by</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {summary.invitedBy.username || "—"}
                </span>
                <span>· ID: {summary.invitedBy.id}</span>
                <CopyButton
                  value={summary.invitedBy.id}
                  title="Copy inviter user ID"
                />
              </>
            ) : (
              <span>Joined on their own — nobody invited this member.</span>
            )}
          </div>

          {inviteUrl && (
            <div className="text-head-sm-desc flex flex-wrap items-center gap-1 text-gray-600 dark:text-gray-400">
              <span>Invite link</span>
              <span className="min-w-0 font-mono break-all text-gray-900 dark:text-white">
                {inviteUrl}
              </span>
              <CopyButton value={inviteUrl} title="Copy invite link" />
            </div>
          )}

          {inviteCode ? (
            <div className="text-head-sm-desc flex flex-wrap items-center gap-1 text-gray-600 dark:text-gray-400">
              <span>Invite code</span>
              <span className="min-w-0 font-mono break-all text-gray-900 dark:text-white">
                {inviteCode}
              </span>
              <CopyButton value={inviteCode} title="Copy invite code" />
            </div>
          ) : null}

          {inviteUrl && canDrawInviteQr(inviteUrl) ? (
            <div className="text-head-sm-desc flex flex-wrap items-start gap-3 text-gray-600 dark:text-gray-400">
              <span className="pt-1">QR code</span>
              {/* dark-ok: QR plate stays white so the mark scans in dark mode. */}
              <InviteQrMark
                inviteUrl={inviteUrl}
                size={110}
                className="rounded-lg border border-gray-200"
              />
              <button
                type="button"
                className="text-head-sm rounded-lg border border-gray-200 bg-white px-3 py-1.5 font-medium text-gray-900 hover:bg-gray-50 dark:border-gray-800 dark:bg-white/[0.03] dark:text-white dark:hover:bg-white/[0.06]"
                onClick={() => {
                  void downloadInviteQrPng(inviteUrl, inviteCode);
                }}
              >
                Download QR
              </button>
            </div>
          ) : null}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
          {/* Wording is the owner's, 2026-09-13. */}
          <Tile
            label="Friends"
            value={totals.friends.toLocaleString()}
            foot="user(s)"
          />
          <Tile
            label="Conversions"
            value={totals.conversions.toLocaleString()}
            foot="earning"
          />
          <Tile
            label="Earned"
            value={totals.earned > 0 ? totals.earned.toLocaleString() : "—"}
            foot={
              totals.pending > 0
                ? `${EARN_CURRENCY} · ${totals.pending.toLocaleString()} pending`
                : EARN_CURRENCY
            }
          />
        </div>

        {rows.length === 0 ? (
          /*
           * Five headers over nothing reads as a loading failure. A member who
           * has invited nobody is the ordinary case and should say so.
           */
          <p className="text-head-sm mt-4 text-gray-600 dark:text-gray-400">
            {summary?.user.username || "This member"} has not invited anyone
            yet.
          </p>
        ) : cardList ? (
          <div className="mt-4 flex flex-col gap-3">
            {rows.map((r: Referral) => (
              <AdminListCard
                key={r.id}
                title={r.friendName}
                subtitle={`ID: ${r.friendId}`}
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
                actions={actionsMenu(r)}
              />
            ))}
          </div>
        ) : (
          <div className={`${ADMIN_TABLE_SCROLL_CLASS} mt-4`}>
            <table className={REFERRAL_TABLE}>
              <thead className={REFERRAL_THEAD}>
                <tr>
                  <th className={REFERRAL_TH}>Friend</th>
                  <th className={REFERRAL_TH}>Create Ac.</th>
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
                      {actionsMenu(r)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {summary && rows.length > 0 && (
          <AdminPaginationBar
            page={summary.page}
            totalPages={summary.totalPages}
            total={summary.total}
            limit={summary.limit}
            onPageChange={setPage}
          />
        )}
      </section>

      {/* Adding a missing inviter for THIS member (#2608). */}
      <InviterRepairPanel friendId={userId} />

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
