import { model, Types } from 'mongoose';
import {
  GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
  GoGoPassBenefitRedemption,
  GoGoPassBenefitRedemptionSchema,
} from './gogopass-benefit-redemption.schema';

const Redemption = model(
  `${GoGoPassBenefitRedemption.name}SatangSpec`,
  GoGoPassBenefitRedemptionSchema,
);

function redemption(overrides: Record<string, unknown> = {}) {
  return new Redemption({
    base_fee: 30,
    benefit_key: GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY,
    discount_amount: 20,
    final_fee: 10,
    membership_id: new Types.ObjectId(),
    period_end: new Date('2026-10-15T04:00:00.000Z'),
    period_start: new Date('2026-09-15T04:00:00.000Z'),
    slot: 1,
    user_id: new Types.ObjectId(),
    withdraw_id: new Types.ObjectId(),
    ...overrides,
  });
}

describe('GoGoPassBenefitRedemptionSchema', () => {
  it('enforces one durable benefit claim per withdrawal and monthly slot', () => {
    const indexes = GoGoPassBenefitRedemptionSchema.indexes();

    expect(indexes).toEqual(
      expect.arrayContaining([
        [
          { withdraw_id: 1, benefit_key: 1 },
          expect.objectContaining({ unique: true }),
        ],
        [
          { user_id: 1, benefit_key: 1, period_start: 1, slot: 1 },
          expect.objectContaining({ unique: true }),
        ],
      ]),
    );
  });
});

describe('GoGoPassBenefitRedemption satang fields (expand phase)', () => {
  it('accepts a legacy row without satang fields, so the backfill can run later', () => {
    expect(redemption().validateSync()).toBeUndefined();
  });

  it('accepts integer satang beside the float fields', () => {
    expect(
      redemption({
        base_fee_minor: 3_000,
        discount_minor: 2_000,
        final_fee_minor: 1_000,
      }).validateSync(),
    ).toBeUndefined();
  });

  it.each([
    ['base_fee_minor', 3_000.5],
    ['discount_minor', -1],
    ['discount_minor', 2_001],
    ['final_fee_minor', Number.NaN],
  ])('rejects %s = %p', (field, value) => {
    const error = redemption({
      base_fee_minor: 3_000,
      discount_minor: 2_000,
      final_fee_minor: 1_000,
      [field]: value,
    }).validateSync();
    expect(error?.errors[field]).toBeDefined();
  });
});
