"use client";

import { useState } from "react";

import { Modal } from "@/components/ui/modal";

type ConfirmDialogProps = {
  /** Whether the dialog is visible. */
  isOpen: boolean;
  /** Main question, e.g. "Are you sure to remove this item?". */
  title: string;
  /** Optional supporting line, e.g. "You cannot undo this action later". */
  description?: string;
  /** Confirm button text (defaults to "Confirm"). */
  confirmLabel?: string;
  /** Cancel button text (defaults to "Cancel"). */
  cancelLabel?: string;
  /** Visual tone of the confirm button. Destructive actions use "danger". */
  tone?: "danger" | "default";
  /** When true, both actions are disabled (e.g. a request is in flight). */
  busy?: boolean;
  /**
   * Danger-zone friction for irreversible actions (checklist.design admin
   * panel): when set, the member must type this exact phrase before the
   * confirm button enables. Reserve it for actions with no undo — deletes and
   * ownership transfers — not for routine status changes.
   */
  typedConfirmation?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

/**
 * Reusable confirmation dialog. Mirrors the styled confirm modal used on the
 * Admin Users page so destructive actions share one look. Prefer this over
 * `window.confirm` for anything that needs a title + supporting line.
 */
export default function ConfirmDialog({
  isOpen,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  busy = false,
  typedConfirmation,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const [typedValue, setTypedValue] = useState("");
  // A dialog that reopens for a different row must not inherit the previous
  // confirmation text. Reset via the adjust-state-during-render pattern (the
  // repo's react-contract lint forbids setState inside effects, and React's
  // docs prescribe exactly this shape for derived resets).
  const [prevIsOpen, setPrevIsOpen] = useState(isOpen);
  if (prevIsOpen !== isOpen) {
    setPrevIsOpen(isOpen);
    if (!isOpen) setTypedValue("");
  }
  const typedGateOpen =
    typedConfirmation === undefined || typedValue === typedConfirmation;
  const confirmClasses =
    tone === "danger"
      ? "bg-red-600 text-white hover:bg-red-700 dark:bg-red-500 dark:hover:bg-red-600"
      : "bg-brand-500 text-white hover:bg-brand-600";

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!busy) onCancel();
      }}
      showCloseButton={false}
      className="max-w-md p-6"
    >
      <div className="text-center sm:text-left">
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
          {title}
        </h3>
        {description ? (
          <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
            {description}
          </p>
        ) : null}
        {typedConfirmation !== undefined ? (
          <div className="mt-4">
            <label className="text-xs font-medium text-gray-500 dark:text-gray-400">
              Type{" "}
              <span className="font-semibold text-gray-900 dark:text-white">
                {typedConfirmation}
              </span>{" "}
              to confirm
            </label>
            <input
              type="text"
              value={typedValue}
              onChange={(event) => setTypedValue(event.target.value)}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-red-500 focus:outline-none disabled:opacity-50 dark:border-gray-600 dark:bg-gray-900 dark:text-white"
            />
          </div>
        ) : null}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy || !typedGateOpen}
            className={`rounded-lg px-4 py-2 text-sm font-medium disabled:opacity-50 ${confirmClasses}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
}
