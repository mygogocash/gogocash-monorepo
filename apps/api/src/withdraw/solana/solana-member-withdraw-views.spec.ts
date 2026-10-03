import { Types } from 'mongoose';

import { WithdrawService } from '../withdraw.service';

/**
 * #2988 — the legacy member withdraw lists returned raw lean `withdraws`
 * documents. A Solana row carries the consent message bytes, the consent
 * signature and nonce, the payout id and every attempt's signed wire bytes
 * (§6.7), none of which a member list may expose (§7.1, §8.3). These pin the
 * projection on `POST /withdraw/list-check` (and its admin twin, which reads
 * the same service), `GET /withdraw` and `GET /withdraw/detail/:id`.
 */

const USER = new Types.ObjectId();
const SIGNATURE =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';
const PAYOUT_ID = 'c'.repeat(64);
const NONCE = '75443685f715416cc93848184b356559';
const WIRE = 'AQID';

function solanaRow() {
  return {
    _id: new Types.ObjectId(),
    user_id: USER,
    method: 'solana_usdc',
    withdraw_mode: 'solana_claim',
    status: 'pending',
    currency: 'THB',
    amount_total: 100,
    amount_net: 90,
    createdAt: new Date('2026-10-02T06:21:10.000Z'),
    solana_cluster: 'devnet',
    solana_claim_state: 'submitted',
    solana_recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
    solana_payout_id: PAYOUT_ID,
    solana_consent_message: Buffer.from('consent bytes'),
    solana_consent_signature: SIGNATURE,
    solana_consent_nonce: NONCE,
    solana_attempts: [{ n: 1, signature: SIGNATURE, wire_base64: WIRE }],
    solana_review_reason: 'attempts_exhausted',
  };
}

function bankRow() {
  return {
    _id: new Types.ObjectId(),
    user_id: USER,
    method: 'bank_transfer',
    status: 'pending',
    currency: 'THB',
    amount_total: 50,
    amount_net: 50,
    account_number: '1234567890',
    createdAt: new Date('2026-10-01T00:00:00.000Z'),
  };
}

function assertNoSolanaSecrets(value: unknown) {
  const text = JSON.stringify(value);
  for (const secret of [
    SIGNATURE,
    PAYOUT_ID,
    NONCE,
    WIRE,
    'attempts_exhausted',
  ]) {
    expect(text).not.toContain(secret);
  }
  expect(text).not.toContain('solana_consent_message');
  expect(text).not.toContain('solana_attempts');
}

function service(rows: Record<string, unknown>[]) {
  const user = { _id: USER, market: 'TH', email: 'm@example.com' };
  const instance = Object.assign(Object.create(WithdrawService.prototype), {
    userModel: { findOne: jest.fn().mockResolvedValue(user) },
    feeRateModel: {
      findOne: jest.fn(() => ({
        exec: async () => ({ system: 0, max_cap: 100 }),
      })),
    },
    withdrawModel: {
      find: jest.fn(() => {
        const chain = {
          sort: () => chain,
          skip: () => chain,
          limit: () => chain,
          lean: async () => rows,
        };
        return chain;
      }),
      findOne: jest.fn(() => ({
        populate: () => ({ lean: async () => rows[0] ?? null }),
      })),
      countDocuments: jest.fn().mockResolvedValue(rows.length),
    },
    withdrawMethodModel: {
      find: jest.fn(() => ({ sort: () => ({ lean: async () => [] }) })),
    },
    conversionModel: {
      aggregate: jest.fn(() => ({ exec: async () => [] })),
    },
  }) as WithdrawService;
  jest
    .spyOn(instance, 'convertCurrencyUsd')
    .mockResolvedValue({ usdAmount: 1 } as never);
  jest
    .spyOn(instance, 'convertCurrencyThb')
    .mockResolvedValue({ thbAmount: 1 } as never);
  return instance;
}

describe('member withdraw lists hide Solana internals (contract v0 §7.1, §8.3)', () => {
  it('POST /withdraw/list-check (listCheckWithdrawNew) projects Solana rows and leaves bank rows untouched', async () => {
    const bank = bankRow();
    const result = await service([solanaRow(), bank]).listCheckWithdrawNew(
      USER.toHexString(),
    );

    assertNoSolanaSecrets(result.withdrawList);
    expect(result.withdrawList[0]).toMatchObject({
      method: 'solana_usdc',
      status: 'pending',
      amount_total: 100,
      solana_claim_state: 'submitted',
      solana_cluster: 'devnet',
      solana_display_state: 'processing',
    });
    expect(result.withdrawList[1]).toBe(bank);
  });

  it('GET /withdraw (findAll) projects Solana rows', async () => {
    const result = await service([solanaRow()]).findAll(
      { page: 1, limit: 10 } as never,
      USER.toHexString(),
    );
    assertNoSolanaSecrets(result.data);
    expect(result.data[0]).toMatchObject({
      solana_claim_state: 'submitted',
      solana_display_state: 'processing',
    });
  });

  it('GET /withdraw/detail/:id (detailWithdraw) projects a Solana row', async () => {
    const row = solanaRow();
    const result = await service([row]).detailWithdraw(
      String(row._id),
      USER.toHexString(),
    );
    assertNoSolanaSecrets(result);
    expect(result).toMatchObject({ method: 'solana_usdc', status: 'pending' });
  });

  it('GET /withdraw/detail/:id still returns null for a missing row', async () => {
    await expect(
      service([]).detailWithdraw(
        new Types.ObjectId().toHexString(),
        USER.toHexString(),
      ),
    ).resolves.toBeNull();
  });
});
