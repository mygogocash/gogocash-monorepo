import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Types } from 'mongoose';

import {
  accountLinkObjectId,
  parseConsentLinkBackfillOptions,
  planConsentLinkBackfill,
  type StoredConsentRow,
} from '../../scripts/backfill-consent-link-gap';

/**
 * #1944. The planner is pure so every decision is pinned here without Mongo.
 * Identifiers below are synthetic — never production consent or user ids.
 */

const id = (suffix: string) => `aaaabbbbccccddddeeee${suffix}`;

const decision = (
  suffix: string,
  consentId: unknown,
  userId: unknown,
): StoredConsentRow => ({
  _id: id(suffix),
  consentId,
  userId,
  method: 'banner',
});

const link = (
  suffix: string,
  consentId: string,
  userId: string,
): StoredConsentRow => ({
  _id: id(suffix),
  consentId,
  userId,
  method: 'ACCOUNT_LINK',
});

describe('parseConsentLinkBackfillOptions', () => {
  it('defaults to a dry run — this script writes consent identity rows', () => {
    expect(parseConsentLinkBackfillOptions([]).apply).toBe(false);
  });

  it('applies only when asked, and --dry-run beats --apply', () => {
    expect(parseConsentLinkBackfillOptions(['--apply']).apply).toBe(true);
    expect(
      parseConsentLinkBackfillOptions(['--apply', '--dry-run']).apply,
    ).toBe(false);
  });
});

describe('planConsentLinkBackfill', () => {
  it('links a decision that already carries both ids and has no ACCOUNT_LINK', () => {
    const userId = id('0001');
    const plan = planConsentLinkBackfill([
      decision('d001', 'install-abc', userId),
    ]);

    expect(plan.scanned).toBe(1);
    expect(plan.anonymousDecisions).toBe(0);
    expect(plan.entries).toEqual([
      { ref: `...${id('d001').slice(-6)}`, action: 'link' },
    ]);
    expect(plan.pairs).toEqual([{ consentId: 'install-abc', userId }]);
  });

  it('skips an already-linked pair — the upsert is idempotent, not a rewrite', () => {
    const userId = id('0002');
    const plan = planConsentLinkBackfill([
      decision('d002', 'install-abc', userId),
      link('l002', 'install-abc', userId),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('d002').slice(-6)}`, action: 'skip_already_linked' },
    ]);
    expect(plan.pairs).toEqual([]);
  });

  it('does not invent a consentId for an anonymous decision', () => {
    const plan = planConsentLinkBackfill([
      decision('d003', 'install-abc', null),
      decision('d004', 'install-def', undefined),
    ]);

    expect(plan.anonymousDecisions).toBe(2);
    expect(plan.entries).toEqual([]);
    expect(plan.pairs).toEqual([]);
  });

  it('links only the first decision for the same (consentId, userId) pair', () => {
    const userId = id('0005');
    const plan = planConsentLinkBackfill([
      decision('d005', 'install-abc', userId),
      decision('d006', 'install-abc', userId),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('d005').slice(-6)}`, action: 'link' },
      { ref: `...${id('d006').slice(-6)}`, action: 'skip_already_linked' },
    ]);
    expect(plan.pairs).toHaveLength(1);
  });

  it('lets one user link two distinct installs', () => {
    const userId = id('0007');
    const plan = planConsentLinkBackfill([
      decision('d007', 'install-a', userId),
      decision('d008', 'install-b', userId),
    ]);

    expect(plan.entries.map((entry) => entry.action)).toEqual(['link', 'link']);
    expect(plan.pairs).toHaveLength(2);
  });

  it('ignores ACCOUNT_LINK rows as candidates — they are identity, not decisions', () => {
    const userId = id('0009');
    const plan = planConsentLinkBackfill([link('l009', 'install-abc', userId)]);

    expect(plan.scanned).toBe(0);
    expect(plan.entries).toEqual([]);
  });

  it('skips a blank or oversized consentId rather than writing it', () => {
    const userId = id('0010');
    const plan = planConsentLinkBackfill([
      decision('d010', '  ', userId),
      decision('d011', 'c'.repeat(201), userId),
      decision('d012', 12345, userId),
    ]);

    expect(plan.entries.map((entry) => entry.action)).toEqual([
      'skip_invalid',
      'skip_invalid',
      'skip_invalid',
    ]);
    expect(plan.pairs).toEqual([]);
  });

  it('skips a userId that is not a 24-hex ObjectId', () => {
    const plan = planConsentLinkBackfill([
      decision('d013', 'install-abc', 'not-an-objectid'),
    ]);

    expect(plan.entries).toEqual([
      { ref: `...${id('d013').slice(-6)}`, action: 'skip_invalid' },
    ]);
  });
});

describe('accountLinkObjectId', () => {
  it('is deterministic for the same exact tuple and changes when either side changes', () => {
    const userId = id('0014');
    const first = accountLinkObjectId('install-abc', userId);
    const second = accountLinkObjectId('install-abc', userId);
    expect(first.toHexString()).toBe(second.toHexString());
    expect(accountLinkObjectId('install-xyz', userId).toHexString()).not.toBe(
      first.toHexString(),
    );
    expect(
      accountLinkObjectId('install-abc', id('0015')).toHexString(),
    ).not.toBe(first.toHexString());
    expect(Types.ObjectId.isValid(first)).toBe(true);
  });

  it('canonicalizes ObjectId casing before hashing so a login cannot mint a twin', () => {
    const userId = id('0016');
    expect(accountLinkObjectId('install-abc', userId).toHexString()).toBe(
      accountLinkObjectId('install-abc', userId.toUpperCase()).toHexString(),
    );
  });
});

describe('backfill:consent-link-gap CLI', () => {
  it('refuses to start without MONGO_URI', () => {
    const env = { ...process.env };
    delete env.MONGO_URI;
    const result = spawnSync(
      process.execPath,
      [
        '-r',
        './scripts/register-swc-runtime.cjs',
        'scripts/backfill-consent-link-gap.ts',
      ],
      {
        cwd: path.resolve(__dirname, '../..'),
        env,
        encoding: 'utf8',
      },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('MONGO_URI is required.');
  });
});
