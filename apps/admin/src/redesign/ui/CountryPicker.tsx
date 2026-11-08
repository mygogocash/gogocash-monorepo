"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { FrameIcon } from "../frame/frameIcons";

/** One country in the menu: its ISO-2 code and its name. "" means all of them. */
export type CountryOption = { code: string; name: string };

type Props = {
  countries: readonly CountryOption[];
  /** "" for all of the admin's countries. */
  value: string;
  onChange: (code: string) => void;
  /** "All countries" for an admin who sees every market, else "All your countries". */
  allLabel: string;
};

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

// control-ok: the board's 32px menu row (Dashboard.dc.html, country menu).
const OPTION_ROW =
  "rounded-ggc-sm font-ggc text-ggc-body text-ggc-ink flex h-8 w-full items-center gap-2 px-2 text-left";

/**
 * The CountryPicker card: a 36px button that opens a listbox of the
 * admin's countries, all of them first. It narrows the section or page it
 * sits on. Escape closes it and focus returns to the button; Tab closes it
 * and moves on; a click outside closes it. The arrow keys, Home and End move
 * between the options. Moved from the dashboard ("How the platform did",
 * board 1C) by #4352.
 */
export default function CountryPicker({
  countries,
  value,
  onChange,
  allLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const options: CountryOption[] = [{ code: "", name: allLabel }, ...countries];
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.code === value),
  );
  const selected = options[selectedIndex];

  useEffect(() => {
    if (!open) return;
    optionRefs.current[selectedIndex]?.focus();
    function onPointerDown(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, selectedIndex]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function pick(code: string) {
    close();
    if (code !== value) onChange(code);
  }

  function onListKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = optionRefs.current.findIndex(
      (node) => node === document.activeElement,
    );
    const last = options.length - 1;
    let next: number | null = null;
    if (event.key === "ArrowDown") next = current >= last ? 0 : current + 1;
    else if (event.key === "ArrowUp") next = current <= 0 ? last : current - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") event.preventDefault();
      close();
      return;
    }
    if (next === null) return;
    event.preventDefault();
    optionRefs.current[next]?.focus();
  }

  return (
    <div ref={rootRef} className="relative">
      {/* control-ok: the board's 36px header control (guide, 22 Oct 2026). */}
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" && !open) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`rounded-ggc-md bg-ggc-surface-raised font-ggc text-ggc-body text-ggc-ink inline-flex h-9 items-center gap-1.5 border pr-2.5 pl-3 ${
          open
            ? "border-ggc-accent ring-ggc-accent ring-1"
            : value
              ? "border-ggc-accent"
              : "border-ggc-line"
        } ${FOCUS}`}
      >
        <span className="text-ggc-ink-muted flex">
          <FrameIcon name="globe" size={16} />
        </span>
        <span className="text-ggc-ink-muted">Country</span>
        <span className="font-medium">{selected.name}</span>
        <span className={`text-ggc-ink-muted flex ${open ? "rotate-180" : ""}`}>
          <FrameIcon name="chevronDown" size={16} strokeWidth={2} />
        </span>
      </button>
      {open ? (
        <div
          role="listbox"
          aria-label="Country"
          // Escape in the list closes the list, inside a Dialog too (`ownsEscape.ts`).
          data-owns-escape=""
          onKeyDown={onListKeyDown}
          className="rounded-ggc-lg border-ggc-line bg-ggc-surface shadow-ggc-dialog absolute top-10 right-0 z-10 flex w-58 flex-col gap-0.5 border p-1"
        >
          {options.map((option, index) => {
            const on = index === selectedIndex;
            return (
              <button
                key={option.code || "all"}
                ref={(node) => {
                  optionRefs.current[index] = node;
                }}
                type="button"
                role="option"
                aria-selected={on}
                tabIndex={-1}
                onClick={() => pick(option.code)}
                className={`${OPTION_ROW} ${
                  index === 1
                    ? "border-ggc-line border-x-0 border-t border-b-0"
                    : "border-0"
                } ${on ? "bg-ggc-accent-tint font-bold" : "bg-transparent"} ${FOCUS}`}
              >
                <span className="flex-auto">{option.name}</span>
                <span className="text-ggc-caption text-ggc-ink-faint">
                  {option.code}
                </span>
                <span
                  className={`flex ${on ? "text-ggc-accent" : "text-transparent"}`}
                >
                  <FrameIcon name="check" size={16} strokeWidth={2.25} />
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
