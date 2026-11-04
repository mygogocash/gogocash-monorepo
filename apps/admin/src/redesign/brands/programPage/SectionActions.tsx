"use client";

import type { ReactNode } from "react";

import Button from "../../ui/Button";

export const SECTION_BLOCKED = "Save or cancel the open section first.";
/** #5466: why every Edit is off while the program is read again after a save. */
export const SECTION_REFRESHING = "Loading the saved program.";

export type SectionEdit = {
  canEdit: boolean;
  /** This section is the one open for editing. */
  open: boolean;
  /**
   * Edit stays off: another section is open, or (#5466) the program is
   * being read again after a save.
   */
  blocked: boolean;
  /** Why Edit is off, for its title. Unset: another section is open. */
  blockedReason?: string;
  onEdit: () => void;
  onClose: () => void;
  onSaved: (message: string) => void;
};

/** Edit, or Cancel and Save, for one program section. */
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
}) {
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
  return (
    <>
      {leading}
      <Button
        variant="secondary"
        size="header"
        disabled={blocked}
        title={blocked ? blockedReason : undefined}
        aria-label={`Edit ${title.toLowerCase()}`}
        onClick={onEdit}
      >
        Edit
      </Button>
    </>
  );
}
