import {
  classifyR2Bucket,
  resolveIsolationAttestation,
} from 'src/offer/isolation-attestation';
import { resolvePartnerArchiveConfig } from 'src/withdraw/cronjob/partner-archive-storage';

/**
 * #3110 review: one list of the public media bucket names, read by both checks
 * that refuse them. The list is replaced here with made-up names, so a check
 * that keeps its own copy of the real names fails this file.
 */
jest.mock('./media-buckets', () => ({
  MEDIA_BUCKETS: {
    production: 'pinned-media-production',
    staging: 'pinned-media-staging',
  },
}));

const PINNED = ['pinned-media-production', 'pinned-media-staging'];
const REAL = ['gogocash-catalog-production', 'gogocash-catalog-staging'];

/** A complete archive setting except the bucket. Obvious fakes only. */
const ARCHIVE_ENV: NodeJS.ProcessEnv = {
  PARTNER_ARCHIVE_R2_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
  PARTNER_ARCHIVE_R2_ACCESS_KEY_ID: 'AKIA-FAKE-ACCESS-KEY',
  PARTNER_ARCHIVE_R2_SECRET_ACCESS_KEY: 'fake-secret',
};

/** A Railway preview deployment, the only place the attestation answers. */
const PREVIEW_ENV: NodeJS.ProcessEnv = {
  RAILWAY_ENVIRONMENT_NAME: 'preview',
  RAILWAY_GIT_COMMIT_SHA: 'a'.repeat(40),
};

describe('MEDIA_BUCKETS (#3110 review)', () => {
  it('names the two public media buckets of knowledge/delivery/media-buckets.md', () => {
    const actual =
      jest.requireActual<typeof import('./media-buckets')>('./media-buckets');

    expect(actual.MEDIA_BUCKETS).toEqual({
      production: 'gogocash-catalog-production',
      staging: 'gogocash-catalog-staging',
    });
  });

  it('is the list the partner archive refuses, with no copy of the real names beside it', () => {
    for (const bucket of PINNED) {
      expect(
        resolvePartnerArchiveConfig({
          ...ARCHIVE_ENV,
          PARTNER_ARCHIVE_R2_BUCKET: bucket,
        }),
      ).toEqual({
        ok: false,
        reason: 'shared_bucket',
        names: ['PARTNER_ARCHIVE_R2_BUCKET'],
      });
    }
    for (const bucket of REAL) {
      expect(
        resolvePartnerArchiveConfig({
          ...ARCHIVE_ENV,
          PARTNER_ARCHIVE_R2_BUCKET: bucket,
        }).ok,
      ).toBe(true);
    }
  });

  it('is the list the preview isolation gate reads, with no copy of the real names beside it', () => {
    expect(classifyR2Bucket('pinned-media-production')).toBe('production');
    expect(classifyR2Bucket('pinned-media-staging')).toBe('staging');
    expect(
      resolveIsolationAttestation({
        ...PREVIEW_ENV,
        R2_BUCKET: 'pinned-media-production',
      }).isolation_gate.blocking_fields,
    ).toContain('r2.bucket');
    for (const bucket of REAL) {
      expect(classifyR2Bucket(bucket)).toBe('custom');
    }
  });
});
