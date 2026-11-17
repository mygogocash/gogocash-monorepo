"use client";

import { useId, useState } from "react";

import Notice from "../ui/Notice";
import {
  ACCESS_ACTIONS,
  ACCESS_SECTIONS,
  POSITION_LABELS,
  canGiveAction,
  positionStarts,
} from "./accessCatalog";

type Props = {
  /** The role id whose ticks are shown: built-in or custom. */
  position: string;
  /** The signed-in admin's API role: decides what they could give. */
  granterApiRole: unknown;
  /** Sections open at first. */
  initiallyOpen?: readonly string[];
};

/**
 * "What they can do" (Admin Access Setup board, approved 16 Nov 2026): every
 * admin action grouped by menu section, with a count per section, ticked as
 * the position starts. Each person's own ticks need the server to store and
 * check them, which it does not yet, so every box is shown read only, as
 * drawn; Reset to defaults is drawn but has nothing to undo.
 */
export default function AccessList({
  position,
  granterApiRole,
  initiallyOpen = [],
}: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(
    () => new Set(initiallyOpen),
  );
  const baseId = useId();
  const isSuper = position === "super_admin";
  const builtIn = isSuper ? undefined : POSITION_LABELS[position];
  const isCustom = !isSuper && !builtIn;
  const ticked = ACCESS_ACTIONS.filter((a) =>
    positionStarts(position, a.id),
  ).length;

  function toggle(section: string) {
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      return next;
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-ggc-body text-ggc-ink m-0 font-semibold">
          What they can do
        </h3>
        <div className="text-ggc-caption text-ggc-ink-muted flex items-center justify-between gap-2">
          <span>{`${ticked} of ${ACCESS_ACTIONS.length} actions`}</span>
          {builtIn ? (
            <button
              type="button"
              disabled
              className="text-ggc-accent font-semibold underline disabled:cursor-not-allowed disabled:opacity-60"
            >
              {`Reset to ${builtIn} defaults`}
            </button>
          ) : null}
        </div>
      </div>
      {isSuper ? (
        <Notice tone="rule">
          A Super Admin can do everything. Nothing here can be unticked.
        </Notice>
      ) : null}
      {isCustom ? (
        <Notice tone="rule">
          A custom role&apos;s ticks are set on the Roles page.
        </Notice>
      ) : null}
      <div className="flex flex-col gap-2">
        {ACCESS_SECTIONS.map((section) => {
          const items = ACCESS_ACTIONS.filter((a) => a.section === section);
          const count = items.filter((a) =>
            positionStarts(position, a.id),
          ).length;
          const isOpen = open.has(section);
          const listId = `${baseId}-${section}`;
          return (
            <div
              key={section}
              className="border-ggc-line rounded-ggc-lg border"
            >
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={listId}
                onClick={() => toggle(section)}
                className="text-ggc-body text-ggc-ink focus-visible:outline-ggc-focus flex min-h-9 w-full items-center justify-between gap-2 px-3 py-2 text-left font-semibold"
              >
                <span>{section}</span>
                <span className="text-ggc-caption text-ggc-ink-muted font-normal">
                  {`${count} of ${items.length}`}
                </span>
              </button>
              {isOpen ? (
                <ul
                  id={listId}
                  className="border-ggc-line m-0 flex list-none flex-col gap-1 border-t px-3 py-2"
                >
                  {items.map((action) => {
                    const on = positionStarts(position, action.id);
                    const canGive =
                      !isSuper && canGiveAction(granterApiRole, action.id);
                    return (
                      <li key={action.id}>
                        <label
                          className={`text-ggc-caption flex items-start gap-2 py-1 ${canGive || isSuper ? "text-ggc-ink" : "text-ggc-ink-muted"}`}
                        >
                          <input
                            type="checkbox"
                            checked={on}
                            disabled
                            readOnly
                            className="accent-ggc-accent mt-px size-4 shrink-0 disabled:cursor-not-allowed"
                          />
                          <span>
                            {action.text}
                            {action.money ? (
                              <span className="bg-ggc-violet-soft text-ggc-violet rounded-ggc-sm ml-1.5 px-1 font-semibold">
                                Money
                              </span>
                            ) : null}
                            {!isSuper && !canGive ? (
                              <span className="text-ggc-ink-muted block">
                                You cannot do this yourself, so you cannot give
                                it
                              </span>
                            ) : null}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
