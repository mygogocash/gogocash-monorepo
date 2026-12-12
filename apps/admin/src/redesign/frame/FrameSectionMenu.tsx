"use client";

import Link from "next/link";

import { isLoopoThemeOn } from "../loopoTheme";
import { FrameIcon } from "./frameIcons";
import type { FrameNavSection } from "./frameNav";

type Props = {
  section: FrameNavSection;
  /** Path of the menu item for the page that is open, if it is in this section. */
  currentPath: string | null;
};

/** The open page's item: the kit's soft green. */
const ITEM_ON = "bg-ggc-accent-soft text-ggc-accent-strong font-bold";
/**
 * The open page's item in the Loopo look (`loopo` piece): a white card with
 * the card shadow on the grey ground and an ink label, as Loopo's sidebar
 * draws it. The icon keeps GoGoCash green.
 */
const ITEM_ON_LOOPO =
  "bg-ggc-surface text-ggc-ink shadow-ggc-selected font-bold";
const ITEM_OFF = "text-ggc-ink hover:bg-ggc-line";

/** One section's grouped page list, beside the rail. */
export default function FrameSectionMenu({ section, currentPath }: Props) {
  const itemOn = isLoopoThemeOn() ? ITEM_ON_LOOPO : ITEM_ON;
  return (
    <nav
      aria-label={`${section.label} pages`}
      className="flex w-60 min-w-0 flex-auto flex-col gap-5 overflow-y-auto pt-5 pr-3 pb-6 pl-3.5"
    >
      <div className="text-ggc-card-title text-ggc-ink px-2 font-bold">
        {section.label}
      </div>
      {section.groups.map((group) => (
        <div key={group.title ?? ""} className="flex flex-col gap-0.5">
          {group.title ? (
            <div className="text-ggc-caption text-ggc-ink-muted px-2 pb-1.5">
              {group.title}
            </div>
          ) : null}
          {group.items.map((item) => {
            const current = item.path === currentPath;
            return (
              <Link
                key={item.path}
                href={item.path}
                aria-current={current ? "page" : undefined}
                className={`rounded-ggc-md text-ggc-body focus-visible:outline-ggc-accent flex items-center gap-2.5 px-2 py-[7px] focus-visible:outline-2 focus-visible:outline-offset-2 ${current ? itemOn : ITEM_OFF}`}
              >
                <FrameIcon
                  name={item.icon}
                  size={18}
                  className={`shrink-0 ${current ? "text-ggc-accent" : "text-ggc-ink-muted"}`}
                />
                <span className="min-w-0 truncate">{item.label}</span>
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
