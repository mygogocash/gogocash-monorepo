const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/**
 * Code points a card never carries: C0 controls other than tab, newline and
 * carriage return, DEL, the C1 range, the two noncharacters XML forbids, and
 * lone surrogates (iterating a string by code point yields an unpaired
 * surrogate on its own). XML 1.0 rejects most of these outright, and one stray
 * control character in a shop name would make librsvg refuse the whole SVG
 * and blank the card.
 *
 * A code-point test rather than a regex character class, which trips
 * `no-control-regex` (same trade as `point/admin-point-grant.ts`).
 */
function isDroppedCodePoint(code: number): boolean {
  if (code === 0x09 || code === 0x0a || code === 0x0d) return false;
  if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  if (code === 0xfffe || code === 0xffff) return true;
  return code >= 0xd800 && code <= 0xdfff;
}

/**
 * Escape a value for HTML text, an HTML attribute, or SVG/XML text. Every
 * value a share page or share image interpolates goes through here, operator
 * text and URLs alike: a quest description or shop name is typed by a person,
 * and the page is served on a first-party origin.
 */
export function escapeMarkup(value: unknown): string {
  let out = '';
  for (const char of String(value ?? '')) {
    if (isDroppedCodePoint(char.codePointAt(0) ?? 0)) continue;
    out += ENTITIES[char] ?? char;
  }
  return out;
}
