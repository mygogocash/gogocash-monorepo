import { createElement } from 'react';
import { renderEmailHtml } from './render';
import { BrandedLayout } from './branded-layout';
import type { BrandVariant, EmailLocale } from '../theme';

const LOGO = 'https://cdn.example.test/gogocash-logo.png';

function renderLayout(
  props: { variant?: BrandVariant; locale?: EmailLocale; tag?: string } = {},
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
});
