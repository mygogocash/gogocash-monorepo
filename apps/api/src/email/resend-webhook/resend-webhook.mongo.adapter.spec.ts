import { MongoResendWebhookAdapter } from './resend-webhook.mongo.adapter';

/**
 * #6400 Parts 3 and 25a: what the adapter sends, call for call, checked in CI with no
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

  describe('the ledger writes and read (#6400 Part 25a), as the service sent them before the move', () => {
    const AT = new Date('2026-11-07T01:02:00.000Z');
    const FILTER = { provider_message_id: 'em-1', channel: 'email' };
    const ledger = (matchedCount = 1) => ({
      updateOne: jest.fn().mockResolvedValue({ matchedCount }),
    });

    it.each([
      ['recordMemberOutcome', 'notification'],
      ['recordOpsAlertOutcome', 'ops'],
    ] as const)(
      '%s: updateOne(filter, { $min, $set }) on its own ledger only, with no options, the details in order',
      async (method, own) => {
        const notification = ledger();
        const ops = ledger();
        const port = new MongoResendWebhookAdapter(
          {} as never,
          notification as never,
          ops as never,
        );

        await expect(
          port[method]('em-1', {
            field: 'bounced_at',
            at: AT,
            bounceType: 'Permanent',
            bounceSubType: 'General',
            failedReason: 'quota',
            suppressedType: 'OnAccountSuppressionList',
          }),
        ).resolves.toBe('matched');

        const [mine, theirs] =
          own === 'notification' ? [notification, ops] : [ops, notification];
        expect(theirs.updateOne).not.toHaveBeenCalled();
        expect(mine.updateOne).toHaveBeenCalledTimes(1);
        const args = mine.updateOne.mock.calls[0] as unknown[];
        expect(args).toEqual([
          FILTER,
          {
            $min: { 'provider_outcome.bounced_at': AT },
            $set: {
              'provider_outcome.bounce_type': 'Permanent',
              'provider_outcome.bounce_sub_type': 'General',
              'provider_outcome.failed_reason': 'quota',
              'provider_outcome.suppressed_type': 'OnAccountSuppressionList',
            },
          },
        ]);
        expect(Object.keys(args[0] as object)).toEqual([
          'provider_message_id',
          'channel',
        ]);
        expect(Object.keys((args[1] as { $set: object }).$set)).toEqual([
          'provider_outcome.bounce_type',
          'provider_outcome.bounce_sub_type',
          'provider_outcome.failed_reason',
          'provider_outcome.suppressed_type',
        ]);
      },
    );

    it.each(['recordMemberOutcome', 'recordOpsAlertOutcome'] as const)(
      '%s: sends no $set when no detail is non-empty, and reads matchedCount 0 as unmatched',
      async (method) => {
        const model = ledger(0);
        const port = new MongoResendWebhookAdapter(
          {} as never,
          model as never,
          model as never,
        );

        await expect(
          port[method]('em-1', {
            field: 'delivered_at',
            at: AT,
            bounceType: '',
          }),
        ).resolves.toBe('unmatched');

        expect(model.updateOne).toHaveBeenCalledWith(FILTER, {
          $min: { 'provider_outcome.delivered_at': AT },
        });
        expect(model.updateOne.mock.calls[0]).toHaveLength(2);
      },
    );

    it.each(['recordMemberOutcome', 'recordOpsAlertOutcome'] as const)(
      '%s: a store failure is rethrown as it came',
      async (method) => {
        const down = new Error('down');
        const model = { updateOne: jest.fn().mockRejectedValue(down) };
        const port = new MongoResendWebhookAdapter(
          {} as never,
          model as never,
          model as never,
        );
        await expect(
          port[method]('em-1', { field: 'delivered_at', at: AT }),
        ).rejects.toBe(down);
      },
    );

    it('findMemberSend: a store failure is rethrown as it came', async () => {
      const down = new Error('down');
      const lean = jest.fn().mockRejectedValue(down);
      const notification = {
        findOne: jest.fn(() => ({ select: jest.fn(() => ({ lean })) })),
      };
      const port = new MongoResendWebhookAdapter(
        {} as never,
        notification as never,
        {} as never,
      );
      await expect(port.findMemberSend('em-1')).rejects.toBe(down);
    });

    it('findMemberSend: findOne(filter) on the member ledger, select the three fields, then lean, with no exec', async () => {
      const row = { _id: 'r1', user_id: 'u1' };
      const lean = jest.fn().mockResolvedValue(row);
      const select = jest.fn(() => ({ lean }));
      const notification = { findOne: jest.fn(() => ({ select })) };
      const ops = { findOne: jest.fn() };
      const port = new MongoResendWebhookAdapter(
        {} as never,
        notification as never,
        ops as never,
      );

      await expect(port.findMemberSend('em-1')).resolves.toBe(row);

      expect(notification.findOne).toHaveBeenCalledWith(FILTER);
      expect(notification.findOne.mock.calls[0]).toHaveLength(1);
      expect(select).toHaveBeenCalledWith({
        user_id: 1,
        sent_at: 1,
        createdAt: 1,
      });
      expect(lean).toHaveBeenCalledWith();
      expect(ops.findOne).not.toHaveBeenCalled();
    });
  });
});
