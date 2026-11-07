"use client";

import type { ChangeEvent } from "react";

import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import FormField, { type FormFieldOption } from "../ui/FormField";
import KeepFocus from "../ui/KeepFocus";
import KeyValueList from "../ui/KeyValueList";
import type { RoleChangeWords } from "./adminUsersModel";

/**
 * The role catalog the "New role" list is built from (#5705 review L3).
 * `onRetry` only when retrying can help: a refusal has none (checklist 11).
 */
export type RoleCatalogState =
  | { state: "ready" }
  | { state: "loading" }
  | { state: "error"; reason: string; onRetry?: () => void };

export type ChangeRoleDialogProps = {
  /** "Change role for mali.t", or "Change your own role". */
  title: string;
  name: string;
  email: string;
  countriesLabel: string;
  /** The role the row shows now, in words. */
  nowLabel: string;
  options: readonly FormFieldOption[];
  /** The picked role, a UI id. */
  pick: string;
  /** The picked role's catalog description, when the catalog has one. */
  pickDescription?: string;
  /** What the pick changes; null while the pick is the role they have. */
  words: RoleChangeWords | null;
  /** Why this viewer may not change this admin's role now; null when they may. */
  blocked: string | null;
  catalog: RoleCatalogState;
  /** A role or countries write is running: every control is off. */
  busy: boolean;
  /** Save role is on: a different role is picked and nothing is running. */
  canSave: boolean;
  /** The server's refusal, or the no-clear-answer words. */
  error: string | null;
  onPick: (roleId: string) => void;
  onSave: () => void;
  /** Cancel or Escape. */
  onCancel: () => void;
  /** The row's More, where focus goes back on close: the menu item that opened this has left the page. */
  returnFocus: () => HTMLElement | null;
};

/**
 * Change role (#5705, UX review item 3): the only way to change an admin's
 * role. It names the admin, their countries and the role they have, and says
 * what the picked role changes. An arrow key on the list only changes the
 * pick; nothing is sent until Save role.
 */
export default function ChangeRoleDialog({
  title,
  name,
  email,
  countriesLabel,
  nowLabel,
  options,
  pick,
  pickDescription,
  words,
  blocked,
  catalog,
  busy,
  canSave,
  error,
  onPick,
  onSave,
  onCancel,
  returnFocus,
}: ChangeRoleDialogProps) {
  let line;
  if (blocked) {
    line = <p className="text-ggc-body text-ggc-ink m-0">{blocked}</p>;
  } else if (words) {
    line = (
      <>
        <p className="text-ggc-body text-ggc-ink m-0 font-bold">
          {words.change}
        </p>
        <p className="text-ggc-body text-ggc-ink m-0">{words.consequence}</p>
      </>
    );
  } else if (catalog.state === "loading") {
    line = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">Loading the roles…</p>
    );
  } else if (catalog.state === "ready") {
    line = (
      <p className="text-ggc-body text-ggc-ink-muted m-0">
        Pick a different role to save.
      </p>
    );
  } else {
    line = null;
  }
  return (
    <Dialog
      title={title}
      subtitle="Nothing changes until you press Save role."
      busy={busy}
      onClose={onCancel}
      returnFocus={returnFocus}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!canSave}
            onClick={() => {
              if (canSave) onSave();
            }}
          >
            Save role
          </Button>
        </>
      }
    >
      <KeyValueList
        labelWidth={128}
        parts={[
          {
            items: [
              { label: "Admin", value: name },
              { label: "Email", value: email },
              { label: "Countries", value: countriesLabel },
              { label: "Role now", value: nowLabel },
            ],
          },
        ]}
      />
      <FormField
        as="select"
        label="New role"
        value={pick}
        options={options}
        disabled={busy}
        help={pickDescription}
        onChange={(event: ChangeEvent<HTMLSelectElement>) =>
          onPick(event.target.value)
        }
      />
      {/* Read out as the pick changes, so a screen reader hears what it does. */}
      <div aria-live="polite" className="flex flex-col gap-1">
        {line}
      </div>
      {/* Try again leaves with the failure: focus then stays in the dialog. */}
      <KeepFocus className="contents">
        {catalog.state === "error" ? (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-ggc-body text-ggc-danger m-0">
              Could not load the roles, so there is nothing to pick.{" "}
              {catalog.reason}
            </p>
            {catalog.onRetry ? (
              <Button variant="secondary" onClick={catalog.onRetry}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}
      </KeepFocus>
      {error ? (
        <p role="alert" className="text-ggc-body text-ggc-danger m-0">
          {error}
        </p>
      ) : null}
    </Dialog>
  );
}
