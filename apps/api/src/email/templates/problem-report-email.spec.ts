import { ConfigService } from '@nestjs/config';

import { BrandedEmailRenderer } from '../branded-email.renderer';

/**
 * #5710 E7: the "Problem report" email. The report is text, so every
 * character of it is escaped; the facts beside it come from values the API
 * checked by shape; nobody is named; the shell is the graphite admin one.
 */
const LOGO = 'https://cdn.example.test/gogocash-logo.png';
const renderer = new BrandedEmailRenderer({
  get: (key: string) => (key === 'env.EMAIL_LOGO_URL' ? LOGO : undefined),
} as unknown as ConfigService);

const REPORT = [
  '## GoGoCash admin problem report',
  '',
  '- Words shown: Someone changed it.',
  '- Page: /brands/:id',
].join('\n');

function render(
  overrides: Partial<{
    report: string;
    route: string;
    errorCode: string | null;
    requestId: string | null;
    hasScreenshot: boolean;
  }> = {},
) {
  return renderer.renderProblemReport({
    report: REPORT,
    route: '/brands/:id',
    errorCode: 'OFFER_CHANGED',
    requestId: '0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10',
    hasScreenshot: false,
    ...overrides,
  });
}

const imageTags = (html: string) => (html.match(/<img\b/g) ?? []).length;

describe('ProblemReportEmail', () => {
  it('renders the branded admin shell with the facts and the report', async () => {
    const html = await render();

    expect(html).toContain('<!DOCTYPE');
    expect(html).toContain(LOGO);
    expect(html).toContain('#33474F'); // graphite admin masthead
    expect(html).toContain('Problem report');
    expect(html).toContain('0b1f4d1e-6f0a-4a63-9a48-3f1d2c9a7b10');
    expect(html).toContain('OFFER_CHANGED');
    expect(html).toContain('/brands/:id');
    expect(html).toContain('Someone changed it.');
    expect(html).toContain('white-space:pre-wrap');
  });

  it('says there is no reference or error code instead of leaving a gap', async () => {
    const html = await render({ errorCode: null, requestId: null });

    expect(html).toContain('Reference');
    expect(html).toContain('None');
    expect(html).not.toContain('OFFER_CHANGED');
  });

  it('escapes the report: markup in it is shown, never run', async () => {
    const html = await render({
      report: '<script>alert(1)</script><img src=x onerror=alert(2)>',
    });

    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });

  it('names no reporter and no address: Platform activity says who sent it', async () => {
    const html = await render();

    expect(html).toContain('Platform activity says who');
    expect(html).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
  });

  // #5710 E4: the screenshot is a file on the email, never part of its body.
  describe('with a masked screenshot (#5710 E4)', () => {
    it('says a masked screenshot is attached, and only then', async () => {
      const withShot = await render({ hasScreenshot: true });
      const without = await render({ hasScreenshot: false });

      expect(withShot).toContain('A masked screenshot is attached');
      expect(withShot).toContain('personal data');
      expect(without).not.toContain('masked screenshot');
    });

    it('does not call the picture safe: the API cannot check it, so it is personal data', async () => {
      // Review of #6098, IR-4: the masking ran in the admin's browser.
      const withShot = await render({ hasScreenshot: true });

      expect(withShot).toContain('the API cannot check the picture');
      expect(withShot).toContain('treat it as personal data');
      expect(withShot).toContain('Names a page does not mark can still show');
    });

    it('draws no picture: no data URL, no cid link, and no more images than the logo', async () => {
      const withShot = await render({ hasScreenshot: true });
      const without = await render({ hasScreenshot: false });

      expect(withShot).not.toContain('data:image');
      expect(withShot).not.toContain('cid:');
      expect(imageTags(withShot)).toBe(imageTags(without));
    });
  });
});
