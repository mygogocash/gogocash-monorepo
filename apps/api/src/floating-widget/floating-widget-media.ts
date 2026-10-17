import {
  FLOATING_WIDGET_ANIMATED_MAX_BYTES,
  isFloatingWidgetHttpsUrl,
} from '@gogocash/contracts';

import {
  MEDIA_FOLDER,
  resolveMediaFolder,
} from 'src/media/media-folders.config';
import { buildMediaObjectKey } from 'src/media/stored-media.util';

/**
 * Media rules for the floating widget (plan D12): a required still PNG/WebP
 * and an optional animated GIF/WebP of at most 300 KB, both served from the
 * GoGoCash media host.
 *
 * The format and size rules are enforced once, on upload. A save and the
 * public read then only accept a URL inside the folder that slot's upload
 * writes to, so no other object on the media host (a 10 MB popup GIF, a
 * banner) can reach a widget, and animated art can never sit in the still
 * slot that Reduce Motion falls back to.
 */

const GOGOCASH_MEDIA_ORIGIN = 'https://media.gogocash.co';

/**
 * The https origin uploads are served from: `R2_PUBLIC_BASE_URL` when it is an
 * https URL, otherwise the GoGoCash media origin. Same rule as
 * `brand-presentation.ts`, so "on the media host" means one thing everywhere.
 */
export function resolveFloatingWidgetMediaOrigin(
  env: NodeJS.Dict<string> = process.env,
): string {
  const value = env.R2_PUBLIC_BASE_URL?.trim() || GOGOCASH_MEDIA_ORIGIN;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.origin : GOGOCASH_MEDIA_ORIGIN;
  } catch {
    return GOGOCASH_MEDIA_ORIGIN;
  }
}

export type FloatingWidgetMediaSlot = 'static' | 'animated';

/**
 * The storage folder each slot's upload is written to. Still art goes
 * through `StoredMediaService` under the floating-widget media folder;
 * animated art is stored byte-identical under its own sibling folder. Only
 * `FloatingWidgetService.uploadMedia` writes to either, after its checks.
 */
export function floatingWidgetUploadFolder(
  slot: FloatingWidgetMediaSlot,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const folder = resolveMediaFolder(MEDIA_FOLDER.FLOATING_WIDGET, env);
  return slot === 'static' ? folder : `${folder}-animated`;
}

/** Where a slot's uploads are served: the media origin plus a path prefix. */
export type FloatingWidgetMediaHost = {
  origin: string;
  /** `/<base path>/<folder>/`, with leading and trailing slashes. */
  staticPathPrefix: string;
  animatedPathPrefix: string;
};

/** Path of `R2_PUBLIC_BASE_URL` without a trailing slash (usually ''). */
function mediaBasePath(env: NodeJS.Dict<string>, origin: string): string {
  const value = env.R2_PUBLIC_BASE_URL?.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    return url.origin === origin ? url.pathname.replace(/\/+$/, '') : '';
  } catch {
    return '';
  }
}

/**
 * The folder segment an upload lands in. Taken from `buildMediaObjectKey`
 * itself (its first path segment) so it always matches the stored key,
 * including its slug normalisation of an env-configured folder.
 */
function objectKeyFolder(folder: string): string {
  return buildMediaObjectKey(folder, 'probe.bin').split('/')[0];
}

export function resolveFloatingWidgetMediaHost(
  env: NodeJS.ProcessEnv = process.env,
): FloatingWidgetMediaHost {
  const origin = resolveFloatingWidgetMediaOrigin(env);
  const base = mediaBasePath(env, origin);
  const prefix = (slot: FloatingWidgetMediaSlot) =>
    `${base}/${objectKeyFolder(floatingWidgetUploadFolder(slot, env))}/`;
  return {
    origin,
    staticPathPrefix: prefix('static'),
    animatedPathPrefix: prefix('animated'),
  };
}

/**
 * The object name `buildMediaObjectKey` writes: slug characters and an
 * optional extension, one path segment. No `%`, so an encoded slash or dot
 * segment can never step out of the folder.
 */
const OBJECT_NAME = /^[a-z0-9-]+(?:\.[a-z0-9]+)?$/;

/**
 * True for an exact (already trimmed), credential-free https URL on the media
 * origin whose path is one object directly inside the slot's upload folder.
 * An origin comparison rather than a prefix check, so
 * `media.gogocash.co.evil.example` and a non-default port both fail.
 */
export function isFloatingWidgetMediaUrl(
  value: unknown,
  host: FloatingWidgetMediaHost,
  slot: FloatingWidgetMediaSlot,
): value is string {
  if (!isFloatingWidgetHttpsUrl(value)) return false;
  try {
    const url = new URL(value);
    if (url.origin !== host.origin) return false;
    const prefix =
      slot === 'static' ? host.staticPathPrefix : host.animatedPathPrefix;
    if (!url.pathname.startsWith(prefix)) return false;
    return OBJECT_NAME.test(url.pathname.slice(prefix.length));
  } catch {
    return false;
  }
}

type SniffedFormat = 'png' | 'webp' | 'gif';

export type SniffedFloatingWidgetImage = {
  format: SniffedFormat;
  mimeType: `image/${SniffedFormat}`;
  extension: SniffedFormat;
  animated: boolean;
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** VP8X flag byte bit for "this file contains an animation". */
const WEBP_VP8X_ANIMATION_FLAG = 0x02;

function sniffed(
  format: SniffedFormat,
  animated: boolean,
): SniffedFloatingWidgetImage {
  return { format, mimeType: `image/${format}`, extension: format, animated };
}

/**
 * An APNG declares itself with an `acTL` chunk, which the format requires
 * before the first `IDAT`. Walk the chunk headers (length, type) up to that
 * point; a truncated or malformed header ends the walk as "still".
 */
function isAnimatedPng(buffer: Buffer): boolean {
  let offset = PNG_MAGIC.length;
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset + 4, offset + 8).toString('latin1');
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
    // length + type + data + CRC
    offset += 12 + buffer.readUInt32BE(offset);
  }
  return false;
}

/**
 * Classify an upload from its magic bytes; the client-declared mime type is a
 * label, not proof. Every GIF counts as the animated asset (the static slot is
 * PNG/WebP only). A WebP is animated when its extended (VP8X) header sets the
 * animation flag, and a PNG when it is an APNG (`acTL` before `IDAT`); an
 * animated PNG fits neither slot. Anything else, including SVG and JPEG, is
 * null.
 */
export function sniffFloatingWidgetImage(
  buffer: Buffer | undefined,
): SniffedFloatingWidgetImage | null {
  if (!buffer) return null;
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    return sniffed('png', isAnimatedPng(buffer));
  }
  const head = buffer.subarray(0, 6).toString('latin1');
  if (head === 'GIF87a' || head === 'GIF89a') return sniffed('gif', true);
  if (
    buffer.length >= 16 &&
    buffer.subarray(0, 4).toString('latin1') === 'RIFF' &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    const chunk = buffer.subarray(12, 16).toString('latin1');
    const animated =
      chunk === 'VP8X' &&
      buffer.length > 20 &&
      (buffer[20] & WEBP_VP8X_ANIMATION_FLAG) !== 0;
    return sniffed('webp', animated);
  }
  return null;
}

export const FLOATING_WIDGET_UPLOAD_KINDS = ['static', 'animated'] as const;
export type FloatingWidgetUploadKind =
  (typeof FLOATING_WIDGET_UPLOAD_KINDS)[number];

export type FloatingWidgetUploadResolution =
  { ok: true; kind: FloatingWidgetUploadKind } | { ok: false; message: string };

const ANIMATED_MAX_KB = FLOATING_WIDGET_ANIMATED_MAX_BYTES / 1024;

/**
 * Which slot an upload fills, and whether it may. With no requested kind the
 * slot is inferred from the bytes (GIF or animated WebP → animated), so an
 * admin client that only posts the file still gets the right rules.
 */
export function resolveFloatingWidgetUpload(
  requested: FloatingWidgetUploadKind | undefined,
  image: SniffedFloatingWidgetImage,
  bytes: number,
): FloatingWidgetUploadResolution {
  const kind: FloatingWidgetUploadKind =
    requested ?? (image.animated ? 'animated' : 'static');

  if (kind === 'static') {
    return image.format !== 'gif' && !image.animated
      ? { ok: true, kind }
      : {
          ok: false,
          message:
            'The static image must be a PNG or a still WebP. Upload animated art as the animated image.',
        };
  }

  if (image.format !== 'gif' && image.format !== 'webp') {
    return {
      ok: false,
      message: 'The animated image must be a GIF or WebP.',
    };
  }
  if (bytes > FLOATING_WIDGET_ANIMATED_MAX_BYTES) {
    return {
      ok: false,
      message: `The animated image must be ${ANIMATED_MAX_KB} KB or smaller.`,
    };
  }
  return { ok: true, kind };
}
