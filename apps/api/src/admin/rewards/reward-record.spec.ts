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
