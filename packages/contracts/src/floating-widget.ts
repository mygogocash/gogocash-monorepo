/**
 * Floating widget contract: the admin-configured, draggable bubble on v2 Home.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (Contracts, D11,
 * D12). Storage follows the per-market singleton pattern of
 * `app_open_popup_sets`: one replace-set of at most 3 widgets per market, and
 * the public endpoint returns the single active widget with the highest
 * priority.
 *
 * ## Link safety
 *
 * A widget opens either a CLOSED in-app destination key — the banner contract
 * (`quest`, `shop:<id>`, …), checked by `isBannerAppDestination` — or an https
 * URL. Links are validated here at save time and again at tap time in the app
 * (`resolveBannerAppDestinationPath` / `safeHttpUrl`); an invalid link hides
 * the widget rather than opening anything. The external URL is an admin
 * destination: it never goes into analytics (`destination_kind` only).
 *
 * The media-host check on image URLs needs the API's configured host, so it
 * stays server-side; this module only requires https.
 */

import { isBannerAppDestination } from "./banner-destination.ts";
import { parseIsoInstantMs } from "./flash-sale.ts";
import {
  validateFloatingWidgetAppearance,
  type FloatingWidgetAppearance,
} from "./engagement-appearance.ts";

export const MAX_FLOATING_WIDGETS = 3;

/** Transform-only loops. `none` = static bubble. Reduce Motion forces `none`. */
export const FLOATING_WIDGET_MOTIONS = [
  "none",
  "bob",
  "pulse",
  "wiggle",
] as const;
export type FloatingWidgetMotion = (typeof FLOATING_WIDGET_MOTIONS)[number];

export const FLOATING_WIDGET_LINK_KINDS = ["app", "external"] as const;
export type FloatingWidgetLinkKind =
  (typeof FLOATING_WIDGET_LINK_KINDS)[number];

/** Upper bound for the optional animated WebP/GIF upload. */
export const FLOATING_WIDGET_ANIMATED_MAX_BYTES = 300 * 1024;
/** The admin label doubles as the bubble's accessibility label. */
export const FLOATING_WIDGET_LABEL_MAX_LENGTH = 40;
/** Priorities are integers in 0..100; higher wins. */
export const FLOATING_WIDGET_PRIORITY_MAX = 100;
export const FLOATING_WIDGET_URL_MAX_LENGTH = 2048;

const WIDGET_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type FloatingWidgetLink =
  { kind: "app"; destination: string } | { kind: "external"; url: string };

/** `GET /floating-widget?country=` item. */
export interface FloatingWidget {
  appearance?: FloatingWidgetAppearance | null;
  id: string;
  label: string;
  imageUrl: string;
  animatedImageUrl: string | null;
  motion: FloatingWidgetMotion;
  link: FloatingWidgetLink;
  endsAt: string;
}

/**
 * `GET /floating-widget?country=`. `{ widget: null }` when the flag is off,
 * nothing is active, or the market has no set.
 */
export interface FloatingWidgetResponse {
  widget: FloatingWidget | null;
}

/** One widget in `PUT /admin/floating-widget/:market`. */
export interface FloatingWidgetInput {
  /** Omit on update to preserve; null resets appearance without changing id. */
  appearance?: FloatingWidgetAppearance | null;
  /** Omit to have the server mint one. Stable across edits. */
  widgetId?: string;
  enabled: boolean;
  priority: number;
  label: string;
  imageStaticUrl: string;
  imageAnimatedUrl: string | null;
  motion: FloatingWidgetMotion;
  link: FloatingWidgetLink;
  startsAt: string;
  endsAt: string;
}

export interface FloatingWidgetAdmin extends FloatingWidgetInput {
  widgetId: string;
}

/** `PUT /admin/floating-widget/:market` body. */
export interface FloatingWidgetReplaceSetRequest {
  widgets: FloatingWidgetInput[];
}

/** `GET` and `PUT /admin/floating-widget/:market` response. */
export interface FloatingWidgetSetResponse {
  market: string;
  widgets: FloatingWidgetAdmin[];
}

/** `POST /admin/floating-widget/media` response. */
export interface FloatingWidgetMediaUploadResponse {
  url: string;
}

export function isFloatingWidgetMotion(
  value: unknown,
): value is FloatingWidgetMotion {
  return (
    typeof value === "string" &&
    (FLOATING_WIDGET_MOTIONS as readonly string[]).includes(value)
  );
}

/**
 * An absolute https URL with no credentials, at most 2048 characters. The value
 * must already be trimmed: the API stores exactly what it validated.
 */
export function isFloatingWidgetHttpsUrl(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > FLOATING_WIDGET_URL_MAX_LENGTH ||
    value.trim() !== value
  ) {
    return false;
  }
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      url.hostname !== "" &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

function isFloatingWidgetLink(value: unknown): value is FloatingWidgetLink {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const link = value as Record<string, unknown>;
  if (link.kind === "app") return isBannerAppDestination(link.destination);
  if (link.kind === "external") return isFloatingWidgetHttpsUrl(link.url);
  return false;
}

export type FloatingWidgetInvalidReason =
  | "not_object"
  | "invalid_widget_id"
  | "invalid_enabled"
  | "invalid_priority"
  | "invalid_label"
  | "invalid_image"
  | "invalid_animated_image"
  | "invalid_motion"
  | "invalid_appearance"
  | "invalid_link"
  | "invalid_window";

export type FloatingWidgetValidation =
  { ok: true } | { ok: false; reason: FloatingWidgetInvalidReason };

/**
 * One widget's save-time rules: an optional id of 1–64 `[A-Za-z0-9_-]`, a
 * boolean `enabled`, an integer priority in 0..100, a non-blank label of at
 * most 40 characters, an https static image, an optional https animated image,
 * a known motion preset, a link that is a closed app destination or an https
 * URL, and an explicit-offset window where the start is before the end.
 */
export function validateFloatingWidget(
  input: unknown,
): FloatingWidgetValidation {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, reason: "not_object" };
  }
  const widget = input as Record<string, unknown>;
  if (!validateFloatingWidgetAppearance(widget.appearance).ok) {
    return { ok: false, reason: "invalid_appearance" };
  }

  if (
    widget.widgetId !== undefined &&
    (typeof widget.widgetId !== "string" ||
      !WIDGET_ID_PATTERN.test(widget.widgetId))
  ) {
    return { ok: false, reason: "invalid_widget_id" };
  }
  if (typeof widget.enabled !== "boolean") {
    return { ok: false, reason: "invalid_enabled" };
  }
  const priority = widget.priority;
  if (
    typeof priority !== "number" ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > FLOATING_WIDGET_PRIORITY_MAX
  ) {
    return { ok: false, reason: "invalid_priority" };
  }
  const label = widget.label;
  if (
    typeof label !== "string" ||
    label.trim() === "" ||
    label.length > FLOATING_WIDGET_LABEL_MAX_LENGTH
  ) {
    return { ok: false, reason: "invalid_label" };
  }
  if (!isFloatingWidgetHttpsUrl(widget.imageStaticUrl)) {
    return { ok: false, reason: "invalid_image" };
  }
  if (
    widget.imageAnimatedUrl !== null &&
    widget.imageAnimatedUrl !== undefined &&
    !isFloatingWidgetHttpsUrl(widget.imageAnimatedUrl)
  ) {
    return { ok: false, reason: "invalid_animated_image" };
  }
  if (!isFloatingWidgetMotion(widget.motion)) {
    return { ok: false, reason: "invalid_motion" };
  }
  if (!isFloatingWidgetLink(widget.link)) {
    return { ok: false, reason: "invalid_link" };
  }
  const start = parseIsoInstantMs(widget.startsAt);
  const end = parseIsoInstantMs(widget.endsAt);
  if (start === null || end === null || start >= end) {
    return { ok: false, reason: "invalid_window" };
  }

  return { ok: true };
}

export type FloatingWidgetSetValidation =
  | { ok: true }
  | { ok: false; reason: "not_array" | "too_many" }
  | {
      ok: false;
      reason: FloatingWidgetInvalidReason | "duplicate_widget_id";
      /** Position of the first offending widget. */
      index: number;
    };

/**
 * The replace-set rules: an array of at most `MAX_FLOATING_WIDGETS` widgets,
 * each passing `validateFloatingWidget`, with no widget id repeated.
 */
export function validateFloatingWidgetSet(
  input: unknown,
): FloatingWidgetSetValidation {
  if (!Array.isArray(input)) return { ok: false, reason: "not_array" };
  if (input.length > MAX_FLOATING_WIDGETS) {
    return { ok: false, reason: "too_many" };
  }
  const ids = new Set<string>();
  for (let index = 0; index < input.length; index += 1) {
    const result = validateFloatingWidget(input[index]);
    // `=== false`, not `!result.ok`: the API compiles this file with
    // strictNullChecks off, where truthiness does not narrow the union.
    if (result.ok === false) {
      return { ok: false, reason: result.reason, index };
    }
    const id = (input[index] as { widgetId?: string }).widgetId;
    if (id !== undefined) {
      if (ids.has(id)) {
        return { ok: false, reason: "duplicate_widget_id", index };
      }
      ids.add(id);
    }
  }
  return { ok: true };
}
