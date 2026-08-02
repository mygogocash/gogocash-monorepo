import { currentPrivacyNoticeMarkdown } from '../../../app/src/legal/currentPrivacyNoticeMarkdown';
import { currentTermsOfServiceMarkdown } from '../../../app/src/legal/currentTermsOfServiceMarkdown';
import {
  PRIVACY_3_1_CONTENT_SHA256,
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
  });
});
