/**
 * Class sets that dress a classic admin control in the redesign's tokens
 * while the frame is on (#5707 stopgap, ux-audit item 14). The classic
 * Users list keeps its own markup; only these classes change. The full
 * redesigned list is a later slice and deletes this file.
 */

export type UsersListClasses = Record<
  | "actionButton"
  | "card"
  | "title"
  | "sub"
  | "label"
  | "content"
  | "table"
  | "thead"
  | "th"
  | "tbody"
  | "row"
  | "td"
  | "tdEmail"
  | "tdText"
  | "tdAction"
  | "text"
  | "name"
  | "meta"
  | "metaValue"
  | "avatar"
  | "avatarText"
  | "rolePill"
  | "plainPill"
  | "scroll",
  string
>;

/**
 * The same page inside the redesigned frame (#5707 stopgap): ggc tokens in
 * both themes in place of the navy and indigo classes, 12px cell padding so
 * the eight columns fit at 1280. The full redesigned list is a later slice.
 */
export const FRAMED_USERS_LIST: UsersListClasses = {
  actionButton:
    "rounded-ggc-md border-ggc-line-strong bg-ggc-surface text-ggc-ink text-ggc-control-sm hover:bg-ggc-subtle inline-flex h-9 items-center justify-center border px-3",
  card: "rounded-ggc-xl border border-ggc-line bg-ggc-surface font-ggc",
  title: "text-ggc-section-title text-ggc-ink m-0 font-semibold",
  sub: "text-ggc-body text-ggc-ink-muted mt-1",
  label: "text-ggc-caption text-ggc-ink-muted flex items-center gap-1.5",
  content: "border-ggc-line border-t p-4",
  table: "min-w-full divide-y divide-ggc-line",
  thead: "bg-ggc-subtle",
  /** Sentence case, as the kit DataTable heads its columns. */
  th: "text-ggc-caption text-ggc-ink-muted px-3 py-3 text-left font-medium",
  tbody: "divide-ggc-line bg-ggc-surface divide-y",
  row: "hover:bg-ggc-subtle cursor-pointer",
  td: "px-3 py-3 whitespace-nowrap",
  /**
   * The address stays whole, or breaks once in front of its "@" (the row
   * draws a <wbr> there). Never break-all: that let the column shrink to the
   * width of its header and broke each address over 7 lines (#5809 r1 M1).
   */
  tdEmail: "px-3 py-3",
  tdText: "text-ggc-body text-ggc-ink px-3 py-3 whitespace-nowrap",
  tdAction: "relative px-3 py-3 whitespace-nowrap",
  /**
   * The email: at most 14rem wide, so a very long address wraps (a part
   * longer than that breaks inside it) instead of widening its column
   * without end.
   */
  text: "text-ggc-body text-ggc-ink max-w-[14rem] break-words",
  /** A long name is cut like the ID; its title holds the whole name. */
  name: "text-ggc-body text-ggc-ink max-w-[10rem] truncate font-medium",
  meta: "text-ggc-caption text-ggc-ink-muted flex items-center",
  /**
   * The ID and Wallet values: a real 24-hex id and a 42-character wallet are
   * cut with an ellipsis so the eight columns fit at 1280. The full value is
   * the span's title, its text for a screen reader, and what Copy copies.
   */
  metaValue: "min-w-0 max-w-[6.5rem] truncate",
  avatar:
    "bg-ggc-accent-soft flex h-10 w-10 items-center justify-center rounded-full",
  avatarText: "text-ggc-body text-ggc-accent-strong font-medium",
  rolePill:
    "rounded-ggc-pill bg-ggc-accent-soft text-ggc-accent-strong text-ggc-caption inline-flex px-2 py-1 font-medium",
  plainPill: "bg-ggc-subtle text-ggc-ink-muted",
  scroll: "min-w-0 max-w-full overflow-x-auto overscroll-x-contain",
};

/** SortByDropdown with the frame on. */
export const FRAMED_SELECT =
  "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink-muted text-ggc-caption h-9 w-full max-w-full min-w-0 border px-2 sm:w-auto";

/** SearchBar with the frame on. */
export const FRAMED_SEARCH =
  "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink placeholder:text-ggc-ink-faint text-ggc-caption focus-visible:outline-ggc-focus h-9 w-full max-w-full min-w-0 border px-2 focus-visible:outline-2 sm:w-auto";

/**
 * AdminPaginationBar with the frame on (#5809 r1 L1): ggc tokens in both
 * themes in place of the navy `dark:bg-gray-900` steps, and 36px steps and
 * page box at every width (D1), not 28px from lg up.
 */
export const FRAMED_PAGER = {
  summary: "text-ggc-body text-ggc-ink-muted",
  pageSize:
    "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink text-ggc-body h-9 border px-1.5",
  page: "text-ggc-body text-ggc-ink-muted flex items-center gap-1.5 px-1",
  input:
    "rounded-ggc-md border-ggc-line-strong bg-ggc-field text-ggc-ink text-ggc-body focus-visible:outline-ggc-focus h-9 w-14 border px-2 text-center focus-visible:outline-2",
  step: "rounded-ggc-md border-ggc-line-strong bg-ggc-surface text-ggc-ink text-ggc-control-sm hover:bg-ggc-subtle focus-visible:outline-ggc-focus inline-flex h-9 items-center justify-center border px-3 focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50",
} as const;
