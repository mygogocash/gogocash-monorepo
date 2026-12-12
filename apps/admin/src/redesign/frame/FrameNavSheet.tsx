"use client";

import Link from "next/link";
import { useRef, type ReactNode } from "react";

import { isLoopoThemeOn } from "../loopoTheme";
import Dialog from "../ui/Dialog";
import { FrameIcon } from "./frameIcons";
import type { FrameNavSection } from "./frameNav";
import { isPlainClick } from "./plainClick";

/** A page link: a 44px touch target, the open page as the section menu marks it. */
const LINK =
  "rounded-ggc-md text-ggc-body focus-visible:outline-ggc-accent flex min-h-11 items-center gap-3 px-3 focus-visible:outline-2 focus-visible:outline-offset-2";
const LINK_ON = "bg-ggc-accent-soft text-ggc-accent-strong font-bold";
/**
 * The open page in the Loopo look (`loopo` piece): the sheet is white, so the
 * open page takes Loopo's grey selected fill instead of a white card.
 */
const LINK_ON_LOOPO = "bg-ggc-line text-ggc-ink font-bold";
const LINK_OFF = "text-ggc-ink hover:bg-ggc-line";

type Props = {
  /** The sheet's name: the section's, or "More". */
  title: string;
  /** One section, or under More every section the dock has no room for. */
  sections: readonly FrameNavSection[];
  /** Path of the menu item for the open page, if it is in these sections. */
  currentPath: string | null;
  onClose: () => void;
  /** The button that opened the sheet, for a tap that never focused it. */
  returnFocus: () => HTMLElement | null;
  /** The page, which takes focus when a link here is followed. */
  pageFocus: () => HTMLElement | null;
  /**
   * Above the page links, outside the nav: the More sheet's day and night
   * switch, so it needs no scroll. It never takes the opening focus.
   */
  top?: ReactNode;
};

/**
 * The pages behind a dock or tablet-rail pick (#5707), in the kit Dialog's
 * sheet: a bottom sheet on a phone, a side sheet from 768px. Under More each
 * section has its own heading. Focus moves to the first page, also under More,
 * where the day and night switch sits above the pages: Enter straight after
 * opening follows a link and never flips the theme (#5705 S5b review M1). Tab
 * stays in the sheet, and Escape, Close or a press beside it put it away with
 * focus back on the button that opened it. Following a link puts it away too,
 * with focus on the page the link opens, not on the button (review L2). A link
 * opened in a new tab or window (Cmd, Ctrl, Shift, Alt or the middle button)
 * leaves it open, since this tab does not move (review round 2 L2).
 */
export default function FrameNavSheet({
  title,
  sections,
  currentPath,
  onClose,
  returnFocus,
  pageFocus,
  top,
}: Props) {
  const headed = sections.length > 1;
  // Set by a link as it is followed; the Dialog reads it as it closes.
  const followed = useRef(false);
  const pages = useRef<HTMLElement>(null);
  const linkOn = isLoopoThemeOn() ? LINK_ON_LOOPO : LINK_ON;
  return (
    <Dialog
      title={title}
      placement="sheet"
      closeLabel="Close"
      onClose={onClose}
      returnFocus={returnFocus}
      closeFocus={() => (followed.current ? pageFocus() : null)}
      initialFocus={() =>
        pages.current?.querySelector<HTMLElement>("a[href]") ?? null
      }
    >
      {top ? (
        <div className="border-ggc-line mb-4 border-b pb-3">{top}</div>
      ) : null}
      <nav
        ref={pages}
        aria-label={`${title} pages`}
        className="flex flex-col gap-5"
      >
        {sections.map((section) => (
          <div key={section.key} className="flex flex-col gap-3">
            {headed ? (
              <h3 className="text-ggc-card-title text-ggc-ink m-0 font-bold">
                {section.label}
              </h3>
            ) : null}
            {section.groups.map((group) => (
              <div key={group.title ?? ""} className="flex flex-col gap-0.5">
                {group.title ? (
                  <div className="text-ggc-caption text-ggc-ink-muted px-3 pb-1">
                    {group.title}
                  </div>
                ) : null}
                {group.items.map((item) => {
                  const current = item.path === currentPath;
                  return (
                    <Link
                      key={item.path}
                      href={item.path}
                      onClick={(event) => {
                        // A new tab or window leaves this page as it is.
                        if (!isPlainClick(event)) return;
                        followed.current = true;
                        onClose();
                      }}
                      aria-current={current ? "page" : undefined}
                      className={`${LINK} ${current ? linkOn : LINK_OFF}`}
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
          </div>
        ))}
      </nav>
    </Dialog>
  );
}
