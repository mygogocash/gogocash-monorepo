import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { RequestCreateConversionReward } from './create-conversion-reward.dto';

/**
 * Admin -> Create Reward is the only supported way to pay a quest winner by
 * hand, and it has never worked: `reward_amount` carried `@IsString()` while
 * being declared `number` and documented `example: 100`. The admin sends a
 * number, as the type demands, so every submission came back
 * "reward_amount must be a string".
 *
 * Found on 2026-08-07 while paying five announced GoGoQuest July winners; four
 * attempts failed in a row and ฿3,000 could not be delivered. Nothing was
 * written — the request never reached the handler — so the fix carries no
 * cleanup, but the ledger effect of getting this wrong is why the coercion
 * boundary is pinned rather than left to the validator's mood.
 */
const base = {
  reward_type: 'GoGoQuest July 2026',
  reward_currency: 'THB',
  user: '507f1f77bcf86cd799439011',
};

const validate = (payload: Record<string, unknown>) =>
  validateSync(
    plainToInstance(RequestCreateConversionReward, payload, {
      enableImplicitConversion: false,
    }),
  );

const errorsFor = (payload: Record<string, unknown>, field: string) =>
  validate(payload).filter((error) => error.property === field);

describe('RequestCreateConversionReward > reward_amount', () => {
  it('given a number, as the admin sends > then it is accepted', () => {
    expect(
      errorsFor({ ...base, reward_amount: 1200 }, 'reward_amount'),
    ).toEqual([]);
  });

  /**
   * The form posts JSON, but a numeric string is what any hand-rolled curl or
   * an older client would send. Coerce rather than reject: the service already
   * does `Number(reward_amount)`, so a string that reaches it works anyway —
   * refusing it here would be a contract that fails for no reason.
   */
  it('given a numeric string > then it is coerced to a number', () => {
    const dto = plainToInstance(RequestCreateConversionReward, {
      ...base,
      reward_amount: '800',
    });
    expect(
      validateSync(dto).filter((e) => e.property === 'reward_amount'),
    ).toEqual([]);
    expect(dto.reward_amount).toBe(800);
  });

  /**
   * `payout: Number(reward_amount) || 0` in withdraw.service means unparseable
   * input becomes a silent zero-baht reward that looks delivered. The boundary
   * has to reject it, not translate it into a wrong payment.
   */
  it.each([
    ['a word', 'abc'],
    ['empty', ''],
    ['absent', undefined],
  ])(
    'given %s > then it is rejected rather than paid as zero',
    (_label, value) => {
      expect(
        errorsFor({ ...base, reward_amount: value }, 'reward_amount').length,
      ).toBeGreaterThan(0);
    },
  );

  it.each([
    ['zero', 0],
    ['negative', -50],
    ['above the grant ceiling', 100_000_000.000001],
    ['more than six decimal places', 0.0000001],
    ['positive infinity', Number.POSITIVE_INFINITY],
  ])('given %s > then it is rejected', (_label, value) => {
    expect(
      errorsFor({ ...base, reward_amount: value }, 'reward_amount').length,
    ).toBeGreaterThan(0);
  });

  it('given a valid payload > then no field fails validation', () => {
    expect(validate({ ...base, reward_amount: 1200 })).toEqual([]);
  });

  it.each(['winner@example.com', '0812345678', 'not-an-object-id'])(
    'rejects ambiguous reward recipient %s',
    (user) => {
      expect(
        errorsFor({ ...base, reward_amount: 1200, user }, 'user'),
      ).not.toEqual([]);
    },
  );
});

/**
 * #4179: `not_for_order` marks a compensation not for an order. Only a real
 * boolean is read: no coercion, so the text "false" can never turn into a
 * mark (a non-empty string is truthy).
 */
describe('RequestCreateConversionReward > not_for_order (#4179)', () => {
  const grant = { ...base, reward_amount: 50 };

  it.each([
    ['true', true],
    ['false', false],
    ['absent', undefined],
  ])('given %s > then it is accepted', (_label, value) => {
    expect(
      errorsFor({ ...grant, not_for_order: value }, 'not_for_order'),
    ).toEqual([]);
  });

  it.each([
    ['the text "true"', 'true'],
    ['the text "false"', 'false'],
    ['the number 1', 1],
  ])('given %s > then it is rejected', (_label, value) => {
    expect(
      errorsFor({ ...grant, not_for_order: value }, 'not_for_order').length,
    ).toBeGreaterThan(0);
  });
});
