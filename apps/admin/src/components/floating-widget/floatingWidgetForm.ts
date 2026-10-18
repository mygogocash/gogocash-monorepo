/**
 * Pure form model for the floating widget admin (plan D11/D12).
 *
 * The form edits a draft shaped for inputs (strings, split destination parts,
 * wall-clock times) and converts it to the `@gogocash/contracts` wire input at
 * save time. Keeping that conversion here, away from React, is what lets the
 * tests pin the exact payload the API receives.
 *
 * ## Time
 *
 * The operator schedules in the MARKET's clock, not the browser's: an admin in
 * Bangkok scheduling a Manila widget types Manila wall time. The picker yields
 * `YYYY-MM-DDTHH:mm`; we append the market's fixed UTC offset (none of the
 * launch zones observe DST) and send an explicit-offset ISO instant, which is
 * what `validateFloatingWidget` requires. The browser timezone is never
 * consulted, so the same click means the same instant for every admin.
 */

import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  parseIsoInstantMs,
  popupUtcOffsetMinutes,
  validateFloatingWidget,
  type FloatingWidgetAdmin,
  type FloatingWidgetAppearance,
  type FloatingWidgetInput,
  type FloatingWidgetLink,
  type FloatingWidgetLinkKind,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";

import { describeFloatingWidgetProblem } from "@/lib/floatingWidgetApi";

const MS_PER_MINUTE = 60_000;
const WALL_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** One widget as the form edits it. */
export interface FloatingWidgetFormItem {
  appearance?: FloatingWidgetAppearance | null;
  /** Local identity for React keys and in-flight uploads. */
  key: string;
  /** Server id; "" for a widget that has never been saved. */
  widgetId: string;
  enabled: boolean;
  /** Raw input text; converted (never defaulted) at save time. */
  priority: string;
  label: string;
  imageStaticUrl: string;
  /** "" = no animated image. */
  imageAnimatedUrl: string;
  motion: FloatingWidgetMotion;
  linkKind: FloatingWidgetLinkKind;
  /** Closed destination key (`quest`, `shop`, …) when `linkKind` is `app`. */
  appKey: string;
  /** The id half of a parameterised key (`shop:<id>`). */
  appId: string;
  externalUrl: string;
  /** Market wall time, `YYYY-MM-DDTHH:mm`. */
  startsAt: string;
  endsAt: string;
}

export type FloatingWidgetFormStatus =
  "Active" | "Scheduled" | "Ended" | "Disabled" | "Needs image" | "Incomplete";

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** The market's fixed offset as `±hh:mm` (e.g. `+07:00`, `+06:30`). */
export function marketUtcOffset(timezone: string): string {
  const minutes = popupUtcOffsetMinutes(timezone);
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
}

/**
 * Market wall time -> explicit-offset ISO instant, or null when the value is
 * empty, partial or not a real date/time.
 */
export function marketWallTimeToIso(
  wall: string,
  timezone: string,
): string | null {
  if (!WALL_TIME_PATTERN.test(wall.trim())) return null;
  const iso = `${wall.trim()}:00${marketUtcOffset(timezone)}`;
  return parseIsoInstantMs(iso) === null ? null : iso;
}

/**
 * Stored instant -> market wall time for the picker, or "" when the value has
 * no explicit offset or does not parse (the operator then re-enters it).
 */
export function isoToMarketWallTime(iso: string, timezone: string): string {
  const ms = parseIsoInstantMs(iso);
  if (ms === null) return "";
  const shifted = new Date(
    ms + popupUtcOffsetMinutes(timezone) * MS_PER_MINUTE,
  );
  return `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(
    shifted.getUTCDate(),
  )}T${pad2(shifted.getUTCHours())}:${pad2(shifted.getUTCMinutes())}`;
}

/** A blank draft. Priority 0 and no motion are the neutral starting points. */
export function emptyFloatingWidgetFormItem(
  key: string,
): FloatingWidgetFormItem {
  return {
    key,
    widgetId: "",
    enabled: true,
    priority: "0",
    label: "",
    imageStaticUrl: "",
    imageAnimatedUrl: "",
    motion: "none",
    linkKind: "app",
    appKey: "",
    appId: "",
    externalUrl: "",
    startsAt: "",
    endsAt: "",
  };
}

function splitAppDestination(destination: string): {
  appKey: string;
  appId: string;
} {
  const trimmed = destination.trim();
  const separator = trimmed.indexOf(":");
  if (separator <= 0) return { appKey: trimmed, appId: "" };
  return {
    appKey: trimmed.slice(0, separator),
    appId: trimmed.slice(separator + 1),
  };
}

/** A saved widget as a draft, with its times in the market's clock. */
export function floatingWidgetToFormItem(
  widget: FloatingWidgetAdmin,
  timezone: string,
): FloatingWidgetFormItem {
  const app =
    widget.link.kind === "app"
      ? splitAppDestination(widget.link.destination)
      : { appKey: "", appId: "" };
  return {
    key: widget.widgetId,
    ...(widget.appearance !== undefined
      ? { appearance: widget.appearance }
      : {}),
    widgetId: widget.widgetId,
    enabled: widget.enabled,
    priority: String(widget.priority),
    label: widget.label,
    imageStaticUrl: widget.imageStaticUrl,
    imageAnimatedUrl: widget.imageAnimatedUrl ?? "",
    motion: widget.motion,
    linkKind: widget.link.kind,
    appKey: app.appKey,
    appId: app.appId,
    externalUrl: widget.link.kind === "external" ? widget.link.url : "",
    startsAt: isoToMarketWallTime(widget.startsAt, timezone),
    endsAt: isoToMarketWallTime(widget.endsAt, timezone),
  };
}

/**
 * The closed destination the draft points at: `key` for a fixed page,
 * `key:id` once a parameterised page has its id, or `key` alone while the id
 * is still missing (which the contract rejects, as it should).
 */
function formItemLink(item: FloatingWidgetFormItem): FloatingWidgetLink {
  if (item.linkKind === "external") {
    return { kind: "external", url: item.externalUrl.trim() };
  }
  const id = item.appId.trim();
  return {
    kind: "app",
    destination: id ? `${item.appKey}:${id}` : item.appKey,
  };
}

/**
 * Blank priority stays NaN (rejected by the contract) instead of becoming 0,
 * so a cleared field is never silently saved as the lowest priority.
 */
function parsePriority(raw: string): number {
  const trimmed = raw.trim();
  return trimmed === "" ? Number.NaN : Number(trimmed);
}

/** Draft -> the exact `PUT /admin/floating-widget/:market` item. */
export function floatingWidgetFormItemToInput(
  item: FloatingWidgetFormItem,
  timezone: string,
): FloatingWidgetInput {
  return {
    ...(item.widgetId ? { widgetId: item.widgetId } : {}),
    ...(item.appearance !== undefined ? { appearance: item.appearance } : {}),
    enabled: item.enabled,
    priority: parsePriority(item.priority),
    label: item.label.trim(),
    imageStaticUrl: item.imageStaticUrl.trim(),
    imageAnimatedUrl: item.imageAnimatedUrl.trim() || null,
    motion: item.motion,
    link: formItemLink(item),
    startsAt: marketWallTimeToIso(item.startsAt, timezone) ?? "",
    endsAt: marketWallTimeToIso(item.endsAt, timezone) ?? "",
  };
}

/**
 * What blocks this draft from saving, in the same words the API client uses,
 * or null when it passes the shared contract. `index` is 0-based.
 */
export function floatingWidgetFormItemProblem(
  item: FloatingWidgetFormItem,
  timezone: string,
  index = 0,
): string | null {
  const result = validateFloatingWidget(
    floatingWidgetFormItemToInput(item, timezone),
  );
  return result.ok ? null : describeFloatingWidgetProblem(result.reason, index);
}

/** Inline hint for the external link field, or null when it is fine/empty. */
export function externalUrlHint(url: string): string | null {
  const trimmed = url.trim();
  if (trimmed === "") return null;
  return /^https:\/\//i.test(trimmed)
    ? null
    : "The link must start with https:// — other schemes are refused.";
}

/** Characters left for the label, for the counter under the field. */
export function labelCharactersLeft(label: string): number {
  return FLOATING_WIDGET_LABEL_MAX_LENGTH - label.length;
}

/**
 * Whether members can see this draft at `nowMs`, if saved as is. Mirrors the
 * public rule (enabled, has its still image, inside `[startsAt, endsAt)`);
 * which of several active widgets wins is the server's call (highest priority).
 */
export function floatingWidgetFormItemStatus(
  item: FloatingWidgetFormItem,
  timezone: string,
  nowMs: number,
): FloatingWidgetFormStatus {
  if (!item.enabled) return "Disabled";
  if (!item.imageStaticUrl.trim()) return "Needs image";
  const start = parseIsoInstantMs(marketWallTimeToIso(item.startsAt, timezone));
  const end = parseIsoInstantMs(marketWallTimeToIso(item.endsAt, timezone));
  if (start === null || end === null || start >= end) return "Incomplete";
  if (nowMs < start) return "Scheduled";
  if (nowMs >= end) return "Ended";
  return "Active";
}
