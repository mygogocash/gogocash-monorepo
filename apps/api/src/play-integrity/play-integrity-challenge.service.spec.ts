import { createHash } from 'node:crypto';

import { Types } from 'mongoose';

import {
  PlayIntegrityChallengeService,
  hashPlayIntegrityNonce,
} from './play-integrity-challenge.service';
import { MongoPlayIntegrityAdapter } from './play-integrity.mongo.adapter';
import { PLAY_INTEGRITY_CHALLENGE_TTL_MS } from './schemas/play-integrity-challenge.schema';

const USER = '64b000000000000000000001';
const OTHER_USER = '64b000000000000000000002';
const NOW = new Date('2026-09-26T10:00:00.000Z');

type Row = Record<string, unknown>;

/**
 * Evaluates exactly the operators the service sends — equality (ObjectId by
 * value) and `$gt` on dates — so each "no match" case below is refused by the
 * FILTER, not by a hard-coded stub result.
 */
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, condition]) => {
    const value = row[key];
    if (condition instanceof Types.ObjectId) {
      return value instanceof Types.ObjectId && value.equals(condition);
    }
    if (condition && typeof condition === 'object' && '$gt' in condition) {
      return (
        value instanceof Date &&
        value.getTime() > ((condition as { $gt: Date }).$gt as Date).getTime()
      );
    }
    return value === condition;
  });
}

function makeModel() {
  const rows: Row[] = [];
  const model = {
    rows,
    create: jest.fn(async (doc: Row) => {
      const row = {
        ...doc,
        user_id: new Types.ObjectId(String(doc.user_id)),
        createdAt: NOW,
      };
      rows.push(row);
      return row;
    }),
    findOneAndUpdate: jest.fn((filter: Row, update: { $set: Row }, options) => {
      const exec = async () => {
        const row = rows.find((candidate) => matches(candidate, filter));
        if (!row) return null;
        Object.assign(row, update.$set);
        return options?.returnDocument === 'after' ? { ...row } : null;
      };
      return { exec };
    }),
  };
  return model;
}

function makeService() {
  const model = makeModel();
  const service = new PlayIntegrityChallengeService(
    new MongoPlayIntegrityAdapter(model as never, {} as never),
  );
  return { service, model };
}

describe('hashPlayIntegrityNonce', () => {
  it('is the SHA-256 hex of the unpadded nonce', () => {
    const nonce = 'A'.repeat(43);
    const expected = createHash('sha256').update(nonce).digest('hex');
    expect(hashPlayIntegrityNonce(nonce)).toBe(expected);
    expect(hashPlayIntegrityNonce(`${nonce}=`)).toBe(expected);
    expect(hashPlayIntegrityNonce(` ${nonce} `)).toBe(expected);
  });
});

describe('PlayIntegrityChallengeService.issue', () => {
  it('mints a 43-char unpadded base64url nonce and stores only its hash', async () => {
    const { service, model } = makeService();
    const result = await service.issue({
      userId: USER,
      action: 'withdraw.bank_transfer',
      idempotencyKey: 'bank-key-0001',
      now: NOW,
    });

    expect(result.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(result.expiresAt).toEqual(
      new Date(NOW.getTime() + PLAY_INTEGRITY_CHALLENGE_TTL_MS),
    );
    expect(model.create).toHaveBeenCalledTimes(1);
    const stored = model.create.mock.calls[0][0] as Row;
    expect(stored).toEqual({
      nonce_hash: hashPlayIntegrityNonce(result.nonce),
      user_id: expect.any(Types.ObjectId),
      action: 'withdraw.bank_transfer',
      idempotency_key: 'bank-key-0001',
      status: 'issued',
      expires_at: result.expiresAt,
    });
    expect(String(stored.user_id)).toBe(USER);
    expect(JSON.stringify(stored)).not.toContain(result.nonce);
  });

  it('given no idempotency key > then binds to member and action only', async () => {
    const { service, model } = makeService();
    await service.issue({ userId: USER, action: 'withdraw.method_create' });
    expect(model.create.mock.calls[0][0]).not.toHaveProperty('idempotency_key');
  });

  it('never repeats a nonce', async () => {
    const { service } = makeService();
    const nonces = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      nonces.add(
        (await service.issue({ userId: USER, action: 'withdraw.create' }))
          .nonce,
      );
    }
    expect(nonces.size).toBe(50);
  });
});

describe('PlayIntegrityChallengeService.consume', () => {
  async function issued(
    overrides: { action?: 'withdraw.bank_transfer'; key?: string } = {},
  ) {
    const ctx = makeService();
    const { nonce } = await ctx.service.issue({
      userId: USER,
      action: overrides.action ?? 'withdraw.bank_transfer',
      idempotencyKey: overrides.key,
      now: NOW,
    });
    return { ...ctx, nonce };
  }

  it('consumes a fresh nonce atomically and reports when it was issued', async () => {
    const { service, model, nonce } = await issued();
    const result = await service.consume({
      nonce,
      userId: USER,
      action: 'withdraw.bank_transfer',
      now: new Date(NOW.getTime() + 10_000),
    });

    expect(result).toEqual({ ok: true, challengeCreatedAt: NOW });
    const [filter, update, options] = model.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({
      nonce_hash: hashPlayIntegrityNonce(nonce),
      user_id: expect.any(Types.ObjectId),
      action: 'withdraw.bank_transfer',
      status: 'issued',
      expires_at: { $gt: new Date(NOW.getTime() + 10_000) },
    });
    expect(update).toEqual({
      $set: {
        status: 'consumed',
        consumed_at: new Date(NOW.getTime() + 10_000),
      },
    });
    expect(options).toEqual({ returnDocument: 'after' });
    expect(model.rows[0].status).toBe('consumed');
  });

  it('given the same nonce twice > then the replay is NONCE_INVALID', async () => {
    const { service, nonce } = await issued();
    const input = {
      nonce,
      userId: USER,
      action: 'withdraw.bank_transfer' as const,
      now: NOW,
    };
    expect((await service.consume(input)).ok).toBe(true);
    expect(await service.consume(input)).toEqual({
      ok: false,
      reason: 'NONCE_INVALID',
    });
  });

  it('given a nonce that was never issued > then NONCE_INVALID', async () => {
    const { service } = await issued();
    expect(
      await service.consume({
        nonce: 'Z'.repeat(43),
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_INVALID' });
  });

  it('given an expired nonce > then NONCE_INVALID and it stays unconsumed', async () => {
    const { service, model, nonce } = await issued();
    expect(
      await service.consume({
        nonce,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: new Date(NOW.getTime() + PLAY_INTEGRITY_CHALLENGE_TTL_MS),
      }),
    ).toEqual({ ok: false, reason: 'NONCE_INVALID' });
    expect(model.rows[0].status).toBe('issued');
  });

  it("given another member's nonce > then NONCE_INVALID and the owner's stays usable", async () => {
    const { service, nonce } = await issued();
    expect(
      await service.consume({
        nonce,
        userId: OTHER_USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_INVALID' });
    expect(
      (
        await service.consume({
          nonce,
          userId: USER,
          action: 'withdraw.bank_transfer',
          now: NOW,
        })
      ).ok,
    ).toBe(true);
  });

  it('given a nonce minted for another action > then NONCE_INVALID', async () => {
    const { service, nonce } = await issued();
    expect(
      await service.consume({
        nonce,
        userId: USER,
        action: 'withdraw.payout_details',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_INVALID' });
  });

  it('given a nonce bound to an Idempotency-Key > then only that key passes', async () => {
    const bound = await issued({ key: 'bank-key-0001' });
    expect(
      await bound.service.consume({
        nonce: bound.nonce,
        userId: USER,
        action: 'withdraw.bank_transfer',
        idempotencyKey: 'bank-key-9999',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_BINDING_MISMATCH' });

    const missing = await issued({ key: 'bank-key-0001' });
    expect(
      await missing.service.consume({
        nonce: missing.nonce,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_BINDING_MISMATCH' });

    const match = await issued({ key: 'bank-key-0001' });
    expect(
      (
        await match.service.consume({
          nonce: match.nonce,
          userId: USER,
          action: 'withdraw.bank_transfer',
          idempotencyKey: ' bank-key-0001 ',
          now: NOW,
        })
      ).ok,
    ).toBe(true);
  });

  it('given an invalid member id > then NONCE_INVALID without querying', async () => {
    const { service, model, nonce } = await issued();
    expect(
      await service.consume({
        nonce,
        userId: 'not-an-object-id',
        action: 'withdraw.bank_transfer',
        now: NOW,
      }),
    ).toEqual({ ok: false, reason: 'NONCE_INVALID' });
    expect(model.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given a store failure > then it propagates for the guard to classify', async () => {
    const { service, model, nonce } = await issued();
    model.findOneAndUpdate.mockReturnValueOnce({
      exec: () => Promise.reject(new Error('mongo down')),
    });
    await expect(
      service.consume({
        nonce,
        userId: USER,
        action: 'withdraw.bank_transfer',
        now: NOW,
      }),
    ).rejects.toThrow('mongo down');
  });
});
