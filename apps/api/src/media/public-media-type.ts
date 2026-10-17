/**
 * HTTP metadata for a PUBLIC object, derived from its bytes.
 *
 * media.gogocash.co serves public objects with the stored Content-Type, so a
 * client-declared mimetype decided how the browser treated the file — an
 * upload declared `text/html` (or an SVG carrying script) rendered as a page
 * on a first-party subdomain. Recognised raster images keep their real type;
 * SVG stays `image/svg+xml` (it still renders in `<img>`, where script never
 * runs) but downloads on direct navigation; anything else is stored inert.
 */
export type PublicObjectHttpMetadata = {
  contentType: string;
  contentDisposition?: 'attachment';
};

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function startsWith(buffer: Buffer, prefix: Buffer | string): boolean {
  const bytes =
    typeof prefix === 'string' ? Buffer.from(prefix, 'latin1') : prefix;
  return (
    buffer.length >= bytes.length &&
    buffer.subarray(0, bytes.length).equals(bytes)
  );
}

function isSvg(buffer: Buffer): boolean {
  const head = buffer
    .subarray(0, 1024)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  return (
    head.startsWith('<svg') ||
    ((head.startsWith('<?xml') || head.startsWith('<!--')) &&
      head.includes('<svg'))
  );
}

export function publicObjectHttpMetadata(
  buffer: Buffer,
): PublicObjectHttpMetadata {
  if (startsWith(buffer, PNG)) return { contentType: 'image/png' };
  if (startsWith(buffer, Buffer.from([0xff, 0xd8, 0xff]))) {
    return { contentType: 'image/jpeg' };
  }
  if (startsWith(buffer, 'GIF87a') || startsWith(buffer, 'GIF89a')) {
    return { contentType: 'image/gif' };
  }
  if (
    startsWith(buffer, 'RIFF') &&
    buffer.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return { contentType: 'image/webp' };
  }
  if (buffer.subarray(4, 8).toString('latin1') === 'ftyp') {
    const brand = buffer.subarray(8, 12).toString('latin1');
    if (brand === 'avif' || brand === 'avis')
      return { contentType: 'image/avif' };
  }
  if (isSvg(buffer)) {
    return { contentType: 'image/svg+xml', contentDisposition: 'attachment' };
  }
  return {
    contentType: 'application/octet-stream',
    contentDisposition: 'attachment',
  };
}
