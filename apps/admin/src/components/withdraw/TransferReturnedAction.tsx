import { useState } from "react";
import toast from "react-hot-toast";

import Button from "../ui/button/Button";
import client from "@/lib/axios/client";
import { devError } from "@/lib/devConsole";
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

const MEMBER_FIX_FIELD_OPTIONS = [
  { label: "Account number", value: "account_number" },
  { label: "Account name", value: "account_name" },
  { label: "Bank name", value: "bank_name" },
] as const;

const TEXTAREA_CLASS =
  "shadow-theme-xs focus:border-brand-300 focus:ring-brand-500/10 dark:focus:border-brand-800 w-full rounded-lg border border-gray-300 text-head-sm px-4 py-2.5 text-gray-800 placeholder:text-gray-400 focus:ring-3 focus:outline-hidden dark:border-gray-600 dark:bg-gray-900 dark:text-white/90 dark:placeholder:text-white/30";

/**
 * "Transfer returned" on an approved bank transfer (#3113).
 *
 * Founder decision Q2 (2026-10-03): when the bank sends a confirmed transfer
 * back, the member gets a full refund and restore. The API puts the whole
 * amount, fee included, back in Available, restores the fee coupon or GoGoPass
 * waiver slot, flags the payout method and tells the member to fix it.
 *
 * The reason is admin-only (the member is told what to fix, not why), and the
 * bank's evidence is required: the server refuses either missing. The form
 * mirrors that so the operator does not find out after clicking.
 */
export function TransferReturnedAction({
  withdrawId,
  onDone,
}: {
  withdrawId: string;
  onDone: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fields, setFields] = useState<string[]>(["account_number"]);
  const [note, setNote] = useState("");
  const [isLoading, setIsLoading] = useState(false);

  const canSubmit =
    !isLoading && Boolean(reason.trim()) && Boolean(file) && fields.length > 0;

  const submit = () => {
    if (!file) return;
    const formData = new FormData();
    formData.append("id", withdrawId);
    formData.append("status", "returned");
    formData.append("return_reason", reason.trim());
    formData.append("payout_correction_fields", fields.join(","));
    const trimmedNote = note.trim();
    if (trimmedNote) formData.append("payout_correction_note", trimmedNote);
    formData.append("file", file);
    setIsLoading(true);
    client
      .patch(`/admin/update-request-withdraw`, formData, {
        headers: { "Content-Type": "multipart/form-data" },
      })
      .then(() => {
        setIsLoading(false);
        toast.success(
          "Transfer recorded as returned. The member's balance is restored.",
        );
        onDone();
      })
      .catch((err) => {
        setIsLoading(false);
        // Every server guard lands here: not approved (409), double-submit
        // (409), missing reason or evidence (400), and the Accountant-only
        // money approval (403, which names the role to ask for). Say so
        // instead of closing.
        toast.error(
          getApiErrorMessage(err, "Could not record the returned transfer."),
        );
        devError("Failed to record returned transfer:", err);
      });
  };

  if (!open) {
    return (
      <div>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          Transfer returned
        </Button>
        <p className="text-head-sm-desc mt-1 text-gray-600 dark:text-gray-400">
          Use only when the bank sent this payout back. The full amount, fee
          included, goes back to the member&apos;s balance.
        </p>
      </div>
    );
  }

  return (
    <div className="border-brand-200 dark:border-brand-500/25 space-y-3 rounded-lg border p-4">
      <p className="text-head-sm font-medium text-gray-800 dark:text-white/90">
        Record a returned transfer
      </p>
      <p className="text-head-sm-desc text-gray-600 dark:text-gray-400">
        The member gets the full amount back, fee included, and any fee coupon
        or GoGoPass waiver is restored. They are asked to fix their payout
        details before withdrawing again.
      </p>
      <div>
        <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
          Reason{" "}
          <span className="text-red-500" aria-hidden>
            *
          </span>{" "}
          <span className="font-normal text-gray-600 dark:text-gray-400">
            (admin only, not shown to the member)
          </span>
        </p>
        <textarea
          aria-label="Reason the transfer was returned"
          required
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. KBank returned it: account closed."
          className={TEXTAREA_CLASS}
        />
      </div>
      <div>
        <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
          Bank evidence{" "}
          <span className="text-red-500" aria-hidden>
            *
          </span>
        </p>
        <input
          type="file"
          aria-label="Bank evidence of the return"
          accept="image/*"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="text-head-sm block w-full text-gray-800 dark:text-gray-300"
        />
      </div>
      <div>
        <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
          What the member must fix
        </p>
        <div className="space-y-2">
          {MEMBER_FIX_FIELD_OPTIONS.map((field) => {
            const checked = fields.includes(field.value);
            return (
              <label
                key={field.value}
                className="text-head-sm flex items-center gap-2 text-gray-800 dark:text-white/90"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    setFields((current) =>
                      checked
                        ? current.filter((value) => value !== field.value)
                        : [...current, field.value],
                    )
                  }
                />
                {field.label}
              </label>
            );
          })}
        </div>
      </div>
      <div>
        <p className="text-head-sm mb-1 font-medium text-gray-800 dark:text-gray-300">
          Note to member{" "}
          <span className="font-normal text-gray-600 dark:text-gray-400">
            (optional)
          </span>
        </p>
        <textarea
          aria-label="Note to member about the returned transfer"
          rows={2}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. Please add an account in your own name."
          className={TEXTAREA_CLASS}
        />
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <Button
          size="sm"
          variant="outline"
          onClick={() => setOpen(false)}
          disabled={isLoading}
        >
          Cancel
        </Button>
        <Button size="sm" disabled={!canSubmit} onClick={submit}>
          Record returned transfer
        </Button>
      </div>
    </div>
  );
}
