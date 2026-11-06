import { Types } from 'mongoose';

import { backfillLinkFilter } from '../../scripts/backfill-mycashback-links';

/**
 * #4786 review round 1 (L2): the backfill's compare-and-set never links a
 * member whose personal data the purge removed. The purge empties that
 * member's link set, so the empty-set fence alone would match the row.
 */
type Row = Record<string, unknown>;

/** The filter as Mongo reads it: null also matches a missing field. */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field === '$or') {
      return (condition as Row[]).some((clause) => matches(row, clause));
    }
    const value = row[field];
    if (field === '_id') return String(value) === String(condition);
    if (condition === null) return value === undefined || value === null;
    if (condition && typeof condition === 'object' && '$size' in condition) {
      return (
        Array.isArray(value) &&
        value.length === (condition as { $size: number }).$size
      );
    }
    return value === condition;
  });
}

describe('backfill-mycashback-links compare-and-set (#4786)', () => {
  const id = new Types.ObjectId();

  it.each([
    ['an empty link set', { mycashback_linked_ids: [] }],
    ['no link set at all', {}],
    [
      'a deletion still in its grace window',
      {
        mycashback_linked_ids: [],
        deletion_requested_at: new Date('2026-10-28T05:00:00.000Z'),
      },
    ],
  ])('links a live member with %s', (_label, fields) => {
    expect(matches({ _id: id, ...fields }, backfillLinkFilter(id))).toBe(true);
  });

  it('never matches a member the purge erased, whose link set it emptied', () => {
    const erased = {
      _id: id,
      anonymized_at: new Date('2026-10-02T03:00:00.000Z'),
      mycashback_linked_ids: [],
    };

    expect(matches(erased, backfillLinkFilter(id))).toBe(false);
  });

  it('never overwrites a link set that is not empty', () => {
    const linked = { _id: id, mycashback_linked_ids: [new Types.ObjectId()] };

    expect(matches(linked, backfillLinkFilter(id))).toBe(false);
  });
});
