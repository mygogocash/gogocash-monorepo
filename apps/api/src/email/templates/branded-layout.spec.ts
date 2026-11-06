import { createElement } from 'react';
import { renderEmailHtml } from './render';
import { BrandedLayout } from './branded-layout';
import type { BrandVariant, EmailLocale } from '../theme';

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
    expect(html).not.toContain('lang="en"');
    // The chrome itself is unchanged: English footer, default font.
    expect(html).toContain('Earn cash on every spend');
  });
});
