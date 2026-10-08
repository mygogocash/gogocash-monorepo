import { createHmac } from 'node:crypto';

import { Types } from 'mongoose';

import { ErasureLedgerRecorder } from './erasure-ledger.recorder';

describe('ErasureLedgerRecorder', () => {
  const secret = 'k'.repeat(32);
  const previous = process.env.ERASURE_LEDGER_HMAC_SECRET;

  beforeEach(() => {
    process.env.ERASURE_LEDGER_HMAC_SECRET = secret;
  });

  afterEach(() => {
    if (previous === undefined) {
      delete process.env.ERASURE_LEDGER_HMAC_SECRET;
    } else {
      process.env.ERASURE_LEDGER_HMAC_SECRET = previous;
    }
  });

  it('upserts a value-free ledger row with keyed HMACs and is idempotent', async () => {
    const calls: unknown[] = [];
    const model = {
      updateOne: jest.fn(async (...args: unknown[]) => {
        calls.push(args);
        return { upsertedCount: calls.length === 1 ? 1 : 0 };
      }),
    };
    const recorder = new ErasureLedgerRecorder(model as never);
    const userId = new Types.ObjectId();
    const erasedAt = new Date('2026-10-08T00:00:00.000Z');

    await expect(
      recorder.recordAccountErasure({
        userId,
        email: 'Person@Example.INVALID',
        mobile: '0812345678',
        erasedAt,
      }),
    ).resolves.toBe('inserted');

    await expect(
      recorder.recordAccountErasure({
        userId,
        email: 'Person@Example.INVALID',
        mobile: '0812345678',
        erasedAt,
      }),
    ).resolves.toBe('exists');

    expect(model.updateOne).toHaveBeenCalledTimes(2);
    const [, update] = calls[0] as [
      unknown,
      { $setOnInsert: Record<string, unknown> },
    ];
    const inserted = update.$setOnInsert;
    expect(inserted.user_id).toEqual(userId);
    expect(inserted.stores_completed).toEqual(['mongo']);
    expect(inserted.email_hmac).toEqual(
      createHmac('sha256', secret)
        .update('person@example.invalid', 'utf8')
        .digest(),
    );
    expect(Buffer.isBuffer(inserted.email_hmac)).toBe(true);
    // Never stores plaintext.
    expect(JSON.stringify(inserted)).not.toMatch(/Person@Example/i);
    expect(JSON.stringify(inserted)).not.toMatch(/0812345678/);
  });

  it('skips when the HMAC secret is missing', async () => {
    delete process.env.ERASURE_LEDGER_HMAC_SECRET;
    const model = { updateOne: jest.fn() };
    const recorder = new ErasureLedgerRecorder(model as never);
    await expect(
      recorder.recordAccountErasure({
        userId: new Types.ObjectId(),
        erasedAt: new Date(),
      }),
    ).resolves.toBe('skipped');
    expect(model.updateOne).not.toHaveBeenCalled();
  });

  it('skips when the model is unbound', async () => {
    const recorder = new ErasureLedgerRecorder(undefined);
    await expect(
      recorder.recordAccountErasure({
        userId: new Types.ObjectId(),
        erasedAt: new Date(),
      }),
    ).resolves.toBe('skipped');
  });
});
