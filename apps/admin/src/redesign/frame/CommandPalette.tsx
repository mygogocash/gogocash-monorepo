"use client";

import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { opsSearchHref, opsSearchIdHref } from "@/lib/globalDashboardSearch";

import Dialog from "../ui/Dialog";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import { isRefusal } from "../ui/refusal";
import { matchPalettePages, palettePages } from "./commandPaletteModel";
import { FrameIcon, type FrameIconName } from "./frameIcons";
import type { FrameNavSection } from "./frameNav";
import {
  forgetRecentRecord,
  isMissingRecord,
  missingRecordWords,
  probeRecentRecord,
  readRecentRecords,
  rememberRecentRecord,
} from "./recentPaletteRecords";

/**
 * The combobox: 36px, the top search's hairline box and `field` fill, its
 * search icon 12px inside the border (FrameTopBar's look).
 */
const BOX =
  // design-ok: pl-[38px] is the top search's text start, past the 16px icon at 13px and its gap.
  "h-9 w-full min-w-0 rounded-ggc-md border border-ggc-line bg-ggc-field pr-3 pl-[38px] text-ggc-body text-ggc-ink placeholder:text-ggc-ink-faint focus:border-ggc-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-accent";
const BOX_ICON =
  "pointer-events-none absolute top-1/2 left-[13px] flex -translate-y-1/2 text-ggc-ink-faint";

/** An option: a 44px touch target; the active one as the menu marks the open page. */
const OPTION =
  "rounded-ggc-md text-ggc-body flex min-h-11 cursor-pointer items-center gap-3 px-3 py-1.5";
const OPTION_ON = "bg-ggc-accent-soft text-ggc-accent-strong";
const OPTION_OFF = "text-ggc-ink hover:bg-ggc-line";

/** What the record option says Find linked records matches (P1-4, #5707). */
const RECORD_RULE = "A whole ID, email, phone number or order number";

type Option = {
  key: string;
  label: string;
  /** Its place in the menu, or what the record search matches. */
  description: string;
  /**
   * Where it goes, worked out only as it is opened: the record search parks
   * what was typed in memory then (#5796 L4), never once per keystroke.
   */
  href: () => string;
  icon: FrameIconName;
  /** Set on a Recent row: opening it checks the record still opens. */
  recentId?: string;
};

type Props = {
  /** The menu's sections for this admin (`visibleFrameSections`): the pages it lists. */
  sections: readonly FrameNavSection[];
  /** The menu offers this admin Find linked records, so typed text can search it. */
  canFindRecords: boolean;
  /** What was typed in the top search box as it opened the palette. */
  initialQuery?: string;
  onClose: () => void;
  /** Where focus goes on close when nothing had focus as it opened. */
  returnFocus?: () => HTMLElement | null;
  /** The page, which takes focus when a page or a search is opened from here. */
  pageFocus?: () => HTMLElement | null;
};

function statusLine(
  pageCount: number,
  typed: boolean,
  canSearch: boolean,
  recentCount: number,
): string {
  if (!typed) {
    const pages = `${pageCount} ${pageCount === 1 ? "page" : "pages"}`;
    if (recentCount === 0) return pages;
    const recent = `${recentCount} recent ${recentCount === 1 ? "record" : "records"}`;
    return `${recent}, ${pages}`;
  }
  const pages =
    pageCount === 0
      ? "No page matches"
      : `${pageCount} ${pageCount === 1 ? "page matches" : "pages match"}`;
  return canSearch ? `${pages}. Find linked records is last.` : pages;
}

/**
 * The command palette (#5796, slice 1), in the kit Dialog's palette placement:
 * a centred box from 640px, the whole window below. It lists the pages the
 * menu offers this admin and narrows them as they type. The combobox keeps
 * focus and names the active option with `aria-activedescendant`: the arrows
 * move it and wrap, Home and End go to the first and last, and Enter opens it.
 * Typed text also offers Find linked records last, below the pages, so an ID
 * (which no page name matches) still opens Find linked records on Enter, as
 * the top search did (#4354). Escape, Close or a press beside it put it away
 * with focus back on the opener; opening a page puts it away with focus on
 * the page, since the page changes under it.
 */
export default function CommandPalette({
  sections,
  canFindRecords,
  initialQuery = "",
  onClose,
  returnFocus,
  pageFocus,
}: Props) {
  const router = useRouter();
  const { data: session } = useSession();
  const adminId = session?.user?.id;
  const [query, setQuery] = useState(initialQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [openError, setOpenError] = useState<unknown>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const alertRef = useRef<HTMLParagraphElement>(null);
  // Set as an option is opened; the Dialog reads it as it closes.
  const followed = useRef(false);
  const opening = useRef(false);
  const mounted = useRef(true);
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-option-${index}`;

  const pages = useMemo(() => palettePages(sections), [sections]);
  const trimmed = query.trim();
  const matched = useMemo(
    () => matchPalettePages(pages, query),
    [pages, query],
  );
  // Recent is this browser's ids for this admin, and only while the box is empty.
  const recentIds = adminId && trimmed === "" ? readRecentRecords(adminId) : [];
  const options: Option[] = [
    ...recentIds.map((id) => ({
      key: `recent:${id}`,
      label: id,
      description: "Opened in this browser",
      href: () => opsSearchIdHref(id),
      icon: "clock" as const,
      recentId: id,
    })),
    ...matched.map((page) => ({
      key: page.path,
      label: page.label,
      description: page.place.join(" › "),
      href: () => page.path,
      icon: page.icon,
    })),
    ...(canFindRecords && trimmed
      ? [
          {
            key: "find-linked-records",
            label: `Find linked records for “${trimmed}”`,
            description: RECORD_RULE,
            href: () => opsSearchHref(trimmed),
            icon: "search" as const,
          },
        ]
      : []),
  ];
  const active =
    options.length === 0 ? -1 : Math.min(activeIndex, options.length - 1);
  const activeId = active === -1 ? undefined : optionId(active);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The active option stays in view as the arrows move it.
  useEffect(() => {
    if (!activeId) return;
    document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  // A record that no longer opens takes focus onto its alert.
  useEffect(() => {
    if (!openError) return;
    alertRef.current?.focus();
  }, [openError]);

  const openRecent = async (id: string, href: () => string) => {
    if (!adminId || opening.current) return;
    opening.current = true;
    setOpenError(null);
    try {
      await probeRecentRecord(id);
      if (!mounted.current) return;
      rememberRecentRecord(adminId, id);
      followed.current = true;
      router.push(href());
      onClose();
    } catch (error) {
      if (!mounted.current) return;
      if (isRefusal(error) || isMissingRecord(error)) {
        forgetRecentRecord(adminId, id);
      }
      setOpenError(error);
    } finally {
      opening.current = false;
    }
  };

  const open = (option: Option) => {
    if (option.recentId) {
      void openRecent(option.recentId, option.href);
      return;
    }
    if (option.key === "find-linked-records" && adminId) {
      rememberRecentRecord(adminId, trimmed);
    }
    followed.current = true;
    router.push(option.href());
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Enter that confirms a word being composed (Vietnamese, Japanese) is not
    // a pick.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (options.length === 0) return;
    const last = options.length - 1;
    const move = new Map<string, number>([
      ["ArrowDown", active === last ? 0 : active + 1],
      ["ArrowUp", active <= 0 ? last : active - 1],
      ["Home", 0],
      ["End", last],
    ]).get(event.key);
    if (move !== undefined) {
      event.preventDefault();
      setActiveIndex(move);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      open(options[active]);
    }
  };

  const pageCount = matched.length;

  return (
    <Dialog
      title={canFindRecords ? "Find a page or record" : "Find a page"}
      placement="palette"
      width={640}
      closeLabel="Close"
      onClose={onClose}
      returnFocus={returnFocus}
      closeFocus={() => (followed.current ? (pageFocus?.() ?? null) : null)}
      initialFocus={() => {
        // The caret after what was typed in the top search.
        const input = inputRef.current;
        input?.setSelectionRange(input.value.length, input.value.length);
        return input;
      }}
    >
      <div className="relative shrink-0">
        <span className={BOX_ICON}>
          <FrameIcon name="search" size={16} strokeWidth={2} />
        </span>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label={
            canFindRecords ? "Page name, or an ID to find records" : "Page name"
          }
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          placeholder={
            canFindRecords ? "Type a page name or an ID" : "Type a page name"
          }
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={onKeyDown}
          className={BOX}
        />
      </div>
      <p role="status" className="sr-only">
        {statusLine(
          pageCount,
          trimmed !== "",
          canFindRecords && trimmed !== "",
          recentIds.length,
        )}
      </p>
      {openError ? (
        isRefusal(openError) ? (
          <RefusalLine
            ref={alertRef}
            error={openError}
            about="Could not open this record."
          />
        ) : (
          <p
            ref={alertRef}
            role="alert"
            tabIndex={-1}
            className="text-ggc-body text-ggc-ink-muted m-0"
          >
            {isMissingRecord(openError)
              ? missingRecordWords(openError)
              : "This record could not be opened."}
          </p>
        )
      ) : null}
      {recentIds.length > 0 ? (
        <p className="text-ggc-caption text-ggc-ink-muted m-0">Recent</p>
      ) : null}
      {options.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={
            recentIds.length > 0 ? "Recent records and pages" : "Pages"
          }
          className="m-0 flex min-h-0 flex-1 list-none flex-col gap-0.5 overflow-y-auto p-0"
        >
          {options.map((option, index) => {
            const on = index === active;
            const descriptionId = `${optionId(index)}-place`;
            return (
              <li
                key={option.key}
                id={optionId(index)}
                role="option"
                aria-selected={on}
                aria-describedby={descriptionId}
                // A press keeps focus in the combobox, where typing goes on.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => open(option)}
                className={`${OPTION} ${on ? OPTION_ON : OPTION_OFF}`}
              >
                <FrameIcon
                  name={option.icon}
                  size={18}
                  className={`shrink-0 ${on ? "text-ggc-accent" : "text-ggc-ink-muted"}`}
                />
                <span className="flex min-w-0 flex-col">
                  <span data-part="label" className="truncate font-medium">
                    {option.label}
                  </span>
                  {/* The option's description, read once through
                      aria-describedby, not again as part of its name. */}
                  <span
                    id={descriptionId}
                    aria-hidden="true"
                    className="text-ggc-caption text-ggc-ink-muted truncate"
                  >
                    {option.description}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <StateBlock
          variant="empty"
          title={
            trimmed ? `No page matches “${trimmed}”` : "No page to open here"
          }
          text={
            trimmed
              ? "Check the spelling, or find the page in the menu."
              : "Your role opens no page in this menu."
          }
        />
      )}
    </Dialog>
  );
}
