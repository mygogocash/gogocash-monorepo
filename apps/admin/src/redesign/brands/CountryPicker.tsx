"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { FrameIcon } from "../frame/frameIcons";
import Tabs, { TAB_SLOT, tabLook } from "../ui/Tabs";
import { brandsCountryHref, type BrandsCountry } from "./brandsDisplay";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** What a count chip counts: "brand" and "brands", or "program" and "programs". */
type CountUnit = { readonly one: string; readonly many: string };

/**
 * The count after a country's name. Its unit is for screen readers only, so
 * the link reads "Thailand, 128 brands" rather than "Thailand128".
 */
function CountChip({ count, unit }: { count?: number; unit: CountUnit }) {
  if (count === undefined) return null;
  return (
    <span className="rounded-ggc-pill bg-ggc-subtle text-ggc-caption text-ggc-ink-muted ml-2 px-1.5 py-px font-medium tabular-nums">
      <span className="sr-only">, </span>
      {count.toLocaleString("en-US")}
      <span className="sr-only">{` ${count === 1 ? unit.one : unit.many}`}</span>
    </span>
  );
}

/**
 * The Brands list's country picker (B, approved 22 Oct 2026): the first six
 * countries as underlined tabs, the rest behind "More countries", a menu with
 * a search box. Each country is a link (`/brands?country=SG`), so the picked
 * country survives a reload and the back button.
 */
export default function CountryPicker({
  tabs,
  more,
  countUnit,
  current,
  hrefFor = brandsCountryHref,
}: {
  tabs: readonly BrandsCountry[];
  more: readonly BrandsCountry[];
  /** What each country's `count` counts, read out after the number. */
  countUnit: CountUnit;
  current: string;
  /** Where a country links to; the Brands list by default. */
  hrefFor?: (code: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pickedInMenu = more.find((c) => c.code === current) ?? null;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!boxRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The search box takes focus as the menu opens, and closing removes it,
      // so focus would fall to the page. Hand it back to the button that
      // opened the menu, unless the admin has moved it to another control.
      const active = document.activeElement;
      const heldHere =
        !active ||
        active === document.body ||
        (menuRef.current?.contains(active) ?? false);
      setOpen(false);
      if (heldHere) triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const shown = more.filter(
    (c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase() === q,
  );

  return (
    <Tabs
      label="Country"
      countUnit={countUnit}
      items={tabs.map((tab) => ({
        key: tab.code,
        label: tab.name,
        href: hrefFor(tab.code),
        scroll: false,
        current: tab.code === current,
        count: tab.count,
      }))}
      trailing={
        more.length > 0 ? (
          <div ref={boxRef} className={`relative ${TAB_SLOT}`}>
            <button
              ref={triggerRef}
              type="button"
              aria-expanded={open}
              aria-haspopup="true"
              onClick={() => {
                setOpen((was) => !was);
                setQuery("");
              }}
              className={`flex items-center gap-1 ${tabLook(pickedInMenu !== null)}`}
            >
              {pickedInMenu ? pickedInMenu.name : "More countries"}
              <FrameIcon
                name="chevronDown"
                size={16}
                strokeWidth={2}
                className={open ? "rotate-180" : undefined}
              />
            </button>
            {open ? (
              <div
                ref={menuRef}
                role="dialog"
                aria-label="Pick a country"
                className="rounded-ggc-xl border-ggc-line bg-ggc-surface shadow-ggc-dialog absolute top-full right-0 z-20 mt-2 flex w-80 flex-col gap-1 border p-2"
              >
                {/* control-ok: the guide's 40px field (`control-height`). */}
                <label className="rounded-ggc-md border-ggc-line bg-ggc-field focus-within:outline-ggc-focus flex h-10 items-center gap-2 border px-3 focus-within:outline-2 focus-within:outline-offset-2">
                  <FrameIcon
                    name="search"
                    size={16}
                    strokeWidth={2}
                    className="text-ggc-ink-faint shrink-0"
                  />
                  <input
                    type="search"
                    autoFocus
                    aria-label="Search countries"
                    placeholder="Search countries"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className="font-ggc text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint h-full min-w-0 flex-1 border-0 bg-transparent outline-none"
                  />
                </label>
                {shown.length === 0 ? (
                  <p className="text-ggc-body text-ggc-ink-muted m-0 px-2.5 py-2">
                    No country matches &quot;{query.trim()}&quot;
                  </p>
                ) : (
                  <ul className="m-0 flex max-h-72 list-none flex-col overflow-y-auto p-0">
                    {shown.map((c) => {
                      const isCurrent = c.code === current;
                      return (
                        <li key={c.code}>
                          <Link
                            href={hrefFor(c.code)}
                            scroll={false}
                            aria-current={isCurrent ? "page" : undefined}
                            onClick={() => {
                              setOpen(false);
                              triggerRef.current?.focus();
                            }}
                            className={`rounded-ggc-md text-ggc-body text-ggc-ink hover:bg-ggc-subtle block px-2.5 py-2 ${
                              isCurrent ? "bg-ggc-accent-tint font-bold" : ""
                            } ${FOCUS}`}
                          >
                            {c.name}
                            <CountChip count={c.count} unit={countUnit} />
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        ) : null
      }
    />
  );
}
