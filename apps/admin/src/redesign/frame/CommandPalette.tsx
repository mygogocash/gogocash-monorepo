"use client";

import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { opsSearchHref, opsSearchIdHref } from "@/lib/globalDashboardSearch";
import { isExactRecordId } from "@/lib/linkedSearchHandoff";

import Dialog from "../ui/Dialog";
import ErrorLine from "../ui/ErrorLine";
import RefusalLine from "../ui/RefusalLine";
import StateBlock from "../ui/StateBlock";
import { isRefusal } from "../ui/refusal";
import { matchPalettePages, palettePages } from "./commandPaletteModel";
import { FrameIcon, type FrameIconName } from "./frameIcons";
import type { FrameNavSection } from "./frameNav";
import {
  lookupRows,
  lookupSummary,
  mayLookUp,
  type DescriptionPart,
} from "./paletteLookupModel";
import {
  forgetRecentRecord,
  isMissingRecord,
  missingRecordWords,
  probeRecentRecord,
  readRecentRecords,
  rememberRecentRecord,
} from "./recentPaletteRecords";
import { usePaletteLookup } from "./usePaletteLookup";

/**
 * The error kit calls `onRetry` for a Try again press and again when a 429
 * countdown ends. Focus belongs in the combobox only for that press (focus is
 * on the line), or when focus has already fallen to the body. A control the
 * admin moved to, such as Close, keeps it (#6140).
 *
 * A palette that is parked (closed or hidden, but still mounted) and a
 * disabled combobox cannot take that focus. `focus()` on either throws or
 * pulls the caret into a palette the admin has already left.
 */
function lookupRetryShouldFocusInput(
  active: Element | null,
  line: Element | null,
  input: HTMLInputElement | null,
): boolean {
  if (typeof document === "undefined") return false;
  if (input == null || !input.isConnected || input.disabled) return false;
  // A leaving dialog stays mounted. The kit marks it inert and hidden.
  if (input.closest("[inert], [hidden], [aria-hidden='true']") !== null) {
    return false;
  }
  if (active == null || active === document.body) return true;
  return line != null && line.contains(active);
}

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
  /** The label is a name or an order number: "Copy for AI" removes it from a report. */
  labelPersonal?: boolean;
  /**
   * Its place in the menu, what the record search matches, or a result's kind
   * and the masked details the server sent (parts, so each personal one is
   * marked).
   */
  description: string | readonly DescriptionPart[];
  /**
   * Where it goes, worked out only as it is opened: the record search parks
   * what was typed in memory then (#5796 L4), never once per keystroke.
   */
  href: () => string;
  icon: FrameIconName;
  /** Set on a Recent row: opening it checks the record still opens. */
  recentId?: string;
  /** Set on a result row: the id this browser may remember once it opens. */
  rememberId?: string;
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

/**
 * What the polite live region says. With text typed it says how many pages
 * match, then how many members and records the lookup found (once it has
 * answered; a failure is the error kit's own line), then where Find linked
 * records is.
 */
function statusLine(
  pageCount: number,
  typed: boolean,
  canSearch: boolean,
  recentCount: number,
  lookupWords: string | null,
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
  const found = lookupWords === null ? "" : ` ${lookupWords}`;
  if (canSearch) return `${pages}.${found} Find linked records is last.`;
  return lookupWords === null ? pages : `${pages}.${found}`;
}

/** A caption line: the Recent heading, and under the list the empty line and the notes. */
const NOTE = "text-ggc-caption text-ggc-ink-muted m-0";

/**
 * The option Enter opens when the admin has not moved. An exact ID keeps
 * Find linked records, so a result landing above it does not steal Enter.
 * Anything else starts at the first option.
 */
function defaultActiveIndex(
  options: readonly { key: string }[],
  trimmed: string,
): number {
  if (isExactRecordId(trimmed)) {
    const find = options.findIndex(
      (option) => option.key === "find-linked-records",
    );
    if (find !== -1) return find;
  }
  return 0;
}

/**
 * The command palette (#5796), in the kit Dialog's palette placement: a
 * centred box from 640px, the whole window below. It lists the pages the menu
 * offers this admin and narrows them as they type. The combobox keeps focus
 * and names the active option with `aria-activedescendant`: the arrows move it
 * and wrap, Home and End go to the first and last, and Enter opens it. The
 * option the admin moved to is tracked by identity, so results landing above
 * it never change what Enter opens.
 *
 * From three characters, for a menu that holds every screen a result opens,
 * it also lists the members and records the server finds (slice 2b, `POST
 * /admin/lookup`), after the pages and before Find linked records, with the
 * server's masked fields and nothing else; a member opens at the hub and a
 * record on its own screen, by ids alone. Typed text still offers Find linked
 * records last. When nothing has been moved, an exact ID keeps that option
 * active after results land, so Enter still opens it (#4354). A name's first
 * result stays the default. Nothing typed and nothing a result shows is kept:
 * the text and the
 * answer live in this component and go when it closes; only an opened row's
 * id may go to Recent. Escape, Close or a press beside it put it away with
 * focus back on the opener; opening a page puts it away with focus on the
 * page, since the page changes under it.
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
  // The option the admin moved to, by identity: results landing above it
  // must not change which option Enter opens. Null is the default: the first
  // option, or Find linked records when the text is an exact ID.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // An input method's uncommitted word. The lookup is asked only for the
  // text that was already committed.
  const [composing, setComposing] = useState(false);
  const [committed, setCommitted] = useState(initialQuery);
  const [openError, setOpenError] = useState<unknown>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lookupErrorRef = useRef<HTMLDivElement>(null);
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
  // The member and record lookup runs only for a menu that holds every screen
  // a result opens (the same sections the menu draws), never for another role.
  const lookupAllowed = useMemo(() => mayLookUp(sections), [sections]);
  const lookupTyped = composing ? committed : query;
  const { lookup, retry } = usePaletteLookup(lookupTyped, lookupAllowed);
  const rows = useMemo(
    () => (lookup.status === "ready" ? lookupRows(lookup.answer) : []),
    [lookup],
  );
  const summary = useMemo(
    () =>
      lookup.status === "ready" ? lookupSummary(rows, lookup.answer) : null,
    [lookup, rows],
  );
  // Recent is this browser's ids for this admin, and only while the box is empty.
  const recentIds = adminId && trimmed === "" ? readRecentRecords(adminId) : [];
  // Pages first, then the lookup's results, then Find linked records last.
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
    ...rows.map((row) => ({
      key: row.key,
      label: row.label,
      labelPersonal: row.labelPersonal,
      description: row.description,
      href: () => row.href,
      icon: row.icon,
      rememberId: row.rememberId,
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
  const moved =
    activeKey === null
      ? -1
      : options.findIndex((option) => option.key === activeKey);
  const fallback = defaultActiveIndex(options, trimmed);
  const active = options.length === 0 ? -1 : moved === -1 ? fallback : moved;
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
      if (isRefusal(error) || isMissingRecord(error)) {
        forgetRecentRecord(adminId, id);
      }
      if (!mounted.current) return;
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
    // Only the id of an opened result: the store keeps 24-hex ids and drops
    // anything else, so a digit-only record id or a name is never written.
    if (option.rememberId && adminId) {
      rememberRecentRecord(adminId, option.rememberId);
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
      setActiveKey(options[move].key);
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
          // What is typed may be a name, an email or a phone number: "Copy
          // for AI" removes it from a report.
          data-personal=""
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            setQuery(value);
            setActiveKey(null);
            // compositionstart has already marked the word uncommitted, so
            // this change is not asked of the lookup.
            if (!composing) setCommitted(value);
          }}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(event) => {
            setComposing(false);
            setCommitted(event.currentTarget.value);
          }}
          onKeyDown={onKeyDown}
          className={BOX}
        />
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-part="status"
        className="sr-only"
      >
        {statusLine(
          pageCount,
          trimmed !== "",
          canFindRecords && trimmed !== "",
          recentIds.length,
          summary ? [summary.words, ...summary.notes].join(" ") : null,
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
      {recentIds.length > 0 ? <p className={NOTE}>Recent</p> : null}
      {options.length > 0 ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={
            rows.length > 0
              ? "Pages, members and records"
              : recentIds.length > 0
                ? "Recent records and pages"
                : "Pages"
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
                  <span
                    data-part="label"
                    data-personal={option.labelPersonal ? "" : undefined}
                    className="truncate font-medium"
                  >
                    {option.label}
                  </span>
                  {/* The option's description, read once through
                      aria-describedby, not again as part of its name. */}
                  <span
                    id={descriptionId}
                    aria-hidden="true"
                    className="text-ggc-caption text-ggc-ink-muted truncate"
                  >
                    {typeof option.description === "string"
                      ? option.description
                      : option.description.map((part, position) => (
                          <Fragment key={position}>
                            {position > 0 ? " · " : null}
                            {part.personal ? (
                              <span data-personal="">{part.text}</span>
                            ) : (
                              part.text
                            )}
                          </Fragment>
                        ))}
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
      {/* The lookup's own part, under the list so it stays in view while the
          list scrolls. The pages stay usable in every state of it. */}
      {lookup.status === "loading" ? (
        <StateBlock
          variant="loading"
          shape="lines"
          count={2}
          label="Searching members and records"
        />
      ) : null}
      {summary && rows.length === 0 && options.length > 0 ? (
        <p className={NOTE}>No member or record matches.</p>
      ) : null}
      {summary?.notes.map((note) => (
        <p key={note} className={NOTE}>
          {note}
        </p>
      ))}
      {/* Kept on the page with `error={null}`, so its status region is there
          before a wait arrives. It gets the caught error as it came: a new
          object is a new line, and a copy would lose the server's words. A
          403 reads as a refusal with no Try again, a 429 counts down and asks
          again on its own, a 5xx offers Try again. */}
      <div ref={lookupErrorRef} className="contents">
        <ErrorLine
          error={lookup.status === "error" ? lookup.error : null}
          op="read"
          about="Could not search members and records."
          onRetry={() => {
            // The Try again button is about to go. Focus the combobox first,
            // or KeepFocus parks on the dialog. A countdown calls this same
            // handler, and must not pull focus off Close, into a parked
            // palette, or onto a disabled field.
            const input = inputRef.current;
            if (
              lookupRetryShouldFocusInput(
                document.activeElement,
                lookupErrorRef.current,
                input,
              )
            ) {
              try {
                input?.focus();
              } catch {
                // A field that cannot take focus must not stop the retry.
              }
            }
            retry();
          }}
        />
      </div>
    </Dialog>
  );
}
