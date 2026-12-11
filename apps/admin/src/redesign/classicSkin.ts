import { isAdminDesignMixOn } from "@/config/adminDesignMix";

import { STATUS_TONE_CLASSES, type StatusTone } from "./ui/statusTones";

/**
 * The classic skin (`classic-skin` design-mix piece).
 *
 * Most admin pages are still classic: their bodies draw with the old palette
 * (`bg-white dark:bg-gray-900 border-gray-200 text-brand-500`) inside the
 * redesigned frame, so the frame and the page read as two products. Rewriting
 * some 180 files one by one is not the first step; the skin is. Inside an
 * element carrying `data-classic-skin`, globals.css points the classic colour
 * variables at fixed GoGoCash ramps, the classic face at the kit's face, and
 * the classic card and dialog corners at the kit's, so every classic page in
 * the frame takes the frame's mood without an edit (pinned by
 * src/app/classicSkin.css.test.ts).
 *
 * The scope sits on the frame's page column, so the frame's own chrome stays
 * as it is. A classic modal or row menu portals to <body>, outside that
 * column, so each carries the scope itself.
 *
 * It needs "frame": a skinned modal over the old layout would mix the designs.
 * The mix fails closed, so production keeps the classic look until the owner
 * adds the piece; preview runs "all", which includes it.
 */
export function isClassicSkinOn(): boolean {
  return isAdminDesignMixOn("frame") && isAdminDesignMixOn("classic-skin");
}

/**
 * The props that put an element, and everything inside it, under the skin:
 * spread them on a root (`<div {...classicSkinScope()}>`). Empty when the
 * skin is off, so the markup is exactly as it was.
 */
export function classicSkinScope(): { "data-classic-skin"?: "" } {
  return isClassicSkinOn() ? { "data-classic-skin": "" } : {};
}

/*
 * The shared classic controls under the skin. The scope recolours them; these
 * give them the kit's shapes and states too (src/redesign/ui/*), so a classic
 * page's buttons, pills, fields, header and dialogs match the redesigned
 * pages'. Each control picks its set only while isClassicSkinOn().
 */

/**
 * The kit's focus ring (ui/Button.tsx FOCUS). Solid, so it also shows on a
 * classic field, whose `focus:outline-hidden` clears the outline's style.
 */
export const SKIN_FOCUS =
  "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

/** The classic Button's two looks, as the kit's primary and secondary. */
export const SKIN_BUTTON = {
  primary:
    "border border-ggc-accent bg-ggc-accent text-ggc-on-accent not-disabled:hover:border-ggc-accent-strong not-disabled:hover:bg-ggc-accent-strong",
  outline:
    "border border-ggc-line bg-ggc-surface-raised text-ggc-ink not-disabled:hover:bg-ggc-subtle",
} as const;

/**
 * The classic Badge's colours as the kit's status tones, on the kit's pill.
 * Brand was blue; it is the accent now, the pair the kit's role pills use.
 */
export const SKIN_BADGE_TONE = {
  primary: "positive",
  success: "positive",
  error: "danger",
  warning: "warning",
  info: "info",
  light: "neutral",
  dark: "dark",
} as const satisfies Record<string, StatusTone>;

export function skinBadgeClasses(
  color: keyof typeof SKIN_BADGE_TONE,
  size: "sm" | "md",
): string {
  const text = size === "sm" ? "text-ggc-caption" : "text-ggc-body";
  return `rounded-ggc-pill inline-flex items-center justify-center gap-1 px-2 py-0.5 font-medium whitespace-nowrap ${text} ${STATUS_TONE_CLASSES[SKIN_BADGE_TONE[color]]}`;
}

/**
 * PageBreadcrumb: the kit's page title. The frame's breadcrumb already says
 * where the page is, so the classic trail beside the title goes; a deeper
 * page keeps one link back to the page above it.
 */
export const SKIN_PAGE_HEAD = {
  root: "mb-6 flex min-w-0 flex-col items-start gap-1",
  title:
    "text-ggc-page-title text-ggc-ink m-0 min-w-0 font-bold [overflow-wrap:anywhere]",
  back: `rounded-ggc-sm text-ggc-body text-ggc-ink-muted hover:text-ggc-ink inline-flex min-h-6 items-center gap-1 ${SKIN_FOCUS}`,
} as const;

/** The classic Modal: the kit dialog's surface and its 36px Close. */
export const SKIN_MODAL = {
  box: "bg-ggc-surface dark:bg-ggc-surface shadow-ggc-dialog",
  close: `rounded-ggc-md text-ggc-ink-muted hover:bg-ggc-subtle hover:text-ggc-ink absolute top-3 right-3 z-999 inline-flex h-9 w-9 items-center justify-center sm:top-6 sm:right-6 ${SKIN_FOCUS}`,
} as const;

/**
 * RowActionsMenu's items in the kit's ink and danger, both themes: the
 * classic destructive item was Tailwind's red, not the GoGoCash danger.
 */
export const SKIN_MENU_ITEM = {
  default: "text-ggc-ink hover:bg-ggc-subtle",
  destructive: "text-ggc-danger hover:bg-ggc-subtle",
} as const;

/**
 * A classic chip's remove mark (Search config's keyword chips). Classic drew
 * it in brand-400 on the chip's brand-50, 2.58:1; the skin's brand-400 is the
 * dark theme's accent text and draws 1.93:1 there. Under the skin the mark
 * takes the kit's strong accent, and its danger on hover, in both themes.
 */
export const SKIN_CHIP_REMOVE = `rounded-ggc-sm text-ggc-accent-strong hover:text-ggc-danger ${SKIN_FOCUS}`;

/**
 * The classic CopyButton as the kit's table-size copy (src/redesign/ui/IdCopy):
 * a 24px box 2px after the value, whose -4px margins keep a 16px text line,
 * and a 44px touch target below 768px (#5707). The classic one was an 18px
 * box 6px after the value; the box's own padding now makes that gap.
 */
export const SKIN_COPY = {
  base: `rounded-ggc-sm text-ggc-ink-muted hover:bg-ggc-subtle hover:text-ggc-ink ml-0.5 inline-flex shrink-0 items-center justify-center ${SKIN_FOCUS}`,
  icon: "-my-1 h-6 w-6 max-md:my-0 max-md:min-h-11 max-md:min-w-11",
  text: "text-ggc-caption min-h-6 gap-1 px-1.5 font-medium max-md:min-h-11",
} as const;
