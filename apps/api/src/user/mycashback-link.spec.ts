import { Types } from 'mongoose';
import {
  buildMyCashbackLinkOwnerFilter,
  hasLinkedMyCashback,
  resolveLinkedMyCashbackIds,
} from './mycashback-link';

describe('resolveLinkedMyCashbackIds (#810)', () => {
  const a = new Types.ObjectId();
  const b = new Types.ObjectId();

  it('returns nothing for a user with no link — money must not settle', () => {
    // The P0: previously an unlinked user still had a balance derived from a
    // phone/email match. Failing closed here is what stops that.
    expect(resolveLinkedMyCashbackIds({})).toEqual([]);
    expect(resolveLinkedMyCashbackIds({ mycashback_linked_ids: [] })).toEqual(
      [],
    );
    expect(resolveLinkedMyCashbackIds({ mycashback_linked_ids: null })).toEqual(
      [],
    );
    expect(resolveLinkedMyCashbackIds(null)).toEqual([]);
    expect(resolveLinkedMyCashbackIds(undefined)).toEqual([]);
  });

  it('never infers a link from phone or email', () => {
    // A user carrying the exact fields the old heuristic matched on still
    // resolves to nothing, because those fields are not a link.
    const looksMatchable = {
      mobile: '+66812345678',
      verified_phone_e164: '+66812345678',
      email: 'someone@example.com',
      email_mcb: 'someone@example.com',
    } as unknown as { mycashback_linked_ids?: Types.ObjectId[] };
    expect(resolveLinkedMyCashbackIds(looksMatchable)).toEqual([]);
    expect(hasLinkedMyCashback(looksMatchable)).toBe(false);
  });

  it('returns exactly the explicitly linked accounts', () => {
    const ids = resolveLinkedMyCashbackIds({ mycashback_linked_ids: [a, b] });
    expect(ids.map(String)).toEqual([String(a), String(b)]);
    expect(hasLinkedMyCashback({ mycashback_linked_ids: [a] })).toBe(true);
  });

  it('accepts string ids (lean reads) and normalises them', () => {
    const ids = resolveLinkedMyCashbackIds({
      mycashback_linked_ids: [String(a)],
    });
    expect(ids).toHaveLength(1);
    expect(ids[0]).toBeInstanceOf(Types.ObjectId);
    expect(String(ids[0])).toBe(String(a));
  });

  it('de-duplicates repeated ids so a balance cannot be counted twice', () => {
    const ids = resolveLinkedMyCashbackIds({
      mycashback_linked_ids: [a, String(a), a],
    });
    expect(ids.map(String)).toEqual([String(a)]);
  });

  // The inverse direction, used by the admin surfaces that are keyed on a
  // MyCashback account id rather than a user id.
  describe('buildMyCashbackLinkOwnerFilter', () => {
    it('selects the owner by the link, never by contact details', () => {
      expect(buildMyCashbackLinkOwnerFilter(a)).toEqual({
        mycashback_linked_ids: a,
      });
      const filter = buildMyCashbackLinkOwnerFilter(String(a));
      expect(filter?.mycashback_linked_ids).toBeInstanceOf(Types.ObjectId);
      expect(String(filter?.mycashback_linked_ids)).toBe(String(a));
      // Nothing a recycled phone or a shared email could match on.
      expect(Object.keys(filter ?? {})).toEqual(['mycashback_linked_ids']);
      expect(JSON.stringify(filter)).not.toContain('mobile');
      expect(JSON.stringify(filter)).not.toContain('email');
      expect(JSON.stringify(filter)).not.toContain('$or');
    });

    it('returns null for a missing or malformed id — no owner, not "match instead"', () => {
      expect(buildMyCashbackLinkOwnerFilter(null)).toBeNull();
      expect(buildMyCashbackLinkOwnerFilter(undefined)).toBeNull();
      expect(buildMyCashbackLinkOwnerFilter('')).toBeNull();
      expect(buildMyCashbackLinkOwnerFilter('not-an-object-id')).toBeNull();
    });
  });

  it('drops malformed ids instead of throwing', () => {
    // One bad legacy value must not 500 a withdrawal check.
    const ids = resolveLinkedMyCashbackIds({
      mycashback_linked_ids: [
        'not-an-object-id',
        '',
        null,
        undefined,
        a,
      ] as unknown as Types.ObjectId[],
    });
    expect(ids.map(String)).toEqual([String(a)]);
  });
});
