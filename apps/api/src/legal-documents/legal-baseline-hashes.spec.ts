import { currentCookieNoticeMarkdown } from '../../../app/src/legal/currentCookieNoticeMarkdown';
import {
  currentPrivacyNoticeMarkdown,
  privacyNotice32Markdown,
} from '../../../app/src/legal/currentPrivacyNoticeMarkdown';
import { currentTermsOfServiceMarkdown } from '../../../app/src/legal/currentTermsOfServiceMarkdown';
import {
  COOKIE_1_0_CONTENT_SHA256,
  PRIVACY_3_1_CONTENT_SHA256,
  PRIVACY_3_2_CONTENT_SHA256,
  TERMS_2_2_CONTENT_SHA256,
} from './legal-baseline-hashes';
import {
  assertLegalMarkdown,
  legalContentSha256,
} from './legal-document.service';

describe('pinned legal baseline hashes', () => {
  it('fails if generated Terms or Privacy source bytes drift', () => {
    expect(legalContentSha256(currentTermsOfServiceMarkdown)).toBe(
      TERMS_2_2_CONTENT_SHA256,
    );
    expect(legalContentSha256(currentPrivacyNoticeMarkdown)).toBe(
      PRIVACY_3_1_CONTENT_SHA256,
    );
    expect(legalContentSha256(privacyNotice32Markdown)).toBe(
      PRIVACY_3_2_CONTENT_SHA256,
    );
    expect(() =>
      assertLegalMarkdown(currentTermsOfServiceMarkdown, {
        type: 'terms_of_service',
        version: '2.2',
      }),
    ).not.toThrow();
    expect(() =>
      assertLegalMarkdown(currentPrivacyNoticeMarkdown, {
        type: 'privacy_notice',
        version: '3.1',
      }),
    ).not.toThrow();
    expect(() =>
      assertLegalMarkdown(privacyNotice32Markdown, {
        type: 'privacy_notice',
        version: '3.2',
      }),
    ).not.toThrow();
  });

  it('fails if the seeded Cookies Notice draft drifts or fails publish validation (#1877)', () => {
    // The web consent banner links /legal/cookie-notice, so this document must
    // stay byte-pinned to the reviewed baseline exactly like Terms and Privacy.
    expect(legalContentSha256(currentCookieNoticeMarkdown)).toBe(
      COOKIE_1_0_CONTENT_SHA256,
    );
    // Publish-gate parity: a `general` revision must survive the same
    // assertPublishableSnapshot markdown check an admin-published one does
    // (bilingual scripts, version markers, safe constructs, absolute links).
    expect(() =>
      assertLegalMarkdown(currentCookieNoticeMarkdown, {
        type: 'general',
        version: '1.0',
      }),
    ).not.toThrow();
  });
});
