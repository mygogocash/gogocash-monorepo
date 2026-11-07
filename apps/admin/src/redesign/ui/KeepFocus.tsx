"use client";

import { Component, createRef, type ReactNode } from "react";

import { focusablePage } from "../frame/focusablePage";

/** An element in the box that focus can come back to (a toast), named by its id. */
const ITEM = "data-keep-focus-item";
/** Inside an item: where focus goes when it comes back to that item (a toast's Close message). */
const TARGET = "data-keep-focus-target";

/** Marks one item of the box: `<div {...keepFocusItem(toast.id)}>`. */
export function keepFocusItem(id: string): Record<typeof ITEM, string> {
  return { [ITEM]: id };
}

/** Marks the control in an item that takes focus when focus comes back to it. */
export const KEEP_FOCUS_TARGET: Record<typeof TARGET, ""> = { [TARGET]: "" };

/** What held focus inside the box before an update: the element, its item, and the items in order. */
type Held = { element: Element; item: string | null; order: string[] };

function itemsIn(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>(`[${ITEM}]`)];
}

function targetIn(item: HTMLElement | undefined): HTMLElement | null {
  return item?.querySelector<HTMLElement>(`[${TARGET}]`) ?? null;
}

/**
 * Where focus goes when the element that had it is gone: the same item's
 * target when the item is still there (a toast replaced under its id), else
 * the next item's, else the one before, else any item still on screen.
 */
function nextTarget(box: HTMLElement, held: Held): HTMLElement | null {
  const present = new Map(
    itemsIn(box).map((item) => [item.getAttribute(ITEM) ?? "", item]),
  );
  if (held.item !== null) {
    const at = held.order.indexOf(held.item);
    const nearest = [
      held.item,
      ...held.order.slice(at + 1),
      ...held.order.slice(0, Math.max(0, at)).reverse(),
    ];
    for (const id of nearest) {
      const target = targetIn(present.get(id));
      if (target) return target;
    }
  }
  for (const item of present.values()) {
    const target = targetIn(item);
    if (target) return target;
  }
  return null;
}

/**
 * Where focus waits when nothing in the box can take it: the dialog the box
 * sits in (the kit's Dialog and DetailPanel are focusable boxes), else the
 * page's `main` panel, focusable for that one move (`focusablePage`).
 */
function park(box: HTMLElement): void {
  const dialog = box.closest<HTMLElement>('[role="dialog"]');
  if (dialog) {
    dialog.focus();
    return;
  }
  const main =
    box.closest<HTMLElement>("main") ?? document.querySelector("main");
  focusablePage(main)?.focus();
}

/**
 * Keeps focus off `<body>` when the page removes what held it (rule 8 of the
 * redesign checklist, #5710 round 3). A toast closes, or a line clears, while
 * focus is on one of its buttons; the browser then drops focus to the body
 * and a keyboard or screen reader user starts again from the top.
 *
 * Before each update it notes the element inside its box that has focus.
 * After the update, when that element is gone and focus fell to the body, it
 * moves focus on: to the same item's target when the item is still there, else
 * the nearest other item's (`keepFocusItem`, `KEEP_FOCUS_TARGET`), else the
 * dialog around the box, else the page's main panel. Focus the page moved
 * itself (its handler focused a heading, say) is left where it is. A class,
 * because only `getSnapshotBeforeUpdate` reads the page before React changes
 * it.
 */
export default class KeepFocus extends Component<{
  children: ReactNode;
  /** The box's classes: `contents` when it must not change the layout. */
  className?: string;
  /** The box's role, when the box is itself a live region (the Toast card's status). */
  role?: "status";
}> {
  private box = createRef<HTMLDivElement>();

  getSnapshotBeforeUpdate(): Held | null {
    const box = this.box.current;
    const active = document.activeElement;
    if (!box || !active || active === box || !box.contains(active)) {
      return null;
    }
    return {
      element: active,
      item: active.closest(`[${ITEM}]`)?.getAttribute(ITEM) ?? null,
      order: itemsIn(box).map((item) => item.getAttribute(ITEM) ?? ""),
    };
  }

  componentDidUpdate(
    _props: unknown,
    _state: unknown,
    held: Held | null,
  ): void {
    const box = this.box.current;
    if (!held || !box || held.element.isConnected) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const target = nextTarget(box, held);
    if (target) target.focus();
    else park(box);
  }

  render() {
    return (
      <div
        ref={this.box}
        role={this.props.role}
        className={this.props.className}
      >
        {this.props.children}
      </div>
    );
  }
}
