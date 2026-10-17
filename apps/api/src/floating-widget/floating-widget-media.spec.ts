import { FLOATING_WIDGET_ANIMATED_MAX_BYTES } from '@gogocash/contracts';

import {
  MEDIA_FOLDER,
  resolveMediaFolder,
} from 'src/media/media-folders.config';
import {
  buildMediaObjectKey,
  buildR2PublicUrl,
} from 'src/media/stored-media.util';

import {
  floatingWidgetUploadFolder,
  isFloatingWidgetMediaUrl,
  resolveFloatingWidgetMediaHost,
  resolveFloatingWidgetMediaOrigin,
  resolveFloatingWidgetUpload,
  sniffFloatingWidgetImage,
} from './floating-widget-media';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const GIF = Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1');
const GIF87 = Buffer.from('GIF87a\x01\x00\x01\x00', 'latin1');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

/** RIFF....WEBP + a first chunk. `flags` is the VP8X flag byte. */
function webp(firstChunk: 'VP8 ' | 'VP8L' | 'VP8X', flags = 0): Buffer {
  const header = Buffer.alloc(30, 0);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(22, 4);
  header.write('WEBP', 8, 'ascii');
  header.write(firstChunk, 12, 'ascii');
  header.writeUInt32LE(10, 16);
  header[20] = flags;
  return header;
}

describe('resolveFloatingWidgetMediaOrigin', () => {
  it('uses the https origin of R2_PUBLIC_BASE_URL', () => {
    expect(
      resolveFloatingWidgetMediaOrigin({
        R2_PUBLIC_BASE_URL: 'https://pub-abc.r2.dev/some/prefix/',
      }),
    ).toBe('https://pub-abc.r2.dev');
  });

  it('falls back to the GoGoCash media origin when unset, blank, non-https or unparsable', () => {
    for (const value of [undefined, '', '   ', 'http://x.test', 'nope']) {
      expect(
        resolveFloatingWidgetMediaOrigin({ R2_PUBLIC_BASE_URL: value }),
      ).toBe('https://media.gogocash.co');
    }
  });
});

describe('floatingWidgetUploadFolder', () => {
  it('stores still art under the floating-widget media folder (the StoredMediaService prefix)', () => {
    expect(floatingWidgetUploadFolder('static', {})).toBe(
      resolveMediaFolder(MEDIA_FOLDER.FLOATING_WIDGET, {}),
    );
    expect(floatingWidgetUploadFolder('static', {})).toBe('floating-widget');
  });

  it('stores animated art in its own folder, so a slot can be bound to its byte-checked upload path', () => {
    expect(floatingWidgetUploadFolder('animated', {})).toBe(
      'floating-widget-animated',
    );
  });

  it('follows the GCS_MEDIA_PREFIX_FLOATING_WIDGET override for both slots', () => {
    const env = { GCS_MEDIA_PREFIX_FLOATING_WIDGET: 'fw-prod' };
    expect(floatingWidgetUploadFolder('static', env)).toBe('fw-prod');
    expect(floatingWidgetUploadFolder('animated', env)).toBe(
      'fw-prod-animated',
    );
  });
});

describe('resolveFloatingWidgetMediaHost', () => {
  it('binds each slot to its own folder on the media origin', () => {
    expect(resolveFloatingWidgetMediaHost({})).toEqual({
      origin: 'https://media.gogocash.co',
      staticPathPrefix: '/floating-widget/',
      animatedPathPrefix: '/floating-widget-animated/',
    });
  });

  it('keeps the path of R2_PUBLIC_BASE_URL in front of the folder', () => {
    expect(
      resolveFloatingWidgetMediaHost({
        R2_PUBLIC_BASE_URL: 'https://pub-abc.r2.dev/some/prefix/',
      }),
    ).toEqual({
      origin: 'https://pub-abc.r2.dev',
      staticPathPrefix: '/some/prefix/floating-widget/',
      animatedPathPrefix: '/some/prefix/floating-widget-animated/',
    });
  });

  it('accepts exactly the URL the upload path produces, for each slot', () => {
    for (const base of [
      'https://media.gogocash.co',
      'https://pub-abc.r2.dev/some/prefix/',
    ]) {
      for (const override of [undefined, 'FW Prod']) {
        const env = {
          R2_PUBLIC_BASE_URL: base,
          GCS_MEDIA_PREFIX_FLOATING_WIDGET: override,
        };
        const host = resolveFloatingWidgetMediaHost(env);
        const url = (slot: 'static' | 'animated', name: string) =>
          buildR2PublicUrl(
            base,
            buildMediaObjectKey(floatingWidgetUploadFolder(slot, env), name),
          );
        const still = url('static', 'Promo Bubble.webp');
        const animated = url('animated', 'floating-widget-animated.gif');
        expect(isFloatingWidgetMediaUrl(still, host, 'static')).toBe(true);
        expect(isFloatingWidgetMediaUrl(animated, host, 'animated')).toBe(true);
        expect(isFloatingWidgetMediaUrl(still, host, 'animated')).toBe(false);
        expect(isFloatingWidgetMediaUrl(animated, host, 'static')).toBe(false);
      }
    }
  });
});

describe('isFloatingWidgetMediaUrl', () => {
  const origin = 'https://media.gogocash.co';
  const host = resolveFloatingWidgetMediaHost({});

  it('accepts an https URL in the slot folder on the media origin', () => {
    expect(
      isFloatingWidgetMediaUrl(
        'https://media.gogocash.co/floating-widget/1-bubble.webp',
        host,
        'static',
      ),
    ).toBe(true);
    expect(
      isFloatingWidgetMediaUrl(
        'https://media.gogocash.co/floating-widget-animated/1-floating-widget-animated.gif',
        host,
        'animated',
      ),
    ).toBe(true);
  });

  it('refuses any other folder on the media host, which never passed the widget byte checks', () => {
    for (const slot of ['static', 'animated'] as const) {
      for (const value of [
        `${origin}/app-open-popups/1-10mb-loop.gif`,
        `${origin}/banner-home/1-hero.webp`,
        `${origin}/brands/1-logo.png`,
        `${origin}/1-root.gif`,
      ]) {
        expect(isFloatingWidgetMediaUrl(value, host, slot)).toBe(false);
      }
    }
  });

  it('refuses animated art in the static slot and still art in the animated slot', () => {
    expect(
      isFloatingWidgetMediaUrl(
        `${origin}/floating-widget-animated/1-loop.gif`,
        host,
        'static',
      ),
    ).toBe(false);
    expect(
      isFloatingWidgetMediaUrl(
        `${origin}/floating-widget/1-bubble.webp`,
        host,
        'animated',
      ),
    ).toBe(false);
  });

  it('refuses nested, empty and encoded object names that escape the folder', () => {
    for (const value of [
      `${origin}/floating-widget/`,
      `${origin}/floating-widget/sub/1-a.png`,
      `${origin}/floating-widget/..%2Fapp-open-popups%2F1-a.gif`,
      `${origin}/floating-widget/%2e%2e/app-open-popups/1-a.gif`,
      `${origin}/floating-widget/../app-open-popups/1-a.gif`,
      `${origin}/floating-widget/1-a%20b.png`,
    ]) {
      expect(isFloatingWidgetMediaUrl(value, host, 'static')).toBe(false);
    }
  });

  it('rejects other hosts, look-alike hosts, http, credentials and non-strings', () => {
    const rejected: unknown[] = [
      'https://evil.example/floating-widget/a.webp',
      'https://media.gogocash.co.evil.example/a.webp',
      'https://evil.example/?https://media.gogocash.co/a.webp',
      'http://media.gogocash.co/a.webp',
      'https://user:pw@media.gogocash.co/a.webp',
      'https://media.gogocash.co:8443/a.webp',
      ' https://media.gogocash.co/a.webp',
      'javascript:alert(1)',
      '',
      null,
      undefined,
      42,
    ];
    for (const value of rejected) {
      expect(isFloatingWidgetMediaUrl(value, host, 'static')).toBe(false);
      expect(isFloatingWidgetMediaUrl(value, host, 'animated')).toBe(false);
    }
  });
});

describe('sniffFloatingWidgetImage', () => {
  it('recognises PNG, GIF87a/89a, and still vs animated WebP from the bytes', () => {
    expect(sniffFloatingWidgetImage(PNG)).toEqual({
      format: 'png',
      mimeType: 'image/png',
      extension: 'png',
      animated: false,
    });
    expect(sniffFloatingWidgetImage(GIF)).toEqual({
      format: 'gif',
      mimeType: 'image/gif',
      extension: 'gif',
      animated: true,
    });
    expect(sniffFloatingWidgetImage(GIF87)?.format).toBe('gif');
    expect(sniffFloatingWidgetImage(webp('VP8 '))).toEqual({
      format: 'webp',
      mimeType: 'image/webp',
      extension: 'webp',
      animated: false,
    });
    expect(sniffFloatingWidgetImage(webp('VP8L'))?.animated).toBe(false);
    // VP8X with only the alpha flag (0x10) is still a still image.
    expect(sniffFloatingWidgetImage(webp('VP8X', 0x10))?.animated).toBe(false);
    // VP8X animation flag (0x02).
    expect(sniffFloatingWidgetImage(webp('VP8X', 0x12))?.animated).toBe(true);
  });

  // An APNG carries an `acTL` chunk before its first `IDAT`. Without this
  // check it passed as a still PNG and could fill the static slot, which is
  // what Reduce Motion falls back to.
  it('treats a PNG with an acTL chunk before IDAT as animated (APNG), and refuses it in both slots', () => {
    const chunk = (type: string, data: number) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data);
      return Buffer.concat([
        length,
        Buffer.from(type, 'latin1'),
        Buffer.alloc(data),
        Buffer.alloc(4),
      ]);
    };
    const signature = PNG.subarray(0, 8);
    const apng = Buffer.concat([
      signature,
      chunk('IHDR', 13),
      chunk('acTL', 8),
      chunk('IDAT', 4),
      chunk('IEND', 0),
    ]);
    const still = Buffer.concat([
      signature,
      chunk('IHDR', 13),
      chunk('IDAT', 4),
      // acTL after the first IDAT is not an animation (APNG requires it before).
      chunk('acTL', 8),
      chunk('IEND', 0),
    ]);

    const sniffedApng = sniffFloatingWidgetImage(apng)!;
    expect(sniffedApng).toMatchObject({ format: 'png', animated: true });
    expect(sniffFloatingWidgetImage(still)).toMatchObject({
      format: 'png',
      animated: false,
    });
    expect(
      resolveFloatingWidgetUpload('static', sniffedApng, apng.length).ok,
    ).toBe(false);
    expect(
      resolveFloatingWidgetUpload('animated', sniffedApng, apng.length).ok,
    ).toBe(false);
    expect(
      resolveFloatingWidgetUpload(undefined, sniffedApng, apng.length).ok,
    ).toBe(false);
  });

  it('returns null for JPEG, SVG/HTML, truncated or empty buffers', () => {
    expect(sniffFloatingWidgetImage(JPEG)).toBeNull();
    expect(sniffFloatingWidgetImage(Buffer.from('<svg></svg>'))).toBeNull();
    expect(sniffFloatingWidgetImage(Buffer.from('RIFF1234WEB'))).toBeNull();
    expect(sniffFloatingWidgetImage(Buffer.alloc(0))).toBeNull();
    expect(sniffFloatingWidgetImage(undefined)).toBeNull();
  });
});

describe('resolveFloatingWidgetUpload', () => {
  const png = sniffFloatingWidgetImage(PNG)!;
  const gif = sniffFloatingWidgetImage(GIF)!;
  const stillWebp = sniffFloatingWidgetImage(webp('VP8 '))!;
  const animatedWebp = sniffFloatingWidgetImage(webp('VP8X', 0x02))!;

  it('infers the slot from the bytes when no kind is requested', () => {
    expect(resolveFloatingWidgetUpload(undefined, png, 10)).toEqual({
      ok: true,
      kind: 'static',
    });
    expect(resolveFloatingWidgetUpload(undefined, stillWebp, 10)).toEqual({
      ok: true,
      kind: 'static',
    });
    expect(resolveFloatingWidgetUpload(undefined, gif, 10)).toEqual({
      ok: true,
      kind: 'animated',
    });
    expect(resolveFloatingWidgetUpload(undefined, animatedWebp, 10)).toEqual({
      ok: true,
      kind: 'animated',
    });
  });

  it('keeps the static slot to still PNG or WebP', () => {
    expect(resolveFloatingWidgetUpload('static', png, 10).ok).toBe(true);
    expect(resolveFloatingWidgetUpload('static', stillWebp, 10).ok).toBe(true);
    expect(resolveFloatingWidgetUpload('static', gif, 10)).toEqual({
      ok: false,
      message: expect.stringMatching(/PNG or a still WebP/),
    });
    expect(resolveFloatingWidgetUpload('static', animatedWebp, 10).ok).toBe(
      false,
    );
  });

  it('keeps the animated slot to GIF or WebP of at most 300 KB', () => {
    expect(
      resolveFloatingWidgetUpload(
        'animated',
        gif,
        FLOATING_WIDGET_ANIMATED_MAX_BYTES,
      ),
    ).toEqual({ ok: true, kind: 'animated' });
    expect(resolveFloatingWidgetUpload('animated', stillWebp, 10).ok).toBe(
      true,
    );
    expect(
      resolveFloatingWidgetUpload(
        'animated',
        gif,
        FLOATING_WIDGET_ANIMATED_MAX_BYTES + 1,
      ),
    ).toEqual({ ok: false, message: expect.stringMatching(/300 KB/) });
    expect(resolveFloatingWidgetUpload('animated', png, 10)).toEqual({
      ok: false,
      message: expect.stringMatching(/GIF or WebP/),
    });
  });

  it('applies the 300 KB cap to an inferred animated upload too', () => {
    expect(
      resolveFloatingWidgetUpload(
        undefined,
        animatedWebp,
        FLOATING_WIDGET_ANIMATED_MAX_BYTES + 1,
      ),
    ).toEqual({ ok: false, message: expect.stringMatching(/300 KB/) });
  });
});
