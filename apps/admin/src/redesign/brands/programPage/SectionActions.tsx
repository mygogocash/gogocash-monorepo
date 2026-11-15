"use client";

import { useId, type ReactNode } from "react";

import {
  FEE_STRUCTURE_FAILED,
  FEE_STRUCTURE_LOADING,
} from "@/lib/commissionFee";

import Button from "../../ui/Button";

export const SECTION_BLOCKED = "Save or cancel the open section first.";
/** #5466: why every Edit is off while the program is read again after a save. */
export const SECTION_REFRESHING = "Loading the saved program.";
/**
 * #5512: why Cashback's Edit is off until Fee Structure answers. A Cashback
 * draft shows and saves its rates with the fee it opened with, so it waits
 * for the real fee instead of opening on the 30% fallback.
 */
export const SECTION_FEE_LOADING = FEE_STRUCTURE_LOADING;
/**
 * #5525: why Cashback's Edit stays off when Fee Structure's read failed. A
 * draft opened on the 30% fallback held stored rates to the fallback limit,
 * and when the real fee is not 30% its advice steered the admin to a lower
 * rate or to Manual. The section says the read failed and offers Try again.
 */
export const SECTION_FEE_FAILED = FEE_STRUCTURE_FAILED;

export type SectionEdit = {
  canEdit: boolean;
  /** This section is the one open for editing. */
  open: boolean;
  /**
   * Edit stays off: another section is open, or (#5466) the program is
   * being read again after a save, or (#5512) Cashback waits for Fee
   * Structure, or (#5525) Fee Structure's read failed.
   */
  blocked: boolean;
  /** Why Edit is off. Unset: another section is open. */
  blockedReason?: string;
  /**
   * #5525: set when Edit is off because Fee Structure's read failed. The
   * section says so and offers Try again, which reads the fee again.
   */
  onReadFeeAgain?: () => void;
  onEdit: () => void;
  onClose: () => void;
  onSaved: (message: string) => void;
};

/**
 * Edit, or Cancel and Save, for one program section. A blocked Edit says why
 * in its title for the pointer and, through `aria-describedby`, to a screen
 * reader (#5512): a title alone is not reliably read, and a disabled button
 * cannot take focus to show it.
 */
export default function SectionActions({
  title,
  editing,
  canEdit,
  blocked,
  blockedReason = SECTION_BLOCKED,
  saving,
  saveLabel = "Save changes",
  onEdit,
  onCancel,
  onSave,
  leading,
  reasonId,
  showEdit = true,
}: {
  title: string;
  editing: boolean;
  canEdit: boolean;
  blocked: boolean;
  /** Why Edit is off; another section is open when unset. */
  blockedReason?: string;
  saving: boolean;
  saveLabel?: string;
  onEdit: () => void;
  onCancel: () => void;
  onSave: () => void;
  /** A second action beside Edit, such as Plan an upsize event. */
  leading?: ReactNode;
  /**
   * The id of the blocked reason, so a `leading` action that is off for the
   * same reason can point at it too. Unset: one of its own.
   */
  reasonId?: string;
  /**
   * #6498: false hides this section's own Edit while `leading` stays, for an
   * admin who may set up the upsize but not change Cashback.
   */
  showEdit?: boolean;
}) {
  const ownReasonId = useId();
  const describedBy = reasonId ?? ownReasonId;
  if (!canEdit) return null;
  if (editing) {
    return (
      <>
        <Button
          variant="secondary"
          size="header"
          disabled={saving}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button size="header" disabled={saving} onClick={onSave}>
          {saving ? "Saving…" : saveLabel}
        </Button>
      </>
    );
  }
  if (!showEdit) return <>{leading}</>;
  return (
    <>
      {leading}
      <Button
        variant="secondary"
        size="header"
        disabled={blocked}
        title={blocked ? blockedReason : undefined}
        aria-describedby={blocked ? describedBy : undefined}
        aria-label={`Edit ${title.toLowerCase()}`}
        onClick={onEdit}
      >
        Edit
      </Button>
      {blocked ? (
        <span id={describedBy} className="sr-only">
          {blockedReason}
        </span>
      ) : null}
    </>
  );
}
