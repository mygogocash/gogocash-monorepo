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

/** #rgb or #rrggbb as #rrggbb. */
function sixDigits(hex: string): string {
  return hex.length === 4
    ? `#${Array.from(hex.slice(1), (digit) => digit + digit).join('')}`
    : hex;
}

/** WCAG 2.x relative luminance of a #rgb or #rrggbb colour. */
function luminance(hex: string): number {
  const full = sixDigits(hex);
  const channels = [1, 3, 5].map((start) => {
    const value = parseInt(full.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two colours (1 to 21). */
function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort(
    (a, b) => b - a,
  );
  return (lighter + 0.05) / (darker + 0.05);
}

const c = emailTheme.color;
const AA = 4.5;

/**
 * The surfaces email text sits on: the card, the footer (its own, slightly
 * off-white, surface: email-footer.tsx reads the same token, and
 * branded-layout.spec.ts finds the footer by it), the member tag and the
 * highlight box (mint soft), and the admin tag and the problem report's box
 * (graphite soft).
 */
const SURFACES = {
  card: c.card,
  footer: c.footer,
  'mint soft': c.mintSoft,
  'graphite soft': c.graphiteSoft,
} as const;

/** Tokens a template may paint as text on any of the surfaces above. */
const TEXT_TOKENS = ['ink', 'muted', 'green', 'greenSoft', 'graphite'] as const;

/**
 * Tokens painted as text that are NOT held to the floor, each with its reason.
 * White on the mint (R08, owner call) and the mint half of the wordmark (a
 * logotype) are the two the owner keeps as they are.
 */
const EXEMPT_TEXT_TOKENS: Record<string, string> = {
  white: 'the button label on the mint (R08, owner call)',
  mint: 'the "Cash" half of the wordmark, a logotype (R08, owner call)',
};

const templates = join(__dirname, 'templates');
const sources = readdirSync(templates)
  .filter((name) => name.endsWith('.tsx'))
  .map((name) => ({
    name,
    text: readFileSync(join(templates, name), 'utf8'),
  }));

/** The template files whose source matches `pattern`. */
function templatesMatching(pattern: RegExp): string[] {
  return sources
    .filter(({ text }) => pattern.test(text))
    .map(({ name }) => name);
}

describe('email theme contrast (#5725 4.1a)', () => {
  it.each(
    TEXT_TOKENS.flatMap((token) =>
      Object.entries(SURFACES).map(
        ([surface, background]) => [token, surface, background] as const,
      ),
    ),
  )(
    '%s text on the %s surface reads at 4.5:1 or better',
    (token, _surface, background) => {
      expect(contrast(c[token], background)).toBeGreaterThanOrEqual(AA);
    },
  );

  /**
   * `soft` is the lighter grey for the footer's line. It clears the floor on
   * the card and on the footer, and only there: it does not on the two soft
   * chips, so the second test keeps it on the footer.
   */
  it.each([
    ['card', c.card],
    ['footer', c.footer],
  ])(
    'soft text on the %s surface reads at 4.5:1 or better',
    (_surface, background) => {
      expect(contrast(c.soft, background)).toBeGreaterThanOrEqual(AA);
    },
  );

  it('paints soft only in the footer, the one surface besides the card it was measured on', () => {
    expect(templatesMatching(/\bcolor:\s*c\.soft\b/)).toEqual([
      'email-footer.tsx',
    ]);
  });

  it('keeps soft the lighter of the two greys, so the footer keeps its hierarchy', () => {
    expect(contrast(c.soft, c.footer)).toBeLessThan(
      contrast(c.muted, c.footer),
    );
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

describe('email templates paint only text colours this file measures (#5725 4.1a)', () => {
  it('reads every template source', () => {
    // A rename of the folder must not turn the checks below into a pass over
    // nothing.
    expect(sources.length).toBeGreaterThanOrEqual(8);
  });

  /**
   * A token a template starts painting as text (`color: c.mintDark`) skips the
   * matrix above until someone adds it there, so an unknown token fails here.
   */
  it('measures every token a template paints as text, or names why it is exempt', () => {
    const used = new Set(
      sources.flatMap(({ text }) =>
        [...text.matchAll(/\bcolor:\s*c\.([A-Za-z]+)\b/g)].map(
          (match) => match[1],
        ),
      ),
    );
    const known = new Set<string>([
      ...TEXT_TOKENS,
      'soft',
      ...Object.keys(EXEMPT_TEXT_TOKENS),
    ]);
    expect([...used].filter((token) => !known.has(token))).toEqual([]);
    // A stale exemption would shelter the next use of that name.
    for (const token of Object.keys(EXEMPT_TEXT_TOKENS)) {
      expect(used.has(token)).toBe(true);
    }
  });

  /**
   * A template that names a hex instead of a token skips the matrix too, so
   * each literal is held to the same floor on every surface. A name or an
   * rgb() has no token and no measure at all, so none may appear.
   */
  describe('literal text colours', () => {
    const HEX = /#[0-9A-Fa-f]{3}(?:[0-9A-Fa-f]{3})?/;
    // One row per file and colour, so a literal used twice is one test.
    const hexLiterals = [
      ...new Map(
        sources.flatMap(({ name, text }) =>
          [
            ...text.matchAll(
              new RegExp(`\\bcolor:\\s*['"](${HEX.source})['"]`, 'g'),
            ),
          ].map(
            (match) =>
              [`${name} ${match[1]}`, { name, hex: match[1] }] as const,
          ),
        ),
      ).values(),
    ];

    it('finds the literals it is meant to hold to the floor', () => {
      expect(hexLiterals.length).toBeGreaterThanOrEqual(1);
    });

    it.each(
      hexLiterals.flatMap(({ name, hex }) =>
        Object.entries(SURFACES).map(
          ([surface, background]) =>
            [`${name} ${hex}`, surface, hex, background] as const,
        ),
      ),
    )(
      '%s on the %s surface reads at 4.5:1 or better',
      (_label, _surface, hex, background) => {
        expect(contrast(hex, background)).toBeGreaterThanOrEqual(AA);
      },
    );

    it('paints no text colour as a name, an rgb() or any other literal', () => {
      const others = sources.flatMap(({ name, text }) =>
        [
          ...text.matchAll(
            new RegExp(
              `\\bcolor:\\s*['"](?!${HEX.source}['"])([^'"]*)['"]`,
              'g',
            ),
          ),
        ].map((match) => `${name}: ${match[1]}`),
      );
      expect(others).toEqual([]);
    });
  });
});
