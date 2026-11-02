import { Types } from 'mongoose';

import {
  classifyQuarantineEvidence,
  collectionQuarantineEvidenceLookups,
  maskQuarantineRef,
  readQuarantineEvidence,
  resolveQuarantineUserId,
  type QuarantineEvidenceCollection,
} from './quarantine-evidence';

const USER = 'aaaaaaaaaaaaaaaaaaaaaaaa';

function collection(
  rows: Record<string, unknown>[],
): QuarantineEvidenceCollection & { filters: unknown[] } {
  const filters: unknown[] = [];
  return {
    filters,
    find(filter: Record<string, unknown>) {
      filters.push(filter);
      const matches = rows.filter((row) => matchesFilter(row, filter));
      return { toArray: async () => matches };
    },
  };
}

function matchesFilter(
  row: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  if (Array.isArray(filter.$or)) {
    return (filter.$or as Record<string, unknown>[]).some((clause) =>
      matchesFilter(row, clause),
    );
  }
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition && typeof condition === 'object' && '$in' in condition) {
      return (condition as { $in: unknown[] }).$in.some(
        (candidate) => String(candidate) === String(value),
      );
    }
    return String(condition) === String(value);
  });
}

describe('quarantine evidence (shared by the review script and the admin screen)', () => {
  const offers = collection([
    { offer_id: 10, brand_id: 'brand-a' },
    { offer_id: 11, brand_id: 'brand-a' },
    { offer_id: 20, brand_id: 'brand-b' },
  ]);

  function lookups(deeplinks: Record<string, unknown>[]) {
    return collectionQuarantineEvidenceLookups({
      deeplinks: collection(deeplinks),
      offers,
    });
  }

  it('resolves the member from user_id, then from the aff_sub1 tag', () => {
    expect(resolveQuarantineUserId({ user_id: USER })).toBe(USER);
    expect(resolveQuarantineUserId({ aff_sub1: `user_id:${USER}` })).toBe(USER);
    expect(resolveQuarantineUserId({ aff_sub1: 'nothing' })).toBeNull();
  });

  it('masks refs to the last six characters', () => {
    expect(maskQuarantineRef('0123456789abcdef')).toBe('...abcdef');
    expect(maskQuarantineRef('abc')).toBe('abc');
  });

  it('buckets a row with no member as no_user', async () => {
    await expect(
      classifyQuarantineEvidence({ offer_id: 10 }, lookups([])),
    ).resolves.toBe('no_user');
  });

  it('buckets a member with no click-out as no_deeplink', async () => {
    await expect(
      classifyQuarantineEvidence({ offer_id: 10, user_id: USER }, lookups([])),
    ).resolves.toBe('no_deeplink');
  });

  it('buckets a click for this offer as same_offer, matching ObjectId owners too', async () => {
    await expect(
      classifyQuarantineEvidence(
        { offer_id: 10, user_id: USER },
        lookups([{ user_id: new Types.ObjectId(USER), offer_id: 10 }]),
      ),
    ).resolves.toBe('same_offer');
    await expect(
      classifyQuarantineEvidence(
        { offer_id: 10, aff_sub1: `user_id:${USER}` },
        lookups([{ owner_id: USER, offer_id: 10 }]),
      ),
    ).resolves.toBe('same_offer');
  });

  it('buckets a sibling-offer click as same_brand_other_offer', async () => {
    await expect(
      classifyQuarantineEvidence(
        { offer_id: 10, user_id: USER },
        lookups([{ user_id: USER, offer_id: 11 }]),
      ),
    ).resolves.toBe('same_brand_other_offer');
  });

  it('buckets clicks to other brands only as other_brand_only', async () => {
    await expect(
      classifyQuarantineEvidence(
        { offer_id: 10, user_id: USER },
        lookups([{ user_id: USER, offer_id: 20 }]),
      ),
    ).resolves.toBe('other_brand_only');
  });

  it('counts the clicks on this offer and on every other offer, one per click_date entry, a link with none counting once (#5185)', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 9, day));
    await expect(
      readQuarantineEvidence(
        { offer_id: 10, user_id: USER },
        lookups([
          { user_id: USER, offer_id: 10, click_date: [at(1), at(2)] },
          { user_id: USER, offer_id: 20, click_date: [at(3), at(4), at(5)] },
          { owner_id: USER, offer_id: 11 },
          { user_id: 'someone-else', offer_id: 10, click_date: [at(6)] },
        ]),
      ),
    ).resolves.toEqual({
      bucket: 'same_offer',
      clicks: { this_shop_clicks: 2, other_clicks: 4 },
    });
  });

  it('gives no counts when the row names no member, and zero when the member has no link (#5185)', async () => {
    await expect(
      readQuarantineEvidence({ offer_id: 10 }, lookups([])),
    ).resolves.toEqual({ bucket: 'no_user', clicks: null });
    await expect(
      readQuarantineEvidence({ offer_id: 10, user_id: USER }, lookups([])),
    ).resolves.toEqual({
      bucket: 'no_deeplink',
      clicks: { this_shop_clicks: 0, other_clicks: 0 },
    });
  });
});
