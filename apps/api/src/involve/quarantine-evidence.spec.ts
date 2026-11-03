import { Types } from 'mongoose';

import {
  classifyQuarantineEvidence,
  collectionQuarantineEvidenceLookups,
  countQuarantineClicks,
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

  it('reads each link with its id and when it was clicked: each click_date entry, else its mint time, never a time that is not a date (#5185)', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 9, day));
    const [a, b, c] = [
      new Types.ObjectId(),
      new Types.ObjectId(),
      new Types.ObjectId(),
    ];
    const read = await readQuarantineEvidence(
      { offer_id: 10, user_id: USER },
      collectionQuarantineEvidenceLookups(
        {
          deeplinks: collection([
            { _id: a, user_id: USER, offer_id: 10, click_date: [at(1), at(2)] },
            { _id: b, owner_id: USER, offer_id: 20, createdAt: at(3) },
            {
              _id: c,
              user_id: USER,
              offer_id: 11,
              click_date: ['not a date'],
              createdAt: at(4),
            },
          ]),
          offers,
        },
        { clicks: true },
      ),
    );
    expect(read).toEqual({
      bucket: 'same_offer',
      links: [
        { id: String(a), offer_id: 10, clickTimes: [at(1), at(2)] },
        { id: String(b), offer_id: 20, clickTimes: [at(3)] },
        { id: String(c), offer_id: 11, clickTimes: [] },
      ],
    });
  });

  it('reads no click times unless the lookups were asked for clicks (#5185)', async () => {
    const id = new Types.ObjectId();
    const read = await readQuarantineEvidence(
      { offer_id: 10, user_id: USER },
      lookups([
        { _id: id, user_id: USER, offer_id: 20, click_date: [new Date()] },
      ]),
    );
    expect(read.links).toEqual([
      { id: String(id), offer_id: 20, clickTimes: [] },
    ]);
  });

  it('gives no links when the row names no member, and none when the member has no link (#5185)', async () => {
    await expect(
      readQuarantineEvidence({ offer_id: 10 }, lookups([])),
    ).resolves.toEqual({ bucket: 'no_user', links: null });
    await expect(
      readQuarantineEvidence({ offer_id: 10, user_id: USER }, lookups([])),
    ).resolves.toEqual({ bucket: 'no_deeplink', links: [] });
  });

  it("counts the clicks from the window's start to its end, both included, split by the caller's shop rule, never by offer id (#5185)", () => {
    const at = (day: number) => new Date(Date.UTC(2026, 9, day));
    const links = [
      { id: 'a', offer_id: 10, clickTimes: [at(1), at(10), at(20), at(21)] },
      { id: 'b', offer_id: 10, clickTimes: [at(12)] },
      { id: 'c', offer_id: 20, clickTimes: [at(10), at(15), at(19)] },
    ];
    expect(
      countQuarantineClicks(links, (link) => link.id === 'a', at(10), at(20)),
    ).toEqual({ this_shop_clicks: 2, other_clicks: 4 });
  });
});
