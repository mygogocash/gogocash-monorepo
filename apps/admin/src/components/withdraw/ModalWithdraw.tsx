import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import toast from "react-hot-toast";
import Button from "../ui/button/Button";
import { Modal } from "../ui/modal";
import Select from "../form/Select";
import Input from "../form/input/InputField";
import CopyButton from "@/components/ui/CopyButton";
import { formatPrice, pathImage } from "@/utils/helper";
import type { WithdrawRequestForm } from "./types";
import { DataWithdrawsList } from "@/types/api";
import { useDataSession } from "@/hooks/useDataSession";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { ManualWithdrawMarkPaid } from "./ManualWithdrawMarkPaid";
import { TransferReturnedAction } from "./TransferReturnedAction";
import type { WithdrawList } from "@/types/withdraw";
import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import {
  formatWithdrawAmount,
  formatWithdrawTransferCopyAmount,
  resolveWithdrawAmountBreakdown,
} from "./withdrawAmountBreakdown";
import {
  PAYOUT_DETAILS_EXPIRED_EXPLANATION,
  isPayoutDetailsExpired,
  payoutDetailsClock,
  withdrawStatusLabel,
} from "@/lib/withdrawRowDisplay";
/** What an operator may SET from this menu. Deliberately not the full vocabulary. */
const SETTABLE_STATUS_OPTIONS = [
  { label: "Approve", value: "approved" },
  { label: "Reject", value: "rejected" },
  { label: "Pending", value: "pending" },
  { label: "Ask member to update details", value: "awaiting_payout_details" },
] as const;

const PAYOUT_CORRECTION_FIELD_OPTIONS = [
  { label: "Account number", value: "account_number" },
  { label: "Account name", value: "account_name" },
  { label: "Bank name", value: "bank_name" },
] as const;

/**
 * Status options for a row, including a non-selectable entry for a current status
 * this menu cannot set.
 *
 * The modal opens for EVERY row, not only pending ones — `WithdrawTable` calls
 * `setOpenModal(list)` unconditionally and labels the action "View" for anything
 * already settled. But the menu only ever offered approved/rejected/pending, so a
 * `paid` or legacy `completed` row matched no option and the native select
 * rendered **blank** (no option matches, `selectedIndex` is -1). An operator
 * inspecting a settled payout saw an empty Status field — not "Paid", and not the
 * placeholder either.
 *
 * The current status is therefore appended as a DISABLED option so the field shows
 * the truth. It is deliberately not made selectable:
 *
 *   - `paid` is admin-settable server-side, but it is written by the mark-paid flow
 *     with a verified tx hash (`markWithdrawPaid`). Offering it here would create a
 *     second route to a payout state that bypasses that evidence.
 *   - `completed` is legacy-only and excluded from the admin-settable set, so the
 *     server would refuse it anyway.
 *
 * Nothing here can move money: the server still guards the transition, and Save is
 * dirty-gated against the row's opening status.
 */
export function withdrawStatusSelectOptions(
  currentStatus: unknown,
): { label: string; value: string; disabled?: boolean }[] {
  // The VALUE must be the raw stored string, because that is what `defaultValue`
  // receives — a legacy `"  Paid  "` row would otherwise still render blank, since
  // a trimmed option value would not match the untrimmed selected value. Only the
  // LABEL is cleaned up for display.
  const raw = typeof currentStatus === "string" ? currentStatus : "";
  const canonical = raw.trim().toLowerCase();
  const options: { label: string; value: string; disabled?: boolean }[] =
    SETTABLE_STATUS_OPTIONS.map((option) => ({
      ...option,
      // Approve from an identifier hold would pay the uncorrected snapshot.
      disabled:
        option.value === "approved" && canonical === "awaiting_payout_details",
    }));
  if (!canonical) return options;
  if (options.some((option) => option.value === canonical)) return options;

  return [
    ...options,
    { label: `${raw.trim()} (current)`, value: raw, disabled: true },
  ];
}

interface DataWithdrawsModal {
  openModal: DataWithdrawsList | boolean;
  setOpenModal: React.Dispatch<
    React.SetStateAction<boolean | DataWithdrawsList>
  >;
  form: WithdrawRequestForm;
  setForm: React.Dispatch<React.SetStateAction<WithdrawRequestForm>>;
  fetchData: () => void;
}
const ModalWithdraw = ({
  openModal,
  setOpenModal,
  fetchData,
  form,
  setForm,
}: DataWithdrawsModal) => {
  const session = useDataSession();
  const [isLoading, setIsLoading] = useState(false);
  const fileUrl = useObjectUrl(form.file);

  // Baseline = the loaded request's values when the modal opened: its status and
  // no newly-attached file. Save stays disabled until the admin changes the
  // status or attaches a payment slip, and re-disables if they revert.
  const initialSnapshot = {
    status: ((openModal as DataWithdrawsList)?.status as string) ?? "",
    hasFile: false,
    payout_correction_fields: (
      (openModal as DataWithdrawsList)?.payout_correction_fields ?? []
    )
      .slice()
      .sort()
      .join(","),
    payout_correction_note:
      ((openModal as DataWithdrawsList)?.payout_correction_note as string) ??
      "",
  };
  const currentSnapshot = {
    status: form.status,
    hasFile: Boolean(form.file),
    payout_correction_fields: (form.payout_correction_fields ?? [])
      .slice()
      .sort()
      .join(","),
    payout_correction_note: form.payout_correction_note ?? "",
  };
  const dirty = isDirty(currentSnapshot, initialSnapshot);

  // A rejection ends the member's request with no money, so it may not be filed
  // anonymously. The API refuses a reasonless rejection on its own; this only
  // stops the operator discovering that after clicking Save.
  const isRejecting = form.status === "rejected";
  const isAskingForDetails = form.status === "awaiting_payout_details";
  const rejectionReason = form.rejection_reason ?? "";
  // Trimmed: spaces are not a reason, and the server trims before storing, so
  // accepting them here would just produce a rejected save.
  const rejectionReasonMissing = isRejecting && !rejectionReason.trim();

  /**
   * Which version of this modal to show, decided by the request's STORED status
   * — not `form.status`, which changes as the operator uses the menu and would
   * flip the whole dialog mid-edit.
   *
   * Pending and awaiting-details requests are editable. The API's transition
   * table is `approved -> approved` and `rejected -> rejected`, so a form on a
   * settled request offers nothing the server will accept: every save is
   * refused with a 409, and the operator only finds out after clicking. An
   * unknown or blank status lands here too — those transitions are refused as
   * well.
   */
  const recordStatus = String((openModal as DataWithdrawsList)?.status ?? "")
    .trim()
    .toLowerCase();
  const viewMode =
    Boolean(openModal) &&
    recordStatus !== "pending" &&
    recordStatus !== "awaiting_payout_details";
  const isRejectedRecord = recordStatus === "rejected";
  // #3473: a rejection the expiry job wrote, not an admin. It reads Expired and
  // carries the explanation where a reason would be.
  const recordRejectionCode = (openModal as DataWithdrawsList)?.rejection_code;
  const isExpiredRecord = isPayoutDetailsExpired(
    recordStatus,
    recordRejectionCode,
  );
  // #3113: the bank sent a confirmed transfer back. A record like a rejection,
  // with the admin-only reason and the bank's evidence.
  const isReturnedRecord = recordStatus === "returned";
  const recordedRejectionReason = String(
    (openModal as DataWithdrawsList & { rejection_reason?: string })
      ?.rejection_reason ?? "",
  ).trim();
  const storedSlipFile = String(
    (openModal as DataWithdrawsList)?.slip_file ?? "",
  ).trim();
  const recordedReturnReason = String(
    (openModal as DataWithdrawsList)?.return_reason ?? "",
  ).trim();
  const storedReturnEvidence = String(
    (openModal as DataWithdrawsList)?.return_evidence_file ?? "",
  ).trim();
  const returnFixedAt = (openModal as DataWithdrawsList)?.return_fixed_at;
  // Only a confirmed bank transfer can come back (the API refuses the rest).
  // A MyCashback half is returned with its main withdrawal, never alone.
  const canRecordReturn =
    recordStatus === "approved" &&
    (openModal as DataWithdrawsList)?.method === "bank_transfer" &&
    !(openModal as DataWithdrawsList)?.parent_withdraw_id;

  const withdrawRow =
    typeof openModal === "object" && openModal
      ? (openModal as DataWithdrawsList)
      : null;
  const transferBreakdown = withdrawRow
    ? resolveWithdrawAmountBreakdown(withdrawRow)
    : null;
  const isCryptoCurrency =
    withdrawRow?.currency === "USDC" ||
    withdrawRow?.currency === "USDT" ||
    withdrawRow?.currency === "cUSD" ||
    withdrawRow?.currency === "CUSD";
  // #3473: when the member was asked, and the last day the expiry job stored.
  // Shown while the request waits on the member and on a request the job
  // ended. A member's fix and an admin's decision leave both dates on the row,
  // so every other status leaves them out.
  const payoutClock =
    withdrawRow &&
    (recordStatus === "awaiting_payout_details" || isExpiredRecord)
      ? payoutDetailsClock(withdrawRow)
      : null;
  const payoutClockLines = [
    payoutClock?.asked ? `Asked the member on ${payoutClock.asked}.` : null,
    payoutClock?.deadline
      ? `Last day to update: ${payoutClock.deadline.lastDay}. ${payoutClock.deadline.countdown}.`
      : null,
  ].filter((line): line is string => line !== null);

  /**
   * Approving is refused server-side without payout evidence
   * ("Bank-transfer payout evidence is required before approval"), yet the field
   * was labelled optional — the same trap the rejection reason had. An
   * already-attached slip counts: approval must not demand a fresh upload of
   * evidence the request already carries.
   */
  /**
   * Evidence is expected for every outcome EXCEPT a rejection. A refused payout
   * sent no money, so there is no slip in existence to attach — requiring one
   * would make rejecting impossible, and the operator would have to upload
   * something meaningless to get past the block. A rejection is evidenced by its
   * reason instead.
   */
  const slipRequired = !isRejecting && !isAskingForDetails;
  const correctionFieldsMissing =
    isAskingForDetails && !(form.payout_correction_fields ?? []).length;
  const payoutEvidenceMissing = slipRequired && !form.file && !storedSlipFile;

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    setForm((prev) => ({ ...prev, file }));
  };

  const handleSave = () => {
    const formData = new FormData();
    formData.append("id", form.id);
    formData.append("status", form.status);
    // Sent only with a rejection: the field is meaningless on an approval, and
    // attaching leftover text there would put a "reason" on a request nobody
    // refused.
    if (form.status === "rejected") {
      formData.append("rejection_reason", (form.rejection_reason ?? "").trim());
    }
    if (form.status === "awaiting_payout_details") {
      formData.append(
        "payout_correction_fields",
        (form.payout_correction_fields ?? []).join(","),
      );
      const note = (form.payout_correction_note ?? "").trim();
      if (note) formData.append("payout_correction_note", note);
    }
    if (form.file) {
      formData.append("file", form.file);
    }
    setIsLoading(true);
    client
      .patch(`/admin/update-request-withdraw`, formData, {
        headers: {
          "Content-Type": "multipart/form-data",
        },
      })
      .then(() => {
        setOpenModal(false);
        fetchData();
        setIsLoading(false);
      })
      .catch((err) => {
        setIsLoading(false);
        // #1351: this used to be `devError` alone, which is a no-op outside
        // development. Every server-side money guard lands here — illegal status
        // transition (409), payout evidence required before approval (409),
        // evidence immutable (409), concurrent edit (409), wallet frozen (403),
        // settlement kill-switch (503) — so in production a refused approval was
        // indistinguishable from a successful one: the modal simply stopped.
        // The operator believed the payout was approved and moved on, which is
        // how a withdrawal silently stays unpaid.
        toast.error(
          getApiErrorMessage(err, "Could not update the withdrawal request."),
        );
        devError("Failed to update withdraw request:", err);
      });
  };

  return (
    // A centred dialog rather than a fullscreen takeover: this is a short
    // review — payout, optional slip, status — and taking over the whole screen
    // cost the operator the row they were working from. Modal's non-fullscreen
    // branch already caps height and scrolls, so the content below no longer
    // manages its own flex/overflow.
    <Modal
      isOpen={Boolean(openModal)}
      onClose={() => setOpenModal(false)}
      showCloseButton={false}
      className="p-0"
    >
      <div className="flex flex-col p-5 sm:p-6">
        {/* Header is title only — the actions moved to a footer below. */}
        <div className="mb-4 w-full shrink-0 border-b border-gray-200 pb-4 dark:border-gray-800">
          <div className="min-w-0">
            <h4 className="text-title-sm mb-1 font-semibold text-gray-800 dark:text-white/90">
              Check Request Withdraw
            </h4>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              {viewMode
                ? // View mode has no status menu and no Save; describing them
                  // would send the operator looking for controls that are not
                  // there.
                  "This request has already been handled. Shown here as a record of the decision."
                : "Review this withdrawal request, set the status, and attach a payment slip. Save to update the request."}
            </p>
          </div>
        </div>
        {/* No nested scroller: the dialog itself is capped and scrolls. A second
            one here produced a scrollbar inside a scrollbar once the modal
            stopped filling the viewport. */}
        <div className="space-y-6">
          {/* MiniPay / manual-payout admin action. Renders only when the row is
            `withdraw_mode === "manual"` and `status === "pending"`. */}
          {session?.user ? (
            <ManualWithdrawMarkPaid
              withdraw={openModal as unknown as WithdrawList}
              onMarkedPaid={() => {
                setOpenModal(false);
                fetchData();
              }}
            />
          ) : null}
          {/* <div className="overflow-auto">
              <table>
                <thead>
                  <tr>
                    <th className="border px-4 py-2 text-left">
                      Conversion ID
                    </th>
                    <th className="border px-4 py-2 text-left">Detail</th>
                    <th className="border px-4 py-2 text-left">Sale Amount</th>
                    <th className="border px-4 py-2 text-left">Payout</th>
                    <th className="border px-4 py-2 text-left">Status</th>
                    <th className="border px-4 py-2 text-left">Currency</th>
                  </tr>
                </thead>
                <tbody>
                  {getDetailConversionWithdraw?.map(
                    (item: {
                      conversion_id: number;
                      sale_amount: string;
                      currency: string;
                      payout: string;
                      adv_sub2: string;
                      conversion_status: string;
                    }) => (
                      <tr key={item.conversion_id}>
                        <td className="border px-4 py-2">
                          {item.conversion_id}
                        </td>
                        <td className="max-w-[200px] overflow-auto border px-4 py-2">
                          <p className="text-nowrap">{item.adv_sub2}</p>
                        </td>

                        <td className="border px-4 py-2">
                          {item.currency !== "USDC" && item.currency !== "USDT" && item.currency !== "cUSD" && item.currency !== "CUSD"
                            ? formatPrice(Number(item.sale_amount))
                            : item.payout + " " + item.currency}
                        </td>
                        <td className="border px-4 py-2">
                          {item.currency !== "USDC" && item.currency !== "USDT" && item.currency !== "cUSD" && item.currency !== "CUSD"
                            ? formatPrice(Number(item.payout))
                            : item.payout + " " + item.currency}
                        </td>
                        <td className="border px-4 py-2">
                          {item.conversion_status}
                        </td>
                        <td className="border px-4 py-2">{item.currency}</td>
                      </tr>
                    ),
                  )}
                </tbody>
              </table>
            </div> */}
          {withdrawRow && transferBreakdown ? (
            <div>
              <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                Amount to transfer
              </p>
              <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                Send this amount to the member&apos;s bank or wallet. Do not
                send the wallet deduction.
              </p>
              <p className="inline-flex flex-wrap items-center gap-2 text-2xl font-semibold tracking-tight text-gray-900 dark:text-white">
                {`${formatWithdrawAmount(
                  transferBreakdown.total,
                  withdrawRow.currency,
                )}${withdrawRow.currency ? ` ${withdrawRow.currency}` : ""}`}
                <CopyButton
                  title="Copy transfer amount"
                  value={formatWithdrawTransferCopyAmount(
                    transferBreakdown.total,
                    withdrawRow.currency,
                  )}
                />
              </p>
              <div className="mt-3 space-y-1 text-sm text-gray-600 dark:text-gray-300">
                <p>
                  Wallet deducted:{" "}
                  {isCryptoCurrency
                    ? `${withdrawRow.amount_net} ${withdrawRow.currency}`
                    : `${formatPrice(withdrawRow.amount_net)}${
                        withdrawRow.currency ? ` ${withdrawRow.currency}` : ""
                      }`}
                  <span className="text-gray-500 dark:text-gray-400">
                    {" "}
                    (before fee)
                  </span>
                </p>
                {typeof withdrawRow.withdraw_fee_final === "number" ? (
                  <p>
                    Withdraw fee:{" "}
                    {formatWithdrawAmount(
                      withdrawRow.withdraw_fee_base ?? 0,
                      withdrawRow.currency,
                    )}
                    {withdrawRow.withdraw_fee_discount
                      ? ` − ${formatWithdrawAmount(
                          withdrawRow.withdraw_fee_discount ?? 0,
                          withdrawRow.currency,
                        )} coupon`
                      : ""}{" "}
                    →{" "}
                    {formatWithdrawAmount(
                      withdrawRow.withdraw_fee_final,
                      withdrawRow.currency,
                    )}
                    {!isCryptoCurrency && withdrawRow.currency
                      ? ` ${withdrawRow.currency}`
                      : ""}
                  </p>
                ) : transferBreakdown.fee > 0 ? (
                  <p>
                    Withdraw fee:{" "}
                    {`${formatWithdrawAmount(
                      transferBreakdown.fee,
                      withdrawRow.currency,
                    )}${withdrawRow.currency ? ` ${withdrawRow.currency}` : ""}`}
                  </p>
                ) : null}
                {withdrawRow.coupon_code ? (
                  <p>Coupon: {withdrawRow.coupon_code}</p>
                ) : null}
              </div>
            </div>
          ) : null}
          {payoutClockLines.length > 0 ? (
            <div>
              <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
                Bank details request
              </p>
              {payoutClockLines.map((line) => (
                <p
                  key={line}
                  className="text-head-md-desc text-gray-800 dark:text-white/90"
                >
                  {line}
                </p>
              ))}
            </div>
          ) : null}
          {viewMode ? (
            <>
              {/* ── Version 2: already decided — a record, not a form. ──────
                Approved/Paid are proven by a payment slip; a rejection by its
                reason. Each shows only the evidence its own outcome produced,
                so an empty slot never implies missing proof. */}
              {isReturnedRecord ? (
                <>
                  <div>
                    <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
                      Status
                    </p>
                    <p className="text-head-md-desc text-gray-800 dark:text-white/90">
                      Returned by the bank. The full amount, fee included, is
                      back in the member&apos;s balance.
                    </p>
                  </div>
                  <div>
                    <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
                      Reason for the return{" "}
                      <span className="font-normal text-gray-600 dark:text-gray-400">
                        (admin only)
                      </span>
                    </p>
                    <p className="text-head-md-desc rounded-lg border border-gray-200 bg-gray-50 px-4 py-2.5 break-words whitespace-pre-wrap text-gray-800 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300">
                      {/* The reason is admin-only and loaded by the Withdraw
                          Management list. Other screens do not carry it. */}
                      {recordedReturnReason ||
                        "Open this withdrawal from Withdraw Management to see the reason."}
                    </p>
                  </div>
                  <div>
                    <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
                      Return evidence
                    </p>
                    {storedReturnEvidence ? (
                      <RemoteOrBlobImage
                        src={pathImage(storedReturnEvidence)}
                        alt="Bank evidence of the return"
                        width={800}
                        height={512}
                        className="h-auto max-h-64 max-w-full rounded-lg border border-gray-200 dark:border-gray-600"
                        style={{ width: "auto", height: "auto" }}
                      />
                    ) : (
                      <p className="text-head-md-desc rounded-lg border border-dashed border-gray-300 px-4 py-2.5 text-gray-600 dark:border-gray-600 dark:text-gray-400">
                        Open this withdrawal from Withdraw Management to see the
                        evidence.
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
                      Member bank details
                    </p>
                    <p className="text-head-md-desc text-gray-800 dark:text-white/90">
                      {returnFixedAt
                        ? "The member has updated their bank details."
                        : "Waiting for the member to update their bank details."}
                    </p>
                  </div>
                </>
              ) : isRejectedRecord ? (
                <>
                  <div>
                    <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                      Status
                    </p>
                    <p className="text-sm text-gray-800 capitalize dark:text-white/90">
                      {withdrawStatusLabel(recordStatus, recordRejectionCode)}
                    </p>
                  </div>
                  <div>
                    <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                      {isExpiredRecord
                        ? "What happened"
                        : "Reason for rejection"}
                    </p>
                    <p className="rounded-lg border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm break-words whitespace-pre-wrap text-gray-700 dark:border-gray-800 dark:bg-white/[0.02] dark:text-gray-300">
                      {isExpiredRecord
                        ? PAYOUT_DETAILS_EXPIRED_EXPLANATION
                        : recordedRejectionReason || "No reason recorded."}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                      Payment slip
                    </p>
                    {storedSlipFile ? (
                      <RemoteOrBlobImage
                        src={pathImage(storedSlipFile)}
                        alt="Payment slip"
                        width={800}
                        height={512}
                        className="h-auto max-h-64 max-w-full rounded-lg border border-gray-200 dark:border-gray-600"
                        style={{ width: "auto", height: "auto" }}
                      />
                    ) : (
                      /* Absence must be visible: on a settled payout, "no proof
                       was attached" and "I have not scrolled to it" must not
                       look the same. */
                      <p className="rounded-lg border border-dashed border-gray-300 px-4 py-2.5 text-sm text-gray-500 dark:border-gray-600 dark:text-gray-400">
                        No payment slip attached.
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                      Status
                    </p>
                    <p className="text-sm text-gray-800 capitalize dark:text-white/90">
                      {recordStatus}
                    </p>
                  </div>
                  {canRecordReturn && withdrawRow ? (
                    <TransferReturnedAction
                      withdrawId={String(withdrawRow._id)}
                      onDone={() => {
                        setOpenModal(false);
                        fetchData();
                      }}
                    />
                  ) : null}
                </>
              )}
            </>
          ) : (
            <>
              <div>
                {/* Not "(optional)": the API refuses an approval without payout
                    evidence, so the old label promised something the server
                    would not honour. It genuinely is optional for a rejection or
                    while the request stays pending, hence the conditional. */}
                <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                  Payment slip{" "}
                  {slipRequired ? (
                    <span className="text-error-500" aria-hidden>
                      *
                    </span>
                  ) : (
                    <span className="font-normal text-gray-500 dark:text-gray-400">
                      (optional)
                    </span>
                  )}
                </p>
                <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                  {!slipRequired
                    ? isAskingForDetails
                      ? "Not needed — this only asks the member to correct bank details. No payment is sent."
                      : "Not needed for a rejection — no payment was sent."
                    : storedSlipFile
                      ? "Evidence already on file. Attach a new slip only if you need to replace it."
                      : "Required — attach proof that the payout was sent."}
                </p>
                <Input type="file" name="file" onChange={handleFileChange} />
              </div>
              {(form.file || (openModal as DataWithdrawsList).slip_file) && (
                <div className="mt-4 mb-4">
                  <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                    Preview
                  </p>
                  <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                    Uploaded or existing slip image.
                  </p>
                  <RemoteOrBlobImage
                    src={
                      fileUrl ??
                      pathImage((openModal as DataWithdrawsList).slip_file)
                    }
                    alt="Preview"
                    width={800}
                    height={512}
                    className="h-auto max-h-64 max-w-full rounded-lg border border-gray-200 dark:border-gray-600"
                    style={{ width: "auto", height: "auto" }}
                  />
                </div>
              )}
              <div>
                <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                  Status
                </p>
                <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                  Set the request status: Approve when paid, Reject to decline,
                  ask the member to update bank details, or leave Pending.
                </p>
                <Select
                  options={withdrawStatusSelectOptions(
                    openModal && (openModal as DataWithdrawsList).status,
                  )}
                  onChange={(e) => {
                    setForm((prev) => ({
                      ...prev,
                      status: e,
                    }));
                  }}
                  defaultValue={
                    form.status ||
                    ((openModal &&
                      (openModal as DataWithdrawsList).status) as string)
                  }
                  placeholder="Select Status"
                />
              </div>

              {/* Rejection reason — only for Reject, and required there. Rendered
                after Status because it is a consequence of that choice; appearing
                above it would read as a field you must fill before deciding. */}
              {isAskingForDetails && (
                <div>
                  <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                    What is wrong{" "}
                    <span className="text-error-500" aria-hidden>
                      *
                    </span>
                  </p>
                  <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                    The member will correct these fields. You never type their
                    account number.
                  </p>
                  <div className="space-y-2">
                    {PAYOUT_CORRECTION_FIELD_OPTIONS.map((field) => {
                      const checked = (
                        form.payout_correction_fields ?? []
                      ).includes(field.value);
                      return (
                        <label
                          key={field.value}
                          className="flex items-center gap-2 text-sm text-gray-800 dark:text-white/90"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setForm((prev) => {
                                const current =
                                  prev.payout_correction_fields ?? [];
                                const next = checked
                                  ? current.filter(
                                      (value) => value !== field.value,
                                    )
                                  : [...current, field.value];
                                return {
                                  ...prev,
                                  payout_correction_fields: next,
                                };
                              });
                            }}
                          />
                          {field.label}
                        </label>
                      );
                    })}
                  </div>
                  <p className="mt-3 mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                    Note to member
                  </p>
                  <textarea
                    aria-label="Note to member about payout details"
                    rows={3}
                    maxLength={500}
                    value={form.payout_correction_note ?? ""}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        payout_correction_note: e.target.value,
                      }))
                    }
                    placeholder="e.g. Account number must be digits, not a name."
                    className="shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden dark:border-gray-600 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30"
                  />
                </div>
              )}
              {isRejecting && (
                <div>
                  <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                    Reason for rejection{" "}
                    <span className="text-error-500" aria-hidden>
                      *
                    </span>
                  </p>
                  <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                    Required. Recorded against this request so the team can see
                    why it was refused.
                  </p>
                  <textarea
                    aria-label="Reason for rejection"
                    required
                    rows={3}
                    maxLength={500}
                    value={rejectionReason}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        rejection_reason: e.target.value,
                      }))
                    }
                    placeholder="e.g. Account name does not match the member's verified name."
                    className="shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden dark:border-gray-600 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30"
                  />
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer — actions bottom-right, after the fields they act on, which is
            where a dialog's confirm/cancel is looked for. `justify-end` puts
            Save last in reading order so it lands under the thumb on the right.
            Order in the DOM is Close-then-Save for the same reason: tabbing
            forward reaches Cancel before Confirm. */}
        <div className="mt-6 flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-gray-200 pt-4 dark:border-gray-800">
          <Button
            size="sm"
            variant="outline"
            onClick={() => setOpenModal(false)}
            disabled={isLoading}
          >
            Close
          </Button>
          {/* No Save in view mode: there is nothing this dialog could submit
              that the API would accept. A permanently-disabled button would
              still read as "there is an action here, just not yet". */}
          {!viewMode && (
            <Button
              size="sm"
              disabled={
                isLoading ||
                !dirty ||
                rejectionReasonMissing ||
                correctionFieldsMissing ||
                payoutEvidenceMissing
              }
              onClick={() => {
                if (
                  (openModal && (openModal as DataWithdrawsList).method) ===
                  "bank_transfer"
                ) {
                  handleSave();
                } else {
                  toast.error("Only bank transfer method can be updated.");
                }
              }}
              startIcon={
                isLoading ? (
                  <div className="h-3 w-3 animate-spin rounded-full border-b-2 border-blue-600"></div>
                ) : null
              }
            >
              Save Changes
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default ModalWithdraw;
