import {
  FLOATING_WIDGET_PRIORITY_MAX,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";

import {
  floatingWidgetFormItemStatus,
  type FloatingWidgetFormItem,
  type FloatingWidgetFormStatus,
} from "@/components/floating-widget/floatingWidgetForm";

import type { StatusName } from "../ui/statusTones";

/** Still image slot: PNG or WebP, guide 10 MB. */
export const WIDGET_STATIC_TYPES = ["image/png", "image/webp"] as const;
export const WIDGET_STATIC_MAX_BYTES = 10 * 1024 * 1024;

/** Moving image slot: GIF or WebP, 300 KB. */
export const WIDGET_ANIMATED_TYPES = ["image/gif", "image/webp"] as const;

export const MOTION_OPTIONS: ReadonlyArray<{
  value: FloatingWidgetMotion;
  label: string;
}> = [
  { value: "none", label: "None" },
  { value: "bob", label: "Bob" },
  { value: "pulse", label: "Pulse" },
  { value: "wiggle", label: "Wiggle" },
];

export const SIZE_OPTIONS = [
  { value: "48", label: "48" },
  { value: "64", label: "64" },
  { value: "80", label: "80" },
] as const;

export const SHAPE_OPTIONS = [
  { value: "circle", label: "Circle" },
  { value: "rounded-square", label: "Rounded square" },
  { value: "artwork", label: "Artwork" },
] as const;

export const CORNER_OPTIONS = [
  { value: "top-left", label: "Top left" },
  { value: "top-right", label: "Top right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "bottom-right", label: "Bottom right" },
] as const;

/** Board status words from the classic form status. */
function widgetStatusWord(status: FloatingWidgetFormStatus): StatusName {
  switch (status) {
    case "Active":
      return "Showing";
    case "Scheduled":
      return "Starts later";
    case "Ended":
      return "Ended";
    case "Disabled":
      return "Switched off";
    case "Needs image":
      return "Needs a picture";
    case "Incomplete":
      return "Incomplete";
    default: {
      const _exhaustive: never = status;
      return _exhaustive;
    }
  }
}

export function widgetStatusForItem(
  item: FloatingWidgetFormItem,
  timezone: string,
  nowMs: number,
): StatusName {
  return widgetStatusWord(floatingWidgetFormItemStatus(item, timezone, nowMs));
}

/** Where the bubble opens, for the list cell. */
export function opensLabel(item: FloatingWidgetFormItem): string {
  if (item.linkKind === "external") {
    return item.externalUrl.trim() || "Outside link";
  }
  if (!item.appKey) return "Nothing";
  return item.appId.trim()
    ? `${item.appKey}:${item.appId.trim()}`
    : item.appKey;
}

/**
 * Drag order → falling priorities (top wins). Index 0 gets 100, then 99, …
 */
export function prioritiesFromOrder(count: number): number[] {
  return Array.from({ length: count }, (_, index) =>
    Math.max(0, FLOATING_WIDGET_PRIORITY_MAX - index),
  );
}

/** Apply falling priorities onto drafts in list order. */
export function withOrderPriorities(
  items: readonly FloatingWidgetFormItem[],
): FloatingWidgetFormItem[] {
  const priorities = prioritiesFromOrder(items.length);
  return items.map((item, index) => ({
    ...item,
    priority: String(priorities[index] ?? 0),
  }));
}

export function motionLabel(motion: FloatingWidgetMotion): string {
  return MOTION_OPTIONS.find((row) => row.value === motion)?.label ?? motion;
}

export function cornerLabel(corner: string | undefined): string {
  return (
    CORNER_OPTIONS.find((row) => row.value === corner)?.label ??
    corner ??
    "Bottom right"
  );
}
