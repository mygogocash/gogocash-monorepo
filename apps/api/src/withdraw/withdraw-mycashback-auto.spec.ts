import { Types } from 'mongoose';

import {
  buildAutoMyCashbackWithdrawFields,
  resolveAutoMyCashbackWithdrawAmount,
  resolveAutoMyCashbackWithdrawIds,
  shouldAutoIncludeMyCashback,
} from './withdraw-mycashback-auto';

describe('withdraw-mycashback-auto', () => {
  describe('shouldAutoIncludeMyCashback', () => {
    it('given include_mycashback true > then allows companion withdraw', () => {
      expect(shouldAutoIncludeMyCashback(true)).toBe(true);
    });

    it('given include_mycashback false or omitted > then blocks companion withdraw', () => {
      expect(shouldAutoIncludeMyCashback(false)).toBe(false);
      expect(shouldAutoIncludeMyCashback(undefined)).toBe(false);
    });
  });

  const MCB_ID_A = new Types.ObjectId().toString();
  const MCB_ID_B = new Types.ObjectId().toString();

  describe('resolveAutoMyCashbackWithdrawAmount', () => {
    it('given missing amount_total without gate > then uses the full available MCB balance', () => {
      expect(
        resolveAutoMyCashbackWithdrawAmount('USD', undefined, {
          availableTHB: 0,
          availableUSD: 30,
        }),
      ).toEqual({ amount: 30 });
    });

    it('given amount_total above available without gate > then caps at available balance', () => {
      expect(
        resolveAutoMyCashbackWithdrawAmount('USD', 100, {
          availableTHB: 0,
          availableUSD: 30,
        }),
      ).toEqual({ amount: 30 });
    });

    it('given zero available balance > then returns 0', () => {
      expect(
        resolveAutoMyCashbackWithdrawAmount('USD', undefined, {
          availableTHB: 0,
          availableUSD: 0,
        }),
      ).toEqual({ amount: 0 });
    });

    it('given THB earn-to-unlock gate pass > then returns paired amount', () => {
      expect(
        resolveAutoMyCashbackWithdrawAmount(
          'THB',
          25,
          { availableTHB: 25, availableUSD: 0 },
          { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
        ),
      ).toEqual({ amount: 25 });
    });

    it('given THB earn-to-unlock gate fail (available GGC < 50) > then blocks', () => {
      const result = resolveAutoMyCashbackWithdrawAmount(
        'THB',
        25,
        { availableTHB: 25, availableUSD: 0 },
        { availableGgcThb: 40, ggcWithdrawFeeThb: 20 },
      );
      expect(result.amount).toBe(0);
      expect(result.gateBlocked).toBe(true);
      expect(result.gateMessage).toMatch(/50 THB/i);
    });

    it('given USDT with gate context > then blocks (THB-only)', () => {
      const result = resolveAutoMyCashbackWithdrawAmount(
        'USDT',
        25,
        { availableTHB: 0, availableUSD: 30 },
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );
      expect(result.gateBlocked).toBe(true);
      expect(result.amount).toBe(0);
    });
  });

  describe('resolveAutoMyCashbackWithdrawIds', () => {
    it('maps server-known MyCashback ids to ObjectIds', () => {
      expect(
        resolveAutoMyCashbackWithdrawIds({
          conversionIdMyCashback: [MCB_ID_A, MCB_ID_B],
        }).map(String),
      ).toEqual([MCB_ID_A, MCB_ID_B]);
    });

    it('returns an empty array instead of leaving mycashback_id unset', () => {
      expect(
        resolveAutoMyCashbackWithdrawIds({ conversionIdMyCashback: [] }),
      ).toEqual([]);
    });
  });

  describe('buildAutoMyCashbackWithdrawFields', () => {
    it('given client omits mycashback_id and gate passes > then tags the auto withdrawal with server ids', () => {
      const userId = new Types.ObjectId();
      const built = buildAutoMyCashbackWithdrawFields(
        {
          currency: 'THB',
          amount_total: 25,
        },
        userId,
        {
          availableTHB: 30,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        undefined,
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );

      expect(built.fields).toMatchObject({
        amount_net: 25,
        amount_total: 25,
        currency: 'THB',
        percent_fee: 0,
      });
      expect(built.fields?.mycashback_id.map(String)).toEqual([MCB_ID_A]);
    });

    it('given parent tx_hash > then blanks companion tx_hash fields', () => {
      const userId = new Types.ObjectId();
      const built = buildAutoMyCashbackWithdrawFields(
        {
          currency: 'THB',
          amount_total: 25,
          tx_hash:
            '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        },
        userId,
        {
          availableTHB: 25,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        undefined,
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );

      expect(built.fields?.tx_hash).toBe('');
      expect(built.fields?.tx_hash_record).toBe('');
    });

    it('given parentWithdrawId > then sets parent_withdraw_id', () => {
      const userId = new Types.ObjectId();
      const parentWithdrawId = new Types.ObjectId();
      const built = buildAutoMyCashbackWithdrawFields(
        { currency: 'THB', amount_total: 25 },
        userId,
        {
          availableTHB: 25,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        parentWithdrawId,
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );

      expect(built.fields?.parent_withdraw_id?.toString()).toBe(
        parentWithdrawId.toString(),
      );
    });

    it('given no parentWithdrawId > then omits parent_withdraw_id', () => {
      const userId = new Types.ObjectId();
      const built = buildAutoMyCashbackWithdrawFields(
        { currency: 'THB', amount_total: 25 },
        userId,
        {
          availableTHB: 25,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        undefined,
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );

      expect(built.fields).not.toHaveProperty('parent_withdraw_id');
    });

    it('given zero available MCB with include requested > then gate-blocks rather than silently skipping', () => {
      const built = buildAutoMyCashbackWithdrawFields(
        { currency: 'THB', amount_total: 25 },
        new Types.ObjectId(),
        {
          availableTHB: 0,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        undefined,
        { availableGgcThb: 50, ggcWithdrawFeeThb: 20 },
      );
      expect(built.fields).toBeNull();
      expect(built.gateBlocked).toBe(true);
      expect(built.gateMessage).toMatch(/available MyCashback/i);
    });

    it('given available GGC below floor > then returns gateBlocked', () => {
      const built = buildAutoMyCashbackWithdrawFields(
        { currency: 'THB', amount_total: 25 },
        new Types.ObjectId(),
        {
          availableTHB: 25,
          availableUSD: 0,
          conversionIdMyCashback: [MCB_ID_A],
        },
        undefined,
        { availableGgcThb: 40, ggcWithdrawFeeThb: 20 },
      );
      expect(built.fields).toBeNull();
      expect(built.gateBlocked).toBe(true);
      expect(built.gateMessage).toMatch(/50 THB/i);
    });
  });
});
