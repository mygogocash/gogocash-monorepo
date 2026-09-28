import {
  isFloatingWidgetHttpsUrl,
  resolveBannerAppDestinationPath,
  type FloatingWidget,
  type FloatingWidgetAppearance,
  type FloatingWidgetLink,
  type FloatingWidgetMotion,
} from "@gogocash/contracts";

import { safeHttpUrl } from "@mobile/api/safeHttpUrl";

/*
 * Floating widget: pure rules plus the per-device prefs store.
 *
 * Plan: docs/superpowers/plans/2026-09-27-v2-engagement.md (D11, D12, UX spec
 * §4). Everything a test can pin without a renderer lives here: edge snapping,
 * bounds clamping, tap vs drag, tap-time destination checks, motion presets,
 * the Bangkok day key for dismissal, and the device store.
 *
 * Coordinates are the bubble's top-left corner in the overlay frame that
 * I-home passes in (the phone frame), in dp.
 */

/** The visible bubble; the hit target is the whole bubble (≥ 48dp). */
export const FLOATING_WIDGET_BUBBLE_SIZE = 64;
/** Keep the entire 44dp close target, centred on the corner, in the frame. */
export const FLOATING_WIDGET_CLOSE_HIT = 44;
export const FLOATING_WIDGET_EDGE_INSET = FLOATING_WIDGET_CLOSE_HIT / 2;
/** Movement of this many dp or less between touch-down and release is a tap. */
export const FLOATING_WIDGET_TAP_SLOP = 6;

/** Same rhythm as `CustomerLineOfficialFab`: rise, settle, then rest. */
export const FLOATING_WIDGET_MOTION_RISE_MS = 720;
export const FLOATING_WIDGET_MOTION_SETTLE_MS = 720;
export const FLOATING_WIDGET_MOTION_REST_MS = 1400;

const BOB_DISTANCE = 7;
const PULSE_SCALE = 1.08;
const WIGGLE_DEGREES = 8;
/** sin(3π·phase) over rise + settle = 3 full ±8° swings per loop. */
const WIGGLE_HALF_SWINGS = 3;

/**
 * The overlay frame the bubble may occupy, owned by I-home.
 *
 * - `top` is `headerBottom + 22`: the highest the bubble's top edge may go.
 *   22dp, not 8dp, because the × badge's 44dp hit box is centred on the
 *   bubble's corner and reaches 22dp above it; the pinned header would
 *   otherwise take its taps.
 * - `bottom` is `overlayBottom`: tab bar + safe-area inset + 12, plus the
 *   Flash Sale bar and its gap while the bar shows.
 *
 * The lowest top edge is therefore `height − bottom − size`.
 */
export type FloatingWidgetBounds = {
  readonly size?: FloatingWidgetAppearance["size"];
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
};

export type FloatingWidgetSide = "left" | "right";

export type FloatingWidgetPoint = { readonly x: number; readonly y: number };

/** What the device remembers: the side and height, not an absolute x. */
export type FloatingWidgetPosition = {
  readonly side: FloatingWidgetSide;
  readonly y: number;
};

export type FloatingWidgetPlacement = FloatingWidgetPosition & {
  readonly x: number;
};

type VerticalRange = { readonly minY: number; readonly maxY: number };

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Null when the frame cannot hold a bubble plus both insets (unmeasured,
 * zero-size or non-finite): the caller hides the widget rather than guess.
 * An inverted vertical range hides the widget instead of covering a bar.
 */
function verticalRange(bounds: FloatingWidgetBounds): VerticalRange | null {
  const { width, height, top, bottom } = bounds;
  const size = bounds.size ?? FLOATING_WIDGET_BUBBLE_SIZE;
  if (
    !isFiniteNumber(width) ||
    !isFiniteNumber(height) ||
    !isFiniteNumber(top) ||
    !isFiniteNumber(bottom) ||
    width < size + FLOATING_WIDGET_EDGE_INSET * 2 ||
    height < size
  ) {
    return null;
  }
  const minY = Math.max(FLOATING_WIDGET_CLOSE_HIT / 2, top);
  const maxY = height - Math.max(0, bottom) - size;
  if (maxY < minY) return null;
  return { minY, maxY };
}

function edgeX(side: FloatingWidgetSide, bounds: FloatingWidgetBounds): number {
  return side === "left"
    ? FLOATING_WIDGET_EDGE_INSET
    : bounds.width - FLOATING_WIDGET_EDGE_INSET - (bounds.size ?? FLOATING_WIDGET_BUBBLE_SIZE);
}

/** Whether the frame is measured and large enough to show the bubble at all. */
export function hasUsableFloatingWidgetBounds(
  bounds: FloatingWidgetBounds,
): boolean {
  return verticalRange(bounds) !== null;
}

/**
 * A remembered side + height, placed in the current frame: x from the side,
 * y clamped into range. This is how a saved position survives a rotation, a
 * different device size, or the Flash Sale bar raising `overlayBottom`.
 */
export function clampToBounds(
  position: FloatingWidgetPosition,
  bounds: FloatingWidgetBounds,
): FloatingWidgetPlacement | null {
  const range = verticalRange(bounds);
  if (!range) return null;
  const side: FloatingWidgetSide = position.side === "left" ? "left" : "right";
  const y = Number.isNaN(position.y)
    ? range.maxY
    : clamp(position.y, range.minY, range.maxY);
  return { side, x: edgeX(side, bounds), y };
}

/** Admin starting corner, used only until the member saves a position. */
export function defaultFloatingWidgetPlacement(
  bounds: FloatingWidgetBounds,
  corner: FloatingWidgetAppearance["corner"] = "bottom-right",
): FloatingWidgetPlacement | null {
  return clampToBounds({
    side: corner.endsWith("left") ? "left" : "right",
    y: corner.startsWith("top") ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY,
  }, bounds);
}

/**
 * Release rule: the side whose half holds the bubble's centre wins (the
 * midline stays right, the default side), and y is clamped. The pill Home
 * centres at the bottom can never collide with an edge-snapped bubble.
 */
export function snapToEdge(
  point: FloatingWidgetPoint,
  bounds: FloatingWidgetBounds,
): FloatingWidgetPlacement | null {
  if (!verticalRange(bounds)) return null;
  const centre = point.x + (bounds.size ?? FLOATING_WIDGET_BUBBLE_SIZE) / 2;
  const side: FloatingWidgetSide = centre < bounds.width / 2 ? "left" : "right";
  return clampToBounds({ side, y: point.y }, bounds);
}

/** While lifted the bubble follows the finger but never leaves the frame. */
export function clampDragPoint(
  point: FloatingWidgetPoint,
  bounds: FloatingWidgetBounds,
): FloatingWidgetPoint {
  const range = verticalRange(bounds);
  if (!range) return point;
  return {
    x: clamp(point.x, FLOATING_WIDGET_CLOSE_HIT / 2, bounds.width - (bounds.size ?? FLOATING_WIDGET_BUBBLE_SIZE)),
    y: clamp(point.y, range.minY, range.maxY),
  };
}

/** Movement of 6dp or less is a tap; anything more lifts the bubble. */
export function isFloatingWidgetTap(dx: number, dy: number): boolean {
  const distance = Math.hypot(dx, dy);
  return Number.isFinite(distance) && distance <= FLOATING_WIDGET_TAP_SLOP;
}

export type FloatingWidgetTarget =
  | { readonly kind: "app"; readonly href: string }
  | { readonly kind: "external"; readonly url: string };

/**
 * Tap-time link check, the second of two (the admin save is the first). A
 * closed banner key resolves to its expo-router path; an external link must
 * be https with no credentials. Anything else is null, and a widget with no
 * target is not rendered: an invalid link hides the widget rather than
 * opening anything.
 */
export function resolveFloatingWidgetTarget(
  link: FloatingWidgetLink,
): FloatingWidgetTarget | null {
  if (link === null || typeof link !== "object") return null;
  if (link.kind === "app") {
    const href = resolveBannerAppDestinationPath(link.destination);
    return href ? { kind: "app", href } : null;
  }
  if (link.kind === "external") {
    if (!isFloatingWidgetHttpsUrl(link.url)) return null;
    const url = safeHttpUrl(link.url);
    return url ? { kind: "external", url } : null;
  }
  return null;
}

/** Reduce Motion always gets the required static image. */
export function resolveFloatingWidgetImage(
  widget: Pick<FloatingWidget, "imageUrl" | "animatedImageUrl">,
  reduced: boolean,
): { readonly uri: string; readonly animated: boolean } {
  if (!reduced && widget.animatedImageUrl) {
    return { uri: widget.animatedImageUrl, animated: true };
  }
  return { uri: widget.imageUrl, animated: false };
}

type MotionGate = {
  readonly reduced: boolean;
  readonly focused: boolean;
  readonly appActive: boolean;
};

/** `autoplay={!reduced && focused && appActive}` for the animated image. */
export function shouldAutoplayFloatingWidget(
  input: MotionGate & { readonly animated: boolean },
): boolean {
  return input.animated && !input.reduced && input.focused && input.appActive;
}

/** The preset loops only while Home is in front and Reduce Motion is off. */
export function shouldLoopFloatingWidgetMotion(
  input: MotionGate & { readonly motion: FloatingWidgetMotion },
): boolean {
  return (
    input.motion !== "none" &&
    !input.reduced &&
    input.focused &&
    input.appActive
  );
}

export type FloatingWidgetMotionTransform = Array<
  { translateY: number } | { scale: number } | { rotate: string }
>;

/**
 * Transform-only preset at loop phase 0..1 (0 = rest, 1 = the top of the
 * rise). Runs inside `useAnimatedStyle`, hence the worklet directive.
 */
export function floatingWidgetMotionTransform(
  motion: FloatingWidgetMotion,
  phase: number,
): FloatingWidgetMotionTransform {
  "worklet";
  if (motion === "bob") return [{ translateY: -BOB_DISTANCE * phase }];
  if (motion === "pulse") return [{ scale: 1 + (PULSE_SCALE - 1) * phase }];
  if (motion === "wiggle") {
    const degrees =
      WIGGLE_DEGREES * Math.sin(phase * WIGGLE_HALF_SWINGS * Math.PI);
    return [{ rotate: `${degrees}deg` }];
  }
  return [];
}

const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * `YYYY-MM-DD` in Asia/Bangkok (UTC+7, no DST). The dismissal is a cosmetic,
 * per-device preference, so the device clock is the right clock here; no
 * points or money depend on it.
 */
export function bangkokDayKey(nowMs: number): string {
  const shifted = new Date(nowMs + BANGKOK_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/*
 * ── Device prefs ────────────────────────────────────────────────────────────
 *
 * Same pattern as `onboarding/onboardingSeen.ts`: web localStorage, native
 * AsyncStorage, an injectable store for the node suite, every access wrapped,
 * and a default on failure. One record per key, holding the widget id it
 * belongs to, so storage never grows as campaigns change.
 */

export const FLOATING_WIDGET_POSITION_STORAGE_KEY =
  "gogocash.floatingWidget.position.v1";
export const FLOATING_WIDGET_DISMISSAL_STORAGE_KEY =
  "gogocash.floatingWidget.dismissed.v1";

/** The subset of Storage/AsyncStorage this module needs, sync or async. */
export type FloatingWidgetStore = {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<unknown> | unknown;
};

let storeOverride: FloatingWidgetStore | null = null;
/** widgetId → dayKey. Holds a dismissal when the store cannot be written. */
const dismissedThisSession = new Map<string, string>();
/** Widget ids whose `floating_widget_viewed` has been sent this session. */
const viewedThisSession = new Set<string>();

export function setFloatingWidgetStoreForTests(
  store: FloatingWidgetStore | null,
): void {
  storeOverride = store;
}

/** Test hook: a fresh app session (dismissal latch and viewed ids). */
export function resetFloatingWidgetSessionForTests(): void {
  dismissedThisSession.clear();
  viewedThisSession.clear();
}

function webStore(): FloatingWidgetStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Some embedded webviews throw on property access rather than returning null.
    return null;
  }
}

async function resolveStore(): Promise<FloatingWidgetStore | null> {
  if (storeOverride) return storeOverride;
  const web = webStore();
  if (web) return web;
  try {
    return (await import("@react-native-async-storage/async-storage")).default;
  } catch {
    return null;
  }
}

async function readRaw(key: string): Promise<string | null> {
  try {
    const store = await resolveStore();
    const value = await store?.getItem(key);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

async function writeRaw(key: string, value: string): Promise<void> {
  try {
    const store = await resolveStore();
    await store?.setItem(key, value);
  } catch {
    // Non-fatal: the default position, or the session latch, stands in.
  }
}

function parseRecord(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseStoredPosition(
  raw: string | null,
  widgetId: string,
): FloatingWidgetPosition | null {
  const record = parseRecord(raw);
  if (
    !record ||
    record.v !== 1 ||
    record.widgetId !== widgetId ||
    (record.side !== "left" && record.side !== "right") ||
    !isFiniteNumber(record.y)
  ) {
    return null;
  }
  return { side: record.side, y: record.y };
}

function parseStoredDismissalDay(
  raw: string | null,
  widgetId: string,
): string | null {
  const record = parseRecord(raw);
  if (
    !record ||
    record.v !== 1 ||
    record.widgetId !== widgetId ||
    typeof record.dayKey !== "string"
  ) {
    return null;
  }
  return record.dayKey;
}

export type FloatingWidgetPrefs = {
  /** The member's last drop for this widget, or null for the default. */
  readonly position: FloatingWidgetPosition | null;
  /** Dismissed with × earlier on the current Bangkok day. */
  readonly dismissed: boolean;
};

export async function readFloatingWidgetPrefs(
  widgetId: string,
  nowMs: number,
): Promise<FloatingWidgetPrefs> {
  const today = bangkokDayKey(nowMs);
  const [positionRaw, dismissalRaw] = await Promise.all([
    readRaw(FLOATING_WIDGET_POSITION_STORAGE_KEY),
    readRaw(FLOATING_WIDGET_DISMISSAL_STORAGE_KEY),
  ]);
  const dismissedDay =
    parseStoredDismissalDay(dismissalRaw, widgetId) ??
    dismissedThisSession.get(widgetId) ??
    null;
  return {
    position: parseStoredPosition(positionRaw, widgetId),
    dismissed: dismissedDay === today,
  };
}

export async function saveFloatingWidgetPosition(
  widgetId: string,
  position: FloatingWidgetPosition,
): Promise<void> {
  if (!isFiniteNumber(position.y)) return;
  await writeRaw(
    FLOATING_WIDGET_POSITION_STORAGE_KEY,
    JSON.stringify({ v: 1, widgetId, side: position.side, y: position.y }),
  );
}

/** Hides this widget until the next Bangkok day, even if the write fails. */
export async function markFloatingWidgetDismissed(
  widgetId: string,
  nowMs: number,
): Promise<void> {
  const dayKey = bangkokDayKey(nowMs);
  dismissedThisSession.set(widgetId, dayKey);
  await writeRaw(
    FLOATING_WIDGET_DISMISSAL_STORAGE_KEY,
    JSON.stringify({ v: 1, widgetId, dayKey }),
  );
}

/** True the first time a widget id is shown this session (the viewed event). */
export function claimFloatingWidgetView(widgetId: string): boolean {
  if (viewedThisSession.has(widgetId)) return false;
  viewedThisSession.add(widgetId);
  return true;
}
