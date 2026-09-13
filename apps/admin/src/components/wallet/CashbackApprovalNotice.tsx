import { useState } from "react";
import SecondaryButton from "@/components/ui/button/SecondaryButton";
import { formatMoney } from "@/lib/currencyFormat";
import { ADMIN_TABLE_SCROLL_CLASS } from "@/lib/adminResponsive";
import type { CashbackRequestRow } from "@/lib/cashbackRequests";

export interface CashbackApprovalNoticeProps {
  requests: readonly CashbackRequestRow[];
  resolvingId: number | null;
  onResolve: (
    conversionId: number,
    action: "approve" | "reject",
    reason?: string,
  ) => void;
}

const TH_CLASS =
  "px-3 py-2.5 text-left text-head-sm-desc font-semibold tracking-wide text-gray-600 uppercase dark:text-gray-400";

/**
 * Inline "super-admin must respond" notice shown in the Cashback Wallet section
 * whenever an admin has filed pending "Extra cashback" requests. Approve credits
 * the wallet immediately; Reject expands the request row in place with an
 * optional rejection-note field and Cancel / Confirm — no separate pop-up, and
 * no credit on reject. It stays easily noticed without a modal to dismiss.
 *
 * Request list uses Brands-style table chrome (not stacked cards) so it sits
 * beside All Conversions on the conversion tab without a sibling mismatch.
 */
export default function CashbackApprovalNotice({
  requests,
  resolvingId,
  onResolve,
}: CashbackApprovalNoticeProps) {
  const [rejectId, setRejectId] = useState<number | null>(null);
  const [reason, setReason] = useState("");

  const closeReject = () => {
    setRejectId(null);
    setReason("");
  };

  const confirmReject = () => {
    if (rejectId !== null) {
      onResolve(rejectId, "reject", reason.trim() || undefined);
    }
    closeReject();
  };

  if (requests.length === 0) return null;

  return (
    <div className="mb-4 rounded-xl border border-amber-300 bg-amber-50 p-4 dark:border-amber-500/30 dark:bg-amber-500/10">
      <div className="mb-1 flex items-center gap-2">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 20 20"
            fill="currentColor"
            className="h-5 w-5"
            aria-hidden="true"
          >
            <path
              fillRule="evenodd"
              d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495ZM10 5a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 10 5Zm0 9a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z"
              clipRule="evenodd"
            />
          </svg>
        </span>
        <h3 className="text-head-sm font-semibold text-gray-900 dark:text-white">
          Cashback approval needed
        </h3>
      </div>
      <p className="text-head-sm mb-3 text-gray-600 dark:text-gray-300">
        An admin requested extra cashback for this user. Approve to credit the
        wallet, or reject to dismiss the request.
      </p>
      <div
        className={`${ADMIN_TABLE_SCROLL_CLASS} rounded-xl border border-amber-200 bg-white dark:border-amber-500/20 dark:bg-gray-900/40`}
      >
        <table
          className="text-head-sm min-w-full divide-y divide-amber-100 dark:divide-amber-500/15"
          data-testid="cashback-approval-requests-table"
        >
          <thead className="bg-amber-50/80 dark:bg-amber-500/10">
            <tr>
              <th scope="col" className={TH_CLASS}>
                #
              </th>
              <th scope="col" className={TH_CLASS}>
                Amount
              </th>
              <th scope="col" className={TH_CLASS}>
                Reason
              </th>
              <th scope="col" className={TH_CLASS}>
                Conversion ID
              </th>
              <th scope="col" className={TH_CLASS}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-amber-100 dark:divide-amber-500/15">
            {requests.map((request, index) => {
              const isRejecting = rejectId === request.conversion_id;
              return (
                <tr key={request.conversion_id}>
                  <td className="px-3 py-2.5 align-top text-gray-800 tabular-nums dark:text-gray-300">
                    {index + 1}
                  </td>
                  <td className="px-3 py-2.5 align-top font-semibold whitespace-nowrap text-gray-900 dark:text-white">
                    {formatMoney(request.payout ?? 0, "THB", {
                      decimals: 2,
                      fallback: "0.00 THB",
                    })}
                  </td>
                  <td className="max-w-[16rem] px-3 py-2.5 align-top text-gray-600 dark:text-gray-300">
                    <span className="line-clamp-2">
                      {request.affiliate_remarks || "No reason provided"}
                    </span>
                  </td>
                  <td className="text-head-sm-desc px-3 py-2.5 align-top font-mono text-gray-600 dark:text-gray-300">
                    {request.conversion_id}
                  </td>
                  <td className="min-w-[14rem] px-3 py-2.5 align-top">
                    {!isRejecting ? (
                      <div className="flex flex-wrap gap-2">
                        <SecondaryButton
                          disabled={resolvingId !== null}
                          onClick={() => setRejectId(request.conversion_id)}
                        >
                          Reject
                        </SecondaryButton>
                        <SecondaryButton
                          variant="blue"
                          disabled={resolvingId !== null}
                          onClick={() =>
                            onResolve(request.conversion_id, "approve")
                          }
                        >
                          Approve
                        </SecondaryButton>
                      </div>
                    ) : (
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                        <input
                          type="text"
                          className="focus:border-brand-300 focus:ring-brand-500/10 text-head-sm h-9 min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 text-gray-800 focus:ring-3 dark:border-gray-700 dark:bg-gray-900 dark:text-white/90"
                          placeholder="Rejection reason (optional)"
                          value={reason}
                          onChange={(e) => setReason(e.target.value)}
                        />
                        <div className="flex shrink-0 gap-2">
                          <SecondaryButton onClick={closeReject}>
                            Cancel
                          </SecondaryButton>
                          <SecondaryButton
                            variant="blue"
                            disabled={resolvingId !== null}
                            onClick={confirmReject}
                          >
                            Confirm
                          </SecondaryButton>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
