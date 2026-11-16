import { MongoResendWebhookAdapter } from './resend-webhook.mongo.adapter';

/**
 * #6400 Part 3: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `resend-webhook.port.contract.mongo.spec.ts` and stays the authority.
 */
const ROW = {
  webhook_id: 'msg_1',
  event_type: 'email.delivered',
  occurred_at: new Date('2026-11-07T01:02:00.000Z'),
  outcome: 'unmatched' as const,
};

describe('MongoResendWebhookAdapter queries', () => {
  it('ensureStorage: createIndexes on the inbox and the sparse provider_message_id index on each ledger', async () => {
    const inbox = { createIndexes: jest.fn().mockResolvedValue(undefined) };
    const ledger = () => ({
      collection: { createIndex: jest.fn().mockResolvedValue('ok') },
    });
    const notifications = ledger();
    const opsAlerts = ledger();
    const port = new MongoResendWebhookAdapter(
      inbox as never,
      notifications as never,
      opsAlerts as never,
    );

    await expect(port.ensureStorage()).resolves.toBeUndefined();

    expect(inbox.createIndexes).toHaveBeenCalledWith();
    for (const { collection } of [notifications, opsAlerts]) {
      expect(collection.createIndex).toHaveBeenCalledTimes(1);
      expect(collection.createIndex).toHaveBeenCalledWith(
        { provider_message_id: 1 },
        { sparse: true },
      );
    }
  });

  it('ensureStorage: any one of the three failing throws', async () => {
    const fine = {
      collection: { createIndex: jest.fn().mockResolvedValue('ok') },
    };
    const failing = {
      collection: {
        createIndex: jest.fn().mockRejectedValue(new Error('down')),
      },
    };
    const inbox = { createIndexes: jest.fn().mockResolvedValue(undefined) };
    await expect(
      new MongoResendWebhookAdapter(
        inbox as never,
        fine as never,
        failing as never,
      ).ensureStorage(),
    ).rejects.toThrow('down');
  });

  it('findByWebhookId: findOne by webhook_id then lean, with no exec', async () => {
    const row = { webhook_id: 'msg_1', outcome: 'notification' };
    const lean = jest.fn().mockResolvedValue(row);
    const inbox = { findOne: jest.fn(() => ({ lean })) };
    const port = new MongoResendWebhookAdapter(
      inbox as never,
      {} as never,
      {} as never,
    );

    await expect(port.findByWebhookId('msg_1')).resolves.toBe(row);

    expect(inbox.findOne).toHaveBeenCalledWith({ webhook_id: 'msg_1' });
    expect(lean).toHaveBeenCalledTimes(1);
  });

  it('insertOnce: create(row) answers created', async () => {
    const inbox = { create: jest.fn().mockResolvedValue({}) };
    const port = new MongoResendWebhookAdapter(
      inbox as never,
      {} as never,
      {} as never,
    );

    await expect(port.insertOnce(ROW)).resolves.toEqual({ created: true });

    expect(inbox.create).toHaveBeenCalledWith(ROW);
  });

  it('insertOnce: a duplicate key error (11000) is created false, any other error is rethrown', async () => {
    const duplicate = Object.assign(new Error('E11000'), { code: 11000 });
    const other = Object.assign(new Error('boom'), { code: 11001 });
    const inbox = {
      create: jest
        .fn()
        .mockRejectedValueOnce(duplicate)
        .mockRejectedValueOnce(other),
    };
    const port = new MongoResendWebhookAdapter(
      inbox as never,
      {} as never,
      {} as never,
    );

    await expect(port.insertOnce(ROW)).resolves.toEqual({ created: false });
    await expect(port.insertOnce(ROW)).rejects.toBe(other);
  });
});
