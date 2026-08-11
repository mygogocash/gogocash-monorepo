import { RemoteOrBlobImage } from "@/components/common/RemoteOrBlobImage";
import toast from "react-hot-toast";
import Button from "../ui/button/Button";
import { Modal } from "../ui/modal";
import Select from "../form/Select";
import Input from "../form/input/InputField";
import { formatPrice, pathImage } from "@/utils/helper";
import type { WithdrawRequestForm } from "./types";
import { DataWithdrawsList } from "@/types/api";
import { useDataSession } from "@/hooks/useDataSession";
import { useObjectUrl } from "@/hooks/useObjectUrl";
import { ManualWithdrawMarkPaid } from "./ManualWithdrawMarkPaid";
import type { WithdrawList } from "@/types/withdraw";
import { useState } from "react";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";
import { isDirty } from "@/lib/isDirty";
import { resolveBankPayoutAmount } from "@/lib/withdrawBankPayout";
/** What an operator may SET from this menu. Deliberately not the full vocabulary. */
const SETTABLE_STATUS_OPTIONS = [
  { label: "Approve", value: "approved" },
  { label: "Reject", value: "rejected" },
  { label: "Pending", value: "pending" },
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
  const options: { label: string; value: string; disabled?: boolean }[] =
    SETTABLE_STATUS_OPTIONS.map((option) => ({ ...option }));

  // The VALUE must be the raw stored string, because that is what `defaultValue`
  // receives — a legacy `"  Paid  "` row would otherwise still render blank, since
  // a trimmed option value would not match the untrimmed selected value. Only the
  // LABEL is cleaned up for display.
  const raw = typeof currentStatus === "string" ? currentStatus : "";
  const canonical = raw.trim().toLowerCase();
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
  };
  const currentSnapshot = {
    status: form.status,
    hasFile: Boolean(form.file),
  };
  const dirty = isDirty(currentSnapshot, initialSnapshot);
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] || null;
    setForm((prev) => ({ ...prev, file }));
  };

  const handleSave = () => {
    const formData = new FormData();
    formData.append("id", form.id);
    formData.append("status", form.status);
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
    <Modal
      isOpen={Boolean(openModal)}
      onClose={() => setOpenModal(false)}
      isFullscreen
      showCloseButton={false}
      className="p-0"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5 sm:p-6 md:p-8 lg:p-10">
        <div className="mb-4 flex w-full shrink-0 flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-4 dark:border-gray-700">
          <div className="min-w-0">
            <h4 className="text-title-sm mb-1 font-semibold text-gray-800 dark:text-white/90">
              Check Request Withdraw
            </h4>
            <p className="text-sm text-gray-500 dark:text-gray-400">
              Review this withdrawal request, set the status, and optionally
              attach a payment slip. Save to update the request.
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <Button
              size="sm"
              variant="outline"
              onClick={() => setOpenModal(false)}
              disabled={isLoading}
            >
              Close
            </Button>
            <Button
              size="sm"
              disabled={isLoading || !dirty}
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
          </div>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pb-4">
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
          <div>
            <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
              Total Payout
            </p>
            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
              Amount deducted from the customer wallet (before bank fee).
            </p>
            <p className="text-lg font-semibold text-gray-800 dark:text-white/90">
              {(openModal as DataWithdrawsList).currency !== "USDC" &&
              (openModal as DataWithdrawsList).currency !== "USDT" &&
              (openModal as DataWithdrawsList).currency !== "cUSD" &&
              (openModal as DataWithdrawsList).currency !== "CUSD"
                ? formatPrice((openModal as DataWithdrawsList)?.amount_net)
                : (openModal as DataWithdrawsList)?.amount_net +
                  " " +
                  (openModal as DataWithdrawsList)?.currency}
            </p>
            {typeof (openModal as DataWithdrawsList).withdraw_fee_final ===
            "number" ? (
              <div className="mt-3 space-y-1 text-sm text-gray-600 dark:text-gray-300">
                <p>
                  Withdraw fee:{" "}
                  {formatPrice(
                    (openModal as DataWithdrawsList).withdraw_fee_base ?? 0,
                  )}
                  {(openModal as DataWithdrawsList).withdraw_fee_discount
                    ? ` − ${formatPrice(
                        (openModal as DataWithdrawsList)
                          .withdraw_fee_discount ?? 0,
                      )} coupon`
                    : ""}{" "}
                  →{" "}
                  {formatPrice(
                    (openModal as DataWithdrawsList).withdraw_fee_final ?? 0,
                  )}
                </p>
                {(openModal as DataWithdrawsList).coupon_code ? (
                  <p>Coupon: {(openModal as DataWithdrawsList).coupon_code}</p>
                ) : null}
                <p className="text-base font-semibold text-gray-800 dark:text-white/90">
                  Bank payout:{" "}
                  {(openModal as DataWithdrawsList).currency !== "USDC" &&
                  (openModal as DataWithdrawsList).currency !== "USDT" &&
                  (openModal as DataWithdrawsList).currency !== "cUSD" &&
                  (openModal as DataWithdrawsList).currency !== "CUSD"
                    ? formatPrice(
                        resolveBankPayoutAmount(openModal as DataWithdrawsList),
                      )
                    : `${resolveBankPayoutAmount(
                        openModal as DataWithdrawsList,
                      )} ${(openModal as DataWithdrawsList).currency}`}
                </p>
              </div>
            ) : null}
          </div>
          <div>
            <p className="mb-1 text-sm font-medium text-gray-700 dark:text-gray-300">
              Payment slip (optional)
            </p>
            <p className="mb-2 text-xs text-gray-500 dark:text-gray-400">
              Upload proof of payment if you have already processed this
              withdrawal.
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
              Set the request status: Approve when paid, Reject to decline, or
              leave Pending.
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
        </div>
      </div>
    </Modal>
  );
};

export default ModalWithdraw;
