import { AUDIT_OFFER_FILTER } from '../../scripts/audit-quest-overlay-divergence';
import { SEED_OFFER_FILTER } from '../point/quest-task-seed-from-offers';
import { CASHBACK_ALLOWED_CLAUSE } from './cashback-allowed';

/*
 * #3118: `npm run audit:quest-overlay-divergence` is the read-only pre-flight
 * for the quest overlay. It must price the same offers the seed and the quest
 * board price, so a programme the partner forbids cashback on is not counted.
 */
describe('audit:quest-overlay-divergence offer filter (#3118)', () => {
  it('leaves out a programme the partner forbids cashback on', () => {
    expect(AUDIT_OFFER_FILTER).toMatchObject(CASHBACK_ALLOWED_CLAUSE);
  });

  it('is the seed set with the overlay threshold, not a drifted copy', () => {
    expect(AUDIT_OFFER_FILTER).toEqual({
      extra_point: { $gt: 1 },
      ...SEED_OFFER_FILTER,
    });
  });
});
