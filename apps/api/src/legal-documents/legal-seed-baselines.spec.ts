import { readFileSync } from 'node:fs';
import path from 'node:path';
import { currentCookieNoticeMarkdown } from '../../../app/src/legal/currentCookieNoticeMarkdown';
import { currentPrivacyNoticeMarkdown } from '../../../app/src/legal/currentPrivacyNoticeMarkdown';
import { currentTermsOfServiceMarkdown } from '../../../app/src/legal/currentTermsOfServiceMarkdown';
import * as baselineHashes from './legal-baseline-hashes';
import {
  assertLegalMarkdown,
  legalContentSha256,
} from './legal-document.service';

/**
 * `scripts/seed-legal-documents.ts` refuses to run when a pinned hash no longer
 * matches the bundled notice. That is the right behaviour — but until this spec
 * existed the mismatch only surfaced at seed time on a fresh environment: on
 * 2026-09-13 the seed still pinned Privacy 3.1 while the app had bundled 3.2
 * since #2231, so every Terms-guarded route on a fresh database answered 503.
 *
 * The seed runs `main()` on import, so it cannot be imported here; this reads
 * its source and checks every pin against the bundle the way CI would have
 * caught the drift: version ↔ hash constant ↔ bundled bytes ↔ effective date.
 */
const SEED_SOURCE = readFileSync(
  path.resolve(__dirname, '../../scripts/seed-legal-documents.ts'),
  'utf8',
);

type SeedBaseline = {
  slug: string;
  type: string;
  version: string;
  hashConstant: string;
  dateConstant: string;
};

function parseBaselines(source: string): SeedBaseline[] {
  const blocks =
    source.match(/slug: '[^']+',[\s\S]*?markdown: canonical\([^)]*\),/g) ?? [];
  return blocks.map((block) => {
    const pick = (pattern: RegExp): string => {
      const match = block.match(pattern);
      if (!match) {
        throw new Error(
          `seed baseline is missing ${pattern}: ${block.slice(0, 80)}`,
        );
      }
      return match[1];
    };
    return {
      slug: pick(/slug: '([^']+)'/),
      type: pick(/type: '([^']+)'/),
      version: pick(/version: '([^']+)'/),
      hashConstant: pick(/expectedSha256: (\w+)/),
      dateConstant: pick(/effectiveAt: (\w+)/),
    };
  });
}

function parseDateConstants(source: string): Record<string, Date> {
  const dates: Record<string, Date> = {};
  for (const match of source.matchAll(
    /const (\w+) = new Date\('([^']+)'\);/g,
  )) {
    dates[match[1]] = new Date(match[2]);
  }
  return dates;
}

const BUNDLED_MARKDOWN: Record<string, string> = {
  'terms-of-service': currentTermsOfServiceMarkdown,
  'privacy-notice': currentPrivacyNoticeMarkdown,
  'cookie-notice': currentCookieNoticeMarkdown,
};

const HASH_PREFIX: Record<string, string> = {
  terms_of_service: 'TERMS',
  privacy_notice: 'PRIVACY',
  general: 'COOKIE',
};

/** The notices print their effective date as "5 September 2026", Bangkok-local. */
const bangkokLongDate = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Bangkok',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

describe('legal baseline seed pins', () => {
  const baselines = parseBaselines(SEED_SOURCE);
  const dates = parseDateConstants(SEED_SOURCE);

  it('covers the three bundled notices', () => {
    expect(baselines.map((baseline) => baseline.slug).sort()).toEqual([
      'cookie-notice',
      'privacy-notice',
      'terms-of-service',
    ]);
  });

  it.each(baselines)(
    '$slug: the pinned version, hash and effective date all describe the bundled notice',
    (baseline) => {
      const markdown = BUNDLED_MARKDOWN[baseline.slug];
      expect(markdown).toBeDefined();

      // `version: '3.2'` must sit next to PRIVACY_3_2_CONTENT_SHA256 — the
      // exact pairing that drifted.
      expect(baseline.hashConstant).toBe(
        `${HASH_PREFIX[baseline.type]}_${baseline.version.replace('.', '_')}_CONTENT_SHA256`,
      );
      const pinnedHash = (baselineHashes as Record<string, unknown>)[
        baseline.hashConstant
      ];
      expect(legalContentSha256(markdown)).toBe(pinnedHash);

      if (baseline.type !== 'general') {
        expect(() =>
          assertLegalMarkdown(markdown, {
            type: baseline.type as 'terms_of_service' | 'privacy_notice',
            version: baseline.version,
          }),
        ).not.toThrow();
      }

      const effectiveAt = dates[baseline.dateConstant];
      expect(effectiveAt).toBeInstanceOf(Date);
      expect(markdown).toContain(
        `**Effective Date:** ${bangkokLongDate.format(effectiveAt)}`,
      );
    },
  );
});
