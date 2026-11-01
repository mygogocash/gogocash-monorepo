import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { WalletAdjustmentSchema } from '../wallets/schemas/wallet-adjustment.schema';

import {
  REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV,
  isRewardGrantToWalletAdjustmentEnabled,
  legacyAdjustmentRewardKind,
  normalizeRewardFields,
  partnerReversalRowFromAdjustment,
  requireRewardAmount,
  rewardRowFromAdjustment,
  rewardRowFromConversion,
} from './reward-record';

describe('reward record (#3483)', () => {
  it('normalizes type, trims reason and reference, and drops a blank reference', () => {
    expect(
      normalizeRewardFields({
        reward_kind: ' Giveaway ',
        reason: '  October winner  ',
        reference: '   ',
      }),
    ).toEqual({ reward_kind: 'giveaway', reason: 'October winner' });
  });

  it('accepts a compensation without a reference: the writers require its order (#3114)', () => {
    expect(
      normalizeRewardFields({ reward_kind: 'compensation', reason: 'x' }),
    ).toEqual({ reward_kind: 'compensation', reason: 'x' });
    expect(
      normalizeRewardFields({
        reward_kind: 'compensation',
        reason: 'Order not tracked',
        reference: 'Shopee #1',
      }),
    ).toEqual({
      reward_kind: 'compensation',
      reason: 'Order not tracked',
      reference: 'Shopee #1',
    });
  });

  it.each([
    [{ reward_kind: 'bonus', reason: 'x' }],
    [{ reward_kind: 'prize', reason: '  ' }],
    [{ reward_kind: 'prize', reason: 'x'.repeat(501) }],
    [{ reward_kind: 'prize', reason: 'x', reference: 'r'.repeat(201) }],
    [{ reward_kind: 'prize', reason: 'x', reference: 12 }],
  ])('refuses %p', (input) => {
    expect(() => normalizeRewardFields(input)).toThrow(BadRequestException);
  });

  it('keeps the Create Reward money rule: positive, at most 2 decimals', () => {
    expect(requireRewardAmount(10.25)).toBe(10.25);
    expect(() => requireRewardAmount(10.255)).toThrow(BadRequestException);
    expect(() => requireRewardAmount(0)).toThrow(BadRequestException);
    expect(() => requireRewardAmount(100_000_000.01)).toThrow(
      BadRequestException,
    );
  });

  it('reads the old picker presets as types and anything else as no type', () => {
    expect(legacyAdjustmentRewardKind('Giveaway')).toBe('giveaway');
    expect(legacyAdjustmentRewardKind(' reward ')).toBe('prize');
    expect(legacyAdjustmentRewardKind('Birthday surprise')).toBeNull();
  });

  it('turns credits into rows and skips debits', () => {
    const id = new Types.ObjectId();
    expect(
      rewardRowFromAdjustment({ _id: id, type: 'debit', amount: 1 }),
    ).toBeNull();
    expect(
      rewardRowFromAdjustment({
        _id: id,
        type: 'credit',
        amount: 20,
        currency: 'thb',
        reason: 'Giveaway',
        admin_name: 'Admin B',
      }),
    ).toMatchObject({
      reward_kind: 'giveaway',
      given_by: 'Admin B',
      currency: 'THB',
      source: 'wallet_adjustment',
      source_id: String(id),
    });
  });

  it('reads a quest-linked reward conversion as a prize with its name as the reason', () => {
    const row = rewardRowFromConversion(
      {
        _id: new Types.ObjectId(),
        adv_sub1: 'Quest 202609 winner',
        adv_sub3: new Types.ObjectId().toHexString(),
        payout: 46.36,
        currency: 'THB',
      },
      'Quest Ops',
    );
    expect(row).toMatchObject({
      reward_kind: 'prize',
      reason: 'Quest 202609 winner',
      given_by: 'Quest Ops',
      amount: 46.36,
    });
    expect(
      rewardRowFromConversion({ _id: 'x', adv_sub1: 'Ang Pao' }, null)
        .reward_kind,
    ).toBeNull();
  });

  it('stores reward_kind and reference on the walletadjustments schema', () => {
    const kind = WalletAdjustmentSchema.path('reward_kind');
    const reference = WalletAdjustmentSchema.path('reference');
    expect(kind?.options.enum).toEqual(['giveaway', 'prize', 'compensation']);
    expect(kind?.isRequired).toBe(false);
    expect(reference?.options.maxlength).toBe(200);
    expect(reference?.isRequired).toBe(false);
  });

  it.each([
    [undefined, false],
    ['0', false],
    ['true', false],
    [' 1 ', false],
    ['1', true],
  ])('switch value %p -> %p', (value, enabled) => {
    expect(
      isRewardGrantToWalletAdjustmentEnabled({
        REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED: value,
      } as NodeJS.ProcessEnv),
    ).toBe(enabled);
  });

  it('documents the write switch blank in .env.example, so it defaults off', () => {
    const text = readFileSync(
      join(resolve(__dirname, '../../..'), '.env.example'),
      'utf8',
    );
    expect(text).toMatch(
      new RegExp(`^${REWARD_GRANT_WALLET_ADJUSTMENT_ENABLED_ENV}=$`, 'm'),
    );
  });
});

/*
 * #3107 review r2 LOW 5: a partner take-back or restore line is a wallet
 * credit or debit with a `partner_reversal` object. It is shown as what it is,
 * never as a reward.
 */
describe('partner reversal lines (#3107 review r2 LOW 5)', () => {
  const TAKE_BACK = {
    _id: 'adj-1',
    type: 'debit',
    amount: 50,
    currency: 'THB',
    reason: 'Lazada notice: Order was cancelled or returned',
    admin_name: 'Partner notice (automatic)',
    createdAt: new Date('2026-10-29T03:00:00.000Z'),
    partner_reversal: {
      kind: 'take_back',
      conversion_id: '900001',
      source: 'involve',
      episode: 1,
      partner_status: 'rejected',
      brand: 'Lazada',
    },
  };
  const RESTORE = {
    ...TAKE_BACK,
    _id: 'adj-2',
    type: 'credit',
    reason: 'Lazada notice: confirmed again',
    partner_reversal: {
      ...TAKE_BACK.partner_reversal,
      kind: 'restore',
      partner_status: 'approved',
    },
  };

  it('a restore credit is not a reward row', () => {
    expect(rewardRowFromAdjustment(RESTORE)).toBeNull();
  });

  it('a plain credit still is a reward row', () => {
    expect(
      rewardRowFromAdjustment({
        _id: 'adj-3',
        type: 'credit',
        amount: 5,
        currency: 'THB',
        reason: 'Giveaway',
      }),
    ).toMatchObject({ row_kind: 'reward', reward_kind: 'giveaway' });
  });

  it('a take-back debit reads minus its amount, a restore plus', () => {
    expect(partnerReversalRowFromAdjustment(TAKE_BACK)).toMatchObject({
      _id: 'adj-1',
      row_kind: 'partner_reversal',
      partner_reversal_kind: 'take_back',
      payout: -50,
      payoutNew: -50,
      currency: 'THB',
      conversion_id: '900001',
      offer_name: 'Lazada',
      conversion_status: 'approved',
      sale_amount: 0,
    });
    expect(partnerReversalRowFromAdjustment(RESTORE)).toMatchObject({
      _id: 'adj-2',
      row_kind: 'partner_reversal',
      partner_reversal_kind: 'restore',
      payout: 50,
      payoutNew: 50,
    });
  });

  it('anything but a take-back or restore line gives no line row', () => {
    expect(
      partnerReversalRowFromAdjustment({ type: 'credit', amount: 5 }),
    ).toBeNull();
    expect(
      partnerReversalRowFromAdjustment({ partner_reversal: null }),
    ).toBeNull();
    expect(
      partnerReversalRowFromAdjustment({
        partner_reversal: { kind: 'other' },
      }),
    ).toBeNull();
  });
});

describe('partnerReversalRowFromAdjustment > a referral bonus line (18B slice 3b, #4812)', () => {
  it('carries the subject for a bonus line, and none for a partner line', () => {
    const line = (subject?: string) => ({
      _id: 'a1',
      type: 'debit',
      amount: 10.5,
      currency: 'THB',
      partner_reversal: {
        kind: 'take_back',
        conversion_id: '701',
        brand: 'Referral bonus',
        ...(subject ? { subject } : {}),
      },
    });
    expect(
      partnerReversalRowFromAdjustment(line('referral_bonus')),
    ).toMatchObject({
      row_kind: 'partner_reversal',
      partner_reversal_kind: 'take_back',
      partner_reversal_subject: 'referral_bonus',
    });
    expect(partnerReversalRowFromAdjustment(line())).not.toHaveProperty(
      'partner_reversal_subject',
    );
  });
});
