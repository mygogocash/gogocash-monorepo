import { randomUUID } from 'node:crypto';

import {
  FLOATING_WIDGET_PRIORITY_MAX,
  isFloatingWidgetMotion,
  normalizeFloatingWidgetAppearance,
  type FloatingWidgetAppearance,
  parseIsoInstantMs,
  validateFloatingWidget,
  type FloatingWidget,
  type FloatingWidgetAdmin,
  type FloatingWidgetInput,
  type FloatingWidgetLink,
  type FloatingWidgetLinkKind,
  type FloatingWidgetMotion,
} from '@gogocash/contracts';

import {
  isFloatingWidgetMediaUrl,
  type FloatingWidgetMediaHost,
} from './floating-widget-media';

/**
 * A persisted widget after `.lean()`. Every field is `unknown` on purpose: a
 * hand-edited document must never reach a member as `undefined` or as an
 * unvalidated link, so reads re-check everything.
 */
export type StoredFloatingWidgetRow = {
  appearance?: unknown;
  widget_id?: unknown;
  enabled?: unknown;
  priority?: unknown;
  label?: unknown;
  image_static_url?: unknown;
  image_animated_url?: unknown;
  motion?: unknown;
  link_kind?: unknown;
  link?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
};

/** The row the service writes. */
type FloatingWidgetStoredInsert = {
  appearance?: FloatingWidgetAppearance | null;
  widget_id: string;
  enabled: boolean;
  priority: number;
  label: string;
  image_static_url: string;
  image_animated_url: string | null;
  motion: FloatingWidgetMotion;
  link_kind: FloatingWidgetLinkKind;
  link: string;
  starts_at: Date;
  ends_at: Date;
};

function isoInstantOrEmpty(value: unknown): string {
  const ms = parseIsoInstantMs(value);
  return ms === null ? '' : new Date(ms).toISOString();
}

function stringOrEmpty(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function linkOf(kind: unknown, value: unknown): FloatingWidgetLink {
  const target = stringOrEmpty(value);
  return kind === 'external'
    ? { kind: 'external', url: target }
    : { kind: 'app', destination: target };
}

/**
 * Wire input -> storage row. The input MUST already have passed
 * `validateFloatingWidget`; instants are stored as absolute `Date`s, so the
 * market timezone only matters to the admin editor that chose the offset.
 */
export function toStoredFloatingWidget(
  input: FloatingWidgetInput,
): FloatingWidgetStoredInsert {
  const startsAt = parseIsoInstantMs(input.startsAt);
  const endsAt = parseIsoInstantMs(input.endsAt);
  if (startsAt === null || endsAt === null) {
    throw new Error('toStoredFloatingWidget requires a validated window');
  }
  return {
    widget_id: input.widgetId ?? `fw-${randomUUID()}`,
    ...(input.appearance !== undefined ? { appearance: input.appearance } : {}),
    enabled: input.enabled,
    priority: input.priority,
    label: input.label.trim(),
    image_static_url: input.imageStaticUrl,
    image_animated_url: input.imageAnimatedUrl ?? null,
    motion: input.motion,
    link_kind: input.link.kind,
    link:
      input.link.kind === 'app'
        ? input.link.destination.trim()
        : input.link.url,
    starts_at: new Date(startsAt),
    ends_at: new Date(endsAt),
  };
}

/**
 * Storage row -> admin wire shape. Defensive rather than validating: the admin
 * must SEE a broken hand-edited row to fix it, so nothing is dropped here.
 */
export function toAdminFloatingWidget(
  row: StoredFloatingWidgetRow,
  index: number,
): FloatingWidgetAdmin {
  const priority = row.priority;
  const animated = stringOrEmpty(row.image_animated_url);
  return {
    widgetId: stringOrEmpty(row.widget_id).trim() || `fw-${index + 1}`,
    ...(row.appearance !== undefined
      ? { appearance: normalizeFloatingWidgetAppearance(row.appearance) }
      : {}),
    enabled: row.enabled === true,
    priority:
      typeof priority === 'number' &&
      Number.isInteger(priority) &&
      priority >= 0 &&
      priority <= FLOATING_WIDGET_PRIORITY_MAX
        ? priority
        : 0,
    label: stringOrEmpty(row.label),
    imageStaticUrl: stringOrEmpty(row.image_static_url),
    imageAnimatedUrl: animated === '' ? null : animated,
    motion: isFloatingWidgetMotion(row.motion) ? row.motion : 'none',
    link: linkOf(row.link_kind, row.link),
    startsAt: isoInstantOrEmpty(row.starts_at),
    endsAt: isoInstantOrEmpty(row.ends_at),
  };
}

type PublicCandidate = {
  widget: FloatingWidget;
  enabled: boolean;
  priority: number;
  startMs: number;
  endMs: number;
};

/**
 * A stored row re-validated with the same contract rules as the save path,
 * plus the media-host check (each image inside its slot's upload folder).
 * Null hides the row: an invalid link or foreign image must never reach the
 * app.
 */
function toPublicCandidate(
  row: StoredFloatingWidgetRow,
  mediaHost: FloatingWidgetMediaHost,
): PublicCandidate | null {
  if (typeof row.widget_id !== 'string') return null;
  if (row.link_kind !== 'app' && row.link_kind !== 'external') return null;
  const startMs = parseIsoInstantMs(row.starts_at);
  const endMs = parseIsoInstantMs(row.ends_at);
  if (startMs === null || endMs === null) return null;

  const candidate = {
    widgetId: row.widget_id,
    enabled: row.enabled,
    priority: row.priority,
    label: row.label,
    imageStaticUrl: row.image_static_url,
    // '' is a hand-edited "no animation", not a broken URL.
    imageAnimatedUrl:
      row.image_animated_url === '' ? null : (row.image_animated_url ?? null),
    motion: row.motion,
    link: linkOf(row.link_kind, row.link),
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
  };
  if (!validateFloatingWidget(candidate).ok) return null;
  const input = candidate as FloatingWidgetInput & { widgetId: string };

  if (!isFloatingWidgetMediaUrl(input.imageStaticUrl, mediaHost, 'static')) {
    return null;
  }
  if (
    input.imageAnimatedUrl !== null &&
    !isFloatingWidgetMediaUrl(input.imageAnimatedUrl, mediaHost, 'animated')
  ) {
    return null;
  }

  const link: FloatingWidgetLink =
    input.link.kind === 'app'
      ? { kind: 'app', destination: input.link.destination.trim() }
      : { kind: 'external', url: input.link.url };

  return {
    widget: {
      id: input.widgetId,
      ...(row.appearance !== undefined
        ? { appearance: normalizeFloatingWidgetAppearance(row.appearance) }
        : {}),
      label: input.label.trim(),
      imageUrl: input.imageStaticUrl,
      animatedImageUrl: input.imageAnimatedUrl,
      motion: input.motion,
      link,
      endsAt: input.endsAt,
    },
    enabled: input.enabled,
    priority: input.priority,
    startMs,
    endMs,
  };
}

/**
 * The single widget a member sees: enabled, inside `[startsAt, endsAt)` on
 * the server clock, valid, and highest priority. Ties keep set order. The
 * window is compared on absolute instants, so there is no timezone arithmetic
 * to get wrong and nothing is readable before it opens.
 */
export function selectActiveFloatingWidget(
  rows: readonly StoredFloatingWidgetRow[],
  now: Date,
  mediaHost: FloatingWidgetMediaHost,
): FloatingWidget | null {
  const nowMs = now.getTime();
  let best: PublicCandidate | null = null;
  for (const row of rows) {
    const candidate = toPublicCandidate(row, mediaHost);
    if (!candidate || !candidate.enabled) continue;
    if (nowMs < candidate.startMs || nowMs >= candidate.endMs) continue;
    if (!best || candidate.priority > best.priority) best = candidate;
  }
  return best?.widget ?? null;
}
