import { GoGoPassBenefitRedemptionSchema } from './gogopass-benefit-redemption.schema';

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
