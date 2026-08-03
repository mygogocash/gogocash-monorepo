import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BrandedEmailRenderer } from './branded-email.renderer';
import { EMAIL_LOGO_OBJECT_KEY, EMAIL_LOGO_SOURCE_PATH } from './logo-asset';

// apps/api/src/email -> repo root
const repoRoot = resolve(__dirname, '../../../..');

function renderWithLogo(logoUrl: string | undefined): Promise<string> {
  return new BrandedEmailRenderer({
    get: () => logoUrl,
  } as never).renderBetaInvite({
    locale: 'th',
    url: 'https://play.google.com/apps/testing/co.gogocash.app',
    appVersion: '0.3.2',
    userId: 'unit-test-user',
  });
}

// GH #1157: the emailed logo 404'd in production for every branded template
// because the object key in EMAIL_LOGO_URL was never published from anywhere.
describe('email logo asset', () => {
  it('ships the source asset the publisher uploads', () => {
    expect(existsSync(resolve(repoRoot, EMAIL_LOGO_SOURCE_PATH))).toBe(true);
  });

  it('keeps the publish script pointed at the same object key', () => {
    const script = readFileSync(
      resolve(repoRoot, 'scripts/publish-email-assets.mjs'),
      'utf8',
    );
    expect(script).toContain(EMAIL_LOGO_OBJECT_KEY);
    expect(script).toContain(EMAIL_LOGO_SOURCE_PATH);
  });

  it('renders an absolute https src when the URL is configured', async () => {
    const html = await renderWithLogo(
      'https://media.gogocash.co/email/logo.png',
    );
    expect(html).toContain('src="https://media.gogocash.co/email/logo.png"');
    expect(html).not.toContain('src=""');
  });

  it('falls back to the text wordmark instead of an empty src', async () => {
    for (const unset of [undefined, '']) {
      const html = await renderWithLogo(unset);
      expect(html).not.toContain('src=""');
      expect(html).toContain('GoGo');
      expect(html).toContain('Cash');
    }
  });
});
