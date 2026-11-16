"use client";

import { useId } from "react";

import { canGivePosition } from "./accessCatalog";

export type CustomPosition = { id: string; label: string };

type Props = {
  value: string;
  granterApiRole: unknown;
  /** Custom roles from the Roles page. */
  customRoles: readonly CustomPosition[];
  readOnly?: boolean;
  /**
   * Positions the server takes here. One this admin may give but the server
   * cannot take yet (a custom role at invite) is drawn as it is, unclickable.
   */
  takenIds?: readonly string[];
  hint?: string;
  onChange: (position: string) => void;
};

const BUILT_IN: readonly { id: string; label: string; desc: string }[] = [
  {
    id: "super_admin",
    label: "Super Admin",
    desc: "Everything, including the team and every setting.",
  },
  {
    id: "admin",
    label: "Admin",
    desc: "Runs the day to day: money decisions, brands, quests.",
  },
  {
    id: "accountant",
    label: "Accountant",
    desc: "Approves money. Reads everything else.",
  },
  {
    id: "editor",
    label: "Editor",
    desc: "Content: brands, banners, coupons, conversions.",
  },
  {
    id: "viewer",
    label: "Viewer",
    desc: "Reads only. Tick actions to let them do more.",
  },
];

function whyNot(label: string, custom: boolean): string {
  if (custom) return "Only a Super Admin can give a custom role.";
  const article = /^[AEIOU]/.test(label) ? "an" : "a";
  return `Only a Super Admin can add ${article} ${label}.`;
}

/**
 * The Position list (Admin Access Setup board, approved 16 Nov 2026): every
 * position, then the custom roles, each with one line on what it does. A
 * position this admin cannot give is crossed out with the reason.
 */
export default function PositionCards({
  value,
  granterApiRole,
  customRoles,
  readOnly = false,
  takenIds,
  hint,
  onChange,
}: Props) {
  const name = useId();
  const custom = customRoles.map((role) => ({
    id: role.id,
    label: role.label,
    desc: "Custom role from the Roles page.",
    custom: true,
  }));
  const all = [
    ...BUILT_IN.map((role) => ({ ...role, custom: false })),
    ...custom,
  ];

  return (
    <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
      <legend className="text-ggc-body text-ggc-ink mb-1 p-0 font-semibold">
        Position
      </legend>
      {all.map((role, index) => {
        const allowed = canGivePosition(granterApiRole, role.id);
        const selected = role.id === value;
        const taken = !takenIds || takenIds.includes(role.id);
        const firstCustom = role.custom && index === BUILT_IN.length;
        return (
          <div key={role.id} className="flex flex-col gap-1.5">
            {firstCustom ? (
              <span className="text-ggc-caption text-ggc-ink-muted mt-1">
                Custom roles
              </span>
            ) : null}
            <label
              className={`rounded-ggc-md flex items-start gap-2.5 border px-3 py-2 ${selected ? "border-ggc-accent bg-ggc-accent-tint" : "border-ggc-line-strong"} ${allowed && taken && !readOnly ? "cursor-pointer" : "cursor-not-allowed"} ${allowed ? "" : "opacity-60"}`}
            >
              <input
                type="radio"
                name={name}
                value={role.id}
                checked={selected}
                disabled={readOnly || !allowed || !taken}
                onChange={() => onChange(role.id)}
                className="accent-ggc-accent mt-0.5 size-4 shrink-0"
              />
              <span className="flex flex-col">
                <span
                  className={`text-ggc-body text-ggc-ink font-semibold ${allowed ? "" : "line-through"}`}
                >
                  {role.label}
                </span>
                <span className="text-ggc-caption text-ggc-ink-muted">
                  {allowed ? role.desc : whyNot(role.label, role.custom)}
                </span>
              </span>
            </label>
          </div>
        );
      })}
      {hint ? (
        <span className="text-ggc-caption text-ggc-ink-muted">{hint}</span>
      ) : null}
    </fieldset>
  );
}
