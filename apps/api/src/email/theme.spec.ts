import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emailTheme } from './theme';

/**
 * #5725 slice 4.1a: the greys the email chrome draws had no contrast check, so
 * the fine print (#7F7F7F, 4.00:1 on white) and the footer's grey (#989898,
 * 2.83:1 on its off-white) shipped under WCAG AA (4.5:1) with a green suite
 * (the email audit of 7 Nov 2026, section 3). These tests read the tokens and
 * the template sources, so a new grey cannot slip in the same way.
 */

/** WCAG 2.x relative luminance of a #RRGGBB colour. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two #RRGGBB colours (1 to 21). */
function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (a, b) => b - a,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

const c = emailTheme.color;
const AA = 4.5;
/**
 * The footer paints its own, slightly off-white, surface (email-footer.tsx
 * reads the same token; branded-layout.spec.ts finds the footer by it).
 */
const FOOTER = c.footer;

describe('email theme contrast (#5725 4.1a)', () => {
  it.each([
    ['ink on the card', c.ink, c.card],
    ['muted fine print on the card', c.muted, c.card],
    ['muted tagline on the footer', c.muted, FOOTER],
    ['soft footer line on the footer', c.soft, FOOTER],
    ['soft on the card', c.soft, c.card],
    ['soft link green on the footer', c.greenSoft, FOOTER],
    ['member tag: green on mint soft', c.green, c.mintSoft],
    ['admin tag: graphite on graphite soft', c.graphite, c.graphiteSoft],
  ])('%s reads at 4.5:1 or better', (_name, foreground, background) => {
    expect(contrast(foreground, background)).toBeGreaterThanOrEqual(AA);
  });

  it('keeps soft the lighter of the two greys, so the footer keeps its hierarchy', () => {
    expect(contrast(c.soft, FOOTER)).toBeLessThan(contrast(c.muted, FOOTER));
  });

  /**
   * R08 (owner call): white on the app mint stays, at 2.08:1. It is the one
   * pair under the floor on purpose, so this pins it rather than skipping it:
   * changing the mint or the white has to be a decision, not a side effect of
   * a contrast pass.
   */
  it('leaves the white-on-mint button as the owner has it (R08)', () => {
    expect(c.mint).toBe('#00CC99');
    expect(c.white).toBe('#FFFFFF');
    expect(contrast(c.white, c.mint)).toBeCloseTo(2.08, 2);
  });
});

/**
 * Every literal `color: '#rrggbb'` a template paints. A template that names a
 * hex instead of a token skips the checks above, so each literal is held to the
 * same floor on the two surfaces text sits on.
 */
describe('email templates paint no literal text colour under 4.5:1 (#5725 4.1a)', () => {
  const templates = join(__dirname, 'templates');
  const sources = readdirSync(templates)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => ({
      name,
      text: readFileSync(join(templates, name), 'utf8'),
    }));

  // One row per file and colour, so a literal used twice is one test.
  const literals = [
    ...new Map(
      sources.flatMap(({ name, text }) =>
        [...text.matchAll(/\bcolor:\s*['"](#[0-9A-Fa-f]{6})['"]/g)].map(
          (match) => [`${name} ${match[1]}`, { name, hex: match[1] }] as const,
        ),
      ),
    ).values(),
  ];

  it('reads every template source', () => {
    // A rename of the folder or of the style key must not turn the loop below
    // into a pass over nothing.
    expect(sources.length).toBeGreaterThanOrEqual(8);
    expect(literals.length).toBeGreaterThanOrEqual(1);
  });

  it.each(
    literals.map((literal) => [`${literal.name} ${literal.hex}`, literal]),
  )('%s reads at 4.5:1 on the card and on the footer', (_label, literal) => {
    const { hex } = literal as { name: string; hex: string };
    expect(contrast(hex, c.card)).toBeGreaterThanOrEqual(AA);
    expect(contrast(hex, FOOTER)).toBeGreaterThanOrEqual(AA);
  });
});
