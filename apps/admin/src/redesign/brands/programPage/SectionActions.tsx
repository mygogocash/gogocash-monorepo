"use client";

import type { ReactNode } from "react";

import Button from "../../ui/Button";

const BLOCKED = "Save or cancel the open section first.";

export type SectionEdit = {
  canEdit: boolean;
  /** This section is the one open for editing. */
  open: boolean;
  /** Another section is open, so Edit stays off. */
  blocked: boolean;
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
        title={blocked ? BLOCKED : undefined}
        aria-label={`Edit ${title.toLowerCase()}`}
        onClick={onEdit}
      >
        Edit
      </Button>
    </>
  );
}
