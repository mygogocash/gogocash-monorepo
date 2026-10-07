import {
  buildPurchaseTermsSnapshot,
  stampPurchaseTermsSnapshot,
} from './purchase-terms-snapshot';
import { DEFAULT_MAX_CAP_ENFORCE_FROM } from './withdraw-conversion-cap';

describe('buildPurchaseTermsSnapshot (#3106)', () => {
  const now = new Date('2026-10-07T00:00:00.000Z');

  it('stamps fee % and Max cap after disclosure', () => {
    const snap = buildPurchaseTermsSnapshot({
      feeSystemPercent: 30,
      feeMaxCap: 1000,
      offerMaxCap: 50,
      datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
      memberRate: 2.94,
      cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
      now,
    });
    expect(snap).toEqual({
      terms_fee_percent: 30,
      terms_max_cap: 50,
      terms_member_rate: 2.94,
      terms_snapshot_at: now,
    });
  });

  it('omits terms_max_cap before disclosure (fee-only)', () => {
    const snap = buildPurchaseTermsSnapshot({
      feeSystemPercent: 30,
      feeMaxCap: 1000,
      offerMaxCap: 50,
      datetimeConversion: new Date('2026-01-01T00:00:00.000Z'),
      cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
      now,
    });
    expect(snap.terms_fee_percent).toBe(30);
    expect(snap.terms_max_cap).toBeUndefined();
    expect(snap.terms_snapshot_at).toBe(now);
  });

  it('prefers catalog_max_cap for manual rows', () => {
    const snap = buildPurchaseTermsSnapshot({
      feeSystemPercent: 25,
      feeMaxCap: 1000,
      offerMaxCap: 999,
      catalogMaxCap: 40,
      datetimeConversion: new Date('2026-08-01T00:00:00.000Z'),
      cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
      now,
    });
    expect(snap.terms_max_cap).toBe(40);
    expect(snap.terms_fee_percent).toBe(25);
  });
});

describe('stampPurchaseTermsSnapshot (#3106)', () => {
  it('writes once and refuses overwrite', async () => {
    let stored: Record<string, unknown> = {
      _id: 'row-1',
      conversion_id: 99,
      offer_id: 42,
      source: 'involve',
      datetime_conversion: new Date('2026-08-01T00:00:00.000Z'),
    };
    const conversionModel = {
      findOne: jest.fn(() => ({
        lean: async () => ({ ...stored }),
      })),
      updateOne: jest.fn(
        async (filter: Record<string, unknown>, update: { $set: object }) => {
          if (stored.terms_fee_percent !== undefined) {
            return { modifiedCount: 0 };
          }
          expect(filter).toEqual({
            _id: 'row-1',
            terms_fee_percent: { $exists: false },
          });
          Object.assign(stored, update.$set);
          return { modifiedCount: 1 };
        },
      ),
    };
    const offerModel = {
      find: jest.fn(() => ({
        lean: async () => [
          {
            offer_id: 42,
            source: 'involve',
            max_cap: 50,
            commission_store: 2.94,
          },
        ],
      })),
    };
    const feeRateModel = {
      findOne: jest.fn(() => ({
        lean: async () => ({ system: 30, max_cap: 1000 }),
      })),
    };

    const first = await stampPurchaseTermsSnapshot(
      {
        conversionModel,
        offerModel,
        feeRateModel,
        cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
        now: () => new Date('2026-10-07T00:00:00.000Z'),
      },
      { conversion_id: 99 },
    );
    expect(first).toBe('stamped');
    expect(stored.terms_fee_percent).toBe(30);
    expect(stored.terms_max_cap).toBe(50);
    expect(stored.terms_member_rate).toBe(2.94);

    const second = await stampPurchaseTermsSnapshot(
      {
        conversionModel,
        offerModel,
        feeRateModel,
        cutoff: DEFAULT_MAX_CAP_ENFORCE_FROM,
      },
      { conversion_id: 99 },
    );
    expect(second).toBe('already_decided');
  });
});
