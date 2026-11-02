"use client";

import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import type { AdminV2Role } from "@gogocash/contracts";

import Button from "../ui/Button";
import DetailPanel from "../ui/DetailPanel";
import FormField, { type FormFieldOption } from "../ui/FormField";
import Notice from "../ui/Notice";
import {
  CUSTOM_ROLE_AREAS,
  STARTING_SETS,
  actionCountLine,
  draftChanged,
  heldLeftOutNote,
  limitToCustomRole,
  roleDraftProblems,
  ticksChanged,
  toggleCustomRolePermission,
  type RoleDraft,
} from "./rolesModel";

/** What the editor opens on: a new role, a new role copied from a built-in one, or a custom role to edit. */
export type RoleEditorTarget =
  { mode: "make"; from?: AdminV2Role } | { mode: "edit"; role: AdminV2Role };

/** What the page asks the open editor before it closes it for something else. */
export type RoleEditorHandle = {
  /** Something typed or ticked that closing would lose. */
  hasChanges: () => boolean;
};

type Props = {
  ref?: Ref<RoleEditorHandle>;
  target: RoleEditorTarget;
  busy: boolean;
  /** The server's refusal, as it came. */
  error: string | null;
  onClose: () => void;
  onSubmit: (draft: RoleDraft) => void;
};

const NOTHING = "";
const FROM_ROLE = "role:";

type Start = { value: string; permissions: string[]; leftOut: string[] };

function initialStart(target: RoleEditorTarget): Start {
  if (target.mode === "edit") {
    const { kept, leftOut } = limitToCustomRole(target.role.permissions);
    return { value: NOTHING, permissions: kept, leftOut };
  }
  if (target.from) {
    const { kept, leftOut } = limitToCustomRole(target.from.permissions);
    return {
      value: `${FROM_ROLE}${target.from.id}`,
      permissions: kept,
      leftOut,
    };
  }
  return { value: NOTHING, permissions: [], leftOut: [] };
}

/**
 * Board 1C, Make a role (and Edit, the same panel for a custom role): the
 * name, where it starts from, what it is for, the ticks, and a running count
 * of the ticks over the buttons. The ticks offer
 * only what a custom role may hold (D6, #4348); a ready set or a built-in role
 * is cut down to that, and the panel names what it left out. A custom role
 * saved before the list shrank keeps those actions on a rename; the note says
 * when a tick change would take them from the admins on it.
 */
export default function RoleEditorPanel({
  ref,
  target,
  busy,
  error,
  onClose,
  onSubmit,
}: Props) {
  const editing = target.mode === "edit" ? target.role : null;
  const from = target.mode === "make" ? target.from : undefined;
  const start = initialStart(target);
  const idPrefix = useId();

  const [label, setLabel] = useState(editing?.label ?? "");
  const [description, setDescription] = useState(editing?.description ?? "");
  const [startFrom, setStartFrom] = useState(start.value);
  const [permissions, setPermissions] = useState<string[]>(start.permissions);
  const [leftOut, setLeftOut] = useState<string[]>(start.leftOut);
  const [tried, setTried] = useState(false);
  const actionsRef = useRef<HTMLFieldSetElement>(null);

  const draft: RoleDraft = { label, description, permissions };
  const original = editing ?? undefined;
  const problems = tried ? roleDraftProblems(draft, original) : {};
  const ticked = new Set(permissions);
  const changed = draftChanged(
    {
      label: editing?.label ?? "",
      description: editing?.description ?? "",
      permissions: start.permissions,
    },
    draft,
  );
  useImperativeHandle(ref, () => ({ hasChanges: () => changed }), [changed]);

  let leftOutNote: string | null = null;
  if (leftOut.length > 0) {
    leftOutNote = editing
      ? heldLeftOutNote(
          leftOut,
          editing.adminCount,
          ticksChanged(editing, permissions),
        )
      : `Left out, because a custom role cannot hold them: ${leftOut.join(", ")}.`;
  }

  const startOptions: FormFieldOption[] = [
    { value: NOTHING, label: "Nothing ticked" },
    ...(from
      ? [{ value: `${FROM_ROLE}${from.id}`, label: `${from.label} (built in)` }]
      : []),
    ...STARTING_SETS.map((set) => ({ value: set.id, label: set.label })),
  ];

  function pickStart(value: string) {
    setStartFrom(value);
    if (from && value === `${FROM_ROLE}${from.id}`) {
      const limited = limitToCustomRole(from.permissions);
      setPermissions(limited.kept);
      setLeftOut(limited.leftOut);
      return;
    }
    const set = STARTING_SETS.find((candidate) => candidate.id === value);
    setPermissions(set ? [...set.permissions] : []);
    setLeftOut(set ? [...set.leftOut] : []);
  }

  const labelId = `${idPrefix}-label`;
  const descriptionId = `${idPrefix}-description`;

  function submit() {
    // Draw the problems before focus moves, so the field it lands on is read
    // out with its problem (WCAG 3.3.1).
    flushSync(() => setTried(true));
    const found = roleDraftProblems(draft, original);
    if (Object.keys(found).length === 0) {
      onSubmit(draft);
      return;
    }
    if (found.label) document.getElementById(labelId)?.focus();
    else if (found.description) document.getElementById(descriptionId)?.focus();
    else {
      actionsRef.current
        ?.querySelector<HTMLInputElement>('input[type="checkbox"]')
        ?.focus();
    }
  }

  const title = editing ? `Edit ${editing.label}` : "Make a role";
  /** Board 1C's running count, named for the role as typed so far. */
  const countName = label.trim() || (editing ? editing.label : "New role");
  const actionsProblemId = `${idPrefix}-actions-problem`;

  return (
    <DetailPanel
      open
      title={title}
      density="roomy"
      closeLabel="Close without saving"
      recordId={editing?.id ?? `make-${from?.id ?? "new"}`}
      onClose={onClose}
      footer={
        <>
          {error ? (
            <p
              role="alert"
              className="text-ggc-body text-ggc-danger-strong m-0"
            >
              {error}
            </p>
          ) : null}
          <p className="text-ggc-caption text-ggc-ink-muted m-0">
            {`${countName}: ${actionCountLine(permissions.length)}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={submit}>
              {editing ? "Save role" : "Make role"}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
          </div>
        </>
      }
    >
      <FormField
        id={labelId}
        label="Name"
        value={label}
        disabled={busy}
        state={problems.label ? "invalid" : "default"}
        help={
          problems.label ?? "Up to 60 characters. Admins see it on Admin users."
        }
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          setLabel(event.target.value)
        }
      />
      {editing ? null : (
        <FormField
          as="select"
          label="Start from"
          options={startOptions}
          value={startFrom}
          disabled={busy}
          help="Picking a set replaces the ticks below."
          onChange={(event: ChangeEvent<HTMLSelectElement>) =>
            pickStart(event.target.value)
          }
        />
      )}
      <FormField
        id={descriptionId}
        as="textarea"
        label="What it is for"
        optional
        rows={2}
        value={description}
        disabled={busy}
        state={problems.description ? "invalid" : "default"}
        help={problems.description ?? "Up to 200 characters."}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
          setDescription(event.target.value)
        }
      />
      {leftOutNote ? (
        <div role="note">
          <Notice tone="rule">{leftOutNote}</Notice>
        </div>
      ) : null}
      <fieldset
        ref={actionsRef}
        className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0"
        aria-describedby={problems.permissions ? actionsProblemId : undefined}
      >
        <legend className="text-ggc-card-title text-ggc-ink m-0 mb-1 p-0 font-bold">
          What it can do
        </legend>
        {problems.permissions ? (
          // An alert: a group's description is not read out reliably when
          // focus lands on its first tick.
          <p
            id={actionsProblemId}
            role="alert"
            className="text-ggc-body text-ggc-danger-strong m-0"
          >
            {problems.permissions}
          </p>
        ) : null}
        {CUSTOM_ROLE_AREAS.map((area) => (
          <fieldset
            key={area.title}
            className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
          >
            <legend className="text-ggc-body text-ggc-ink m-0 mb-1 p-0 font-bold">
              {area.title}
            </legend>
            {area.choices.map((choice) => {
              const describedBy = `${idPrefix}-${choice.id}`;
              return (
                <label key={choice.id} className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="accent-ggc-accent mt-0.5 size-4.5 shrink-0"
                    aria-label={choice.label}
                    aria-describedby={describedBy}
                    checked={ticked.has(choice.id)}
                    disabled={busy}
                    onChange={(event) =>
                      setPermissions((current) =>
                        toggleCustomRolePermission(
                          current,
                          choice.id,
                          event.target.checked,
                        ),
                      )
                    }
                  />
                  <span className="flex min-w-0 flex-col">
                    <span className="text-ggc-body text-ggc-ink">
                      {choice.label}
                    </span>
                    <span
                      id={describedBy}
                      className="text-ggc-caption text-ggc-ink-muted"
                    >
                      {choice.description}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
        ))}
      </fieldset>
    </DetailPanel>
  );
}
