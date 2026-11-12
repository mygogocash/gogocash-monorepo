import { createElement } from 'react';
import { renderEmailHtml } from './render';
import { BrandedLayout } from './branded-layout';
import { emailTheme, type BrandVariant, type EmailLocale } from '../theme';

const LOGO = 'https://cdn.example.test/gogocash-logo.png';

/** The `lang` attribute on the root `<html>` element. */
function documentLang(html: string): string | undefined {
  return /<html\b[^>]*\blang="([^"]*)"/.exec(html)?.[1];
}

function renderLayout(
  props: {
    variant?: BrandVariant;
    locale?: EmailLocale;
    lang?: 'en' | 'th' | 'vi';
    tag?: string;
  } = {},
): Promise<string> {
  return renderEmailHtml(
    createElement(BrandedLayout, {
      logoUrl: LOGO,
      previewText: 'Preview text',
      children: 'Body content here',
      ...props,
    }),
  );
}

describe('BrandedLayout', () => {
  it('renders a complete, email-safe branded shell (member, en)', async () => {
    const html = await renderLayout();
    expect(html.startsWith('<')).toBe(true);
    expect(html).toContain('<!DOCTYPE');
    expect(html).toContain('<table'); // table-based, Outlook-safe
    expect(html).toContain(LOGO); // hosted logo is rendered
    expect(html).toContain('#00B14F'); // member masthead identity green (react serializes verbatim)
    expect(html).toContain('Earn cash on every spend');
    expect(html).toContain('Body content here');
  });

  it('uses the graphite identity and ADMIN mark for the admin variant', async () => {
    const html = await renderLayout({ variant: 'admin', tag: 'Admin' });
    expect(html).toContain('#33474F'); // graphite masthead
    expect(html).toContain('ADMIN');
    expect(html).not.toContain('#00B14F'); // no member identity green on admin mail
  });

  it('renders Thai footer copy for the th locale', async () => {
    const html = await renderLayout({ locale: 'th' });
    expect(html).toContain('รับเงินคืนทุกการใช้จ่าย');
  });

  it('shows the header context tag when provided', async () => {
    const html = await renderLayout({ tag: 'Verify' });
    expect(html).toContain('Verify');
  });

  /**
   * #5722 slice 1.1: the document language is the language the BODY is in.
   * The chrome (footer, font) only exists in en and th, so a Vietnamese email
   * borrows the English chrome, and it used to declare lang="en" too, which
   * makes a screen reader read Vietnamese words with English rules.
   */
  it('declares the chrome locale as the document language when no body language is given', async () => {
    expect(documentLang(await renderLayout())).toBe('en');
    expect(documentLang(await renderLayout({ locale: 'th' }))).toBe('th');
  });

  it('declares the body language when it differs from the chrome (vi body on en chrome)', async () => {
    const html = await renderLayout({ locale: 'en', lang: 'vi' });
    expect(documentLang(html)).toBe('vi');
    // The chrome itself is unchanged: English footer, default font.
    expect(html).toContain('Earn cash on every spend');
  });

  /**
   * #5722 review round 1 (L4): in a Vietnamese document the borrowed English
   * footer carries its own language mark, so a screen reader reads the body
   * with Vietnamese rules and the footer with English ones.
   */
  it('marks the footer with the chrome language when the body is in another language', async () => {
    const html = await renderLayout({ locale: 'en', lang: 'vi' });
    expect(footerLang(html)).toBe('en');
    expect(langMarks(html)).toEqual(['vi', 'en']);
  });

  it('adds no footer language mark when the body and the chrome share a language', async () => {
    for (const props of [
      {},
      { locale: 'th' as const },
      { locale: 'en' as const, lang: 'en' as const },
    ]) {
      const html = await renderLayout(props);
      expect(footerLang(html)).toBeUndefined();
      expect(langMarks(html)).toHaveLength(1);
    }
  });

  /**
   * #5725 slice 4.1a (email audit, section 3): the shell declared no colour
   * scheme, so a mail app that auto-inverts was free to recolour the mint, the
   * greens and the grey card. The shell is drawn in light only; saying so is
   * the whole change (no dark styles exist to offer). The test pins what the
   * HTML says; which mail apps honour it is for the screenshot pass to confirm.
   */
  it('declares light as the only color scheme in both metas', async () => {
    for (const props of [
      {},
      { locale: 'th' as const },
      { variant: 'admin' as const },
    ]) {
      const html = await renderLayout(props);
      expect(metaContent(html, 'color-scheme')).toBe('light');
      expect(metaContent(html, 'supported-color-schemes')).toBe('light');
    }
  });

  it('draws the header tag at 11px or larger, for both variants', async () => {
    for (const variant of ['member', 'admin'] as const) {
      const html = await renderLayout({ variant, tag: 'Verify' });
      expect(tagFontSizePx(html, 'Verify')).toBeGreaterThanOrEqual(11);
    }
  });

  it('draws the footer separators in the soft grey token, not a lighter hard-coded one', async () => {
    for (const variant of ['member', 'admin'] as const) {
      const html = await renderLayout({ variant });
      const separators = [
        ...html.matchAll(/<span\b[^>]*\bstyle="([^"]*)"[^>]*>·<\/span>/g),
      ];
      expect(separators).toHaveLength(2);
      for (const [, style] of separators) {
        expect(style).toContain(`color:${emailTheme.color.soft}`);
      }
    }
  });
});

/** The `content` of the `<meta name="...">` tag, or undefined when there is none. */
function metaContent(html: string, name: string): string | undefined {
  const tag = new RegExp(`<meta\\b[^>]*\\bname="${name}"[^>]*>`).exec(
    html,
  )?.[0];
  return tag === undefined ? undefined : /\bcontent="([^"]*)"/.exec(tag)?.[1];
}

/** The `font-size` in px of the element whose only text is `text`. */
function tagFontSizePx(html: string, text: string): number {
  const style = new RegExp(
    `<p\\b[^>]*\\bstyle="([^"]*)"[^>]*>${text}</p>`,
  ).exec(html)?.[1];
  if (style === undefined) throw new Error(`no <p> holds exactly "${text}"`);
  const size = /font-size:\s*(\d+(?:\.\d+)?)px/.exec(style)?.[1];
  if (size === undefined) throw new Error('the tag has no font-size in px');
  return Number(size);
}

/** Every `lang` attribute in the document, in order. */
function langMarks(html: string): string[] {
  return [...html.matchAll(/\blang="([^"]*)"/g)].map((match) => match[1]);
}

/** The `lang` on the footer's own table (the one with the footer background). */
function footerLang(html: string): string | undefined {
  const footer = new RegExp(
    `<table\\b[^>]*${emailTheme.color.footer}[^>]*>`,
  ).exec(html);
  expect(footer).not.toBeNull();
  return /\blang="([^"]*)"/.exec(footer?.[0] ?? '')?.[1];
}
