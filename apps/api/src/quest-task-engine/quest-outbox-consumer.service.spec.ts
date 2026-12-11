import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { createFakeAdsStore } from 'src/ads/testing/fake-ads-store';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import { displayOnlyLedgerPrefix } from 'src/partner/partner-program.contract';
import { pointLedgerKeyFilter } from 'src/point/point-ledger-idempotency';

import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';
import { MongoQuestOutboxDrainAdapter } from './quest-outbox-drain.mongo.adapter';

describe('QuestOutboxConsumerService', () => {
  function service(progressError?: Error) {
    const leased = {
      _id: 'outbox-1',
      source_type: 'account_registration',
      source_event_id: 'account:user-1:created:v1',
      attempts: 1,
    };
    const session = {
      withTransaction: jest.fn(async (operation: () => Promise<void>) =>
        operation(),
      ),
      endSession: jest.fn().mockResolvedValue(undefined),
    };
    const connection = { startSession: jest.fn().mockResolvedValue(session) };
    const outboxModel = {
      findOneAndUpdate: jest.fn().mockResolvedValue(leased),
      findOne: jest.fn().mockResolvedValue(leased),
      updateOne: jest
        .fn()
        .mockResolvedValueOnce({ matchedCount: 1 })
        .mockResolvedValue({ matchedCount: 1 }),
    };
    const ingestionModel = {
      findOne: jest.fn().mockResolvedValue(null),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    // #6458 Part 2: the quotes fetched before the transaction opens.
    const eventFx = { seeded: 'event quotes' };
    const progress = {
      prefetchOutboxFx: jest.fn().mockResolvedValue(eventFx),
      applyOutboxInSession: progressError
        ? jest.fn().mockRejectedValue(progressError)
        : jest.fn().mockResolvedValue({ effect_count: 1 }),
      questCompletionSnapshot: jest.fn().mockResolvedValue({
        complete: false,
        tasks_completed: 0,
        points_awarded: 0,
      }),
    };
    const transactions = {
      enabled: true,
      assertReady: jest.fn().mockResolvedValue({ supported: true }),
    };
    const notifications = {
      dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
    };
    const analytics = {
      capture: jest.fn().mockResolvedValue(undefined),
    };
    const store = createFakeAdsStore(() => new Date());
    return {
      consumer: new QuestOutboxConsumerService(
        new MongoTransactionAdapter(connection as never),
        new MongoQuestOutboxDrainAdapter(
          outboxModel as never,
          ingestionModel as never,
          store.pointModel as never,
        ),
        progress as never,
        transactions as never,
        analytics as never,
        notifications as never,
      ),
      connection,
      session,
      eventFx,
      outboxModel,
      ingestionModel,
      progress,
      transactions,
      notifications,
      analytics,
      store,
    };
  }

  it('marks completion only after effects succeed in the same transaction', async () => {
    const mocks = service();
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.progress.applyOutboxInSession).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'outbox-1' }),
      expect.objectContaining({ kind: 'transaction-token' }),
      mocks.eventFx,
    );
    expect(mocks.outboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'leased' }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'completed' }),
      }),
      { session: mocks.session },
    );
  });

  it('leaves a failed effect retryable and never marks the event completed', async () => {
    const mocks = service(new Error('FX unavailable'));
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.outboxModel.updateOne).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'completed' }),
      }),
      expect.anything(),
    );
    expect(mocks.outboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'leased' }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'retryable' }),
      }),
    );
    expect(mocks.ingestionModel.updateOne).toHaveBeenCalled();
  });

  it('fetches the quote after the lease and before the transaction opens (#6458 Part 2)', async () => {
    const mocks = service();
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.progress.prefetchOutboxFx).toHaveBeenCalledTimes(1);
    expect(mocks.progress.prefetchOutboxFx).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'outbox-1' }),
    );
    const [leaseOrder] =
      mocks.outboxModel.findOneAndUpdate.mock.invocationCallOrder;
    const [prefetchOrder] =
      mocks.progress.prefetchOutboxFx.mock.invocationCallOrder;
    const [transactionOrder] =
      mocks.session.withTransaction.mock.invocationCallOrder;
    expect(leaseOrder).toBeLessThan(prefetchOrder);
    expect(prefetchOrder).toBeLessThan(transactionOrder);
  });

  it("hands the same quotes to every attempt of the driver's retry and fetches once (#6458 Part 2)", async () => {
    const mocks = service();
    // The driver runs the callback again on a transient error.
    mocks.session.withTransaction.mockImplementation(
      async (operation: () => Promise<void>) => {
        await operation();
        await operation();
      },
    );
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.progress.prefetchOutboxFx).toHaveBeenCalledTimes(1);
    expect(mocks.progress.applyOutboxInSession).toHaveBeenCalledTimes(2);
    for (const call of mocks.progress.applyOutboxInSession.mock.calls) {
      expect(call[2]).toBe(mocks.eventFx);
    }
  });

  it('leaves the row retryable with the same back-off when the quote fetch throws, and opens no transaction (#6458 Part 2)', async () => {
    const mocks = service();
    mocks.progress.prefetchOutboxFx.mockRejectedValue(
      new Error('rate source down'),
    );
    const started = Date.now();
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    const ended = Date.now();
    expect(mocks.session.withTransaction).not.toHaveBeenCalled();
    expect(mocks.progress.applyOutboxInSession).not.toHaveBeenCalled();
    expect(mocks.outboxModel.updateOne).toHaveBeenCalledWith(
      { _id: 'outbox-1', status: 'leased', lease_token: expect.any(String) },
      {
        $set: {
          status: 'retryable',
          available_at: expect.any(Date),
          last_error: 'rate source down',
        },
        $unset: { lease_token: 1, lease_expires_at: 1 },
      },
    );
    const retryAt = (
      mocks.outboxModel.updateOne.mock.calls[0][1] as {
        $set: { available_at: Date };
      }
    ).$set.available_at.getTime();
    // attempts 1: the first back-off step, 1 s.
    expect(retryAt).toBeGreaterThanOrEqual(started + 1_000);
    expect(retryAt).toBeLessThanOrEqual(ended + 1_000);
    // #6403 Part 3c-1: the run opens its session after the fetch, so a
    // failed fetch starts none.
    expect(mocks.connection.startSession).not.toHaveBeenCalled();
  });

  it('drains regardless of CRON_ENABLED — v2 jobs are governed only by QUEST_TASK_V2_ENABLED', async () => {
    const originalCronEnabled = process.env.CRON_ENABLED;
    process.env.CRON_ENABLED = 'false';
    try {
      const mocks = service();
      mocks.outboxModel.findOneAndUpdate.mockResolvedValue(null as never);

      await mocks.consumer.scheduledDrain();

      expect(mocks.outboxModel.findOneAndUpdate).toHaveBeenCalled();
    } finally {
      if (originalCronEnabled === undefined) delete process.env.CRON_ENABLED;
      else process.env.CRON_ENABLED = originalCronEnabled;
    }
  });

  it('does not claim source work while task-v2 is disabled', async () => {
    const mocks = service();
    mocks.transactions.enabled = false;
    await expect(mocks.consumer.drainOne()).resolves.toBe(false);
    expect(mocks.outboxModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('does not overwrite or duplicate a terminal ingestion row while recording lease failure', async () => {
    const mocks = service(new Error('base repair conflict'));
    mocks.ingestionModel.findOne.mockResolvedValue({
      _id: 'ingestion-1',
      status: 'completed',
    });
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.ingestionModel.updateOne).not.toHaveBeenCalled();
  });

  it('uses a terminal-status CAS when a nonterminal row can finish after the read', async () => {
    const mocks = service(new Error('expired lease'));
    mocks.ingestionModel.findOne.mockResolvedValue({
      _id: 'ingestion-1',
      status: 'processing',
    });

    await expect(mocks.consumer.drainOne()).resolves.toBe(true);

    expect(mocks.ingestionModel.updateOne).toHaveBeenCalledWith(
      {
        _id: 'ingestion-1',
        status: { $nin: ['completed', 'ignored', 'quarantined'] },
      },
      { $set: { status: 'retryable', error_code: 'expired lease' } },
    );
  });

  // ---------------------------------------------------------------------------
  // quest.points_earned notification.
  //
  // Dispatched by the consumer AFTER the award transaction commits, never inside
  // applyOutboxInSession. Two reasons: withTransaction re-runs its callback on a
  // transient error (so an in-session dispatch would fire per attempt), and an
  // aborted transaction would have emailed points that were rolled back.
  // ---------------------------------------------------------------------------
  describe('quest.points_earned notification', () => {
    const awardedEffect = (overrides: Record<string, unknown> = {}) => ({
      quest_id: 'quest-1',
      task_key: 'spend-500',
      scope_key: 'user:68bf99fed9667685c1637607',
      completed: true,
      ledger_type: 'add',
      ledger_key: 'quest:quest-1:task:spend-500:user:68bf99fed9667685c1637607',
      beneficiary_user_id: '68bf99fed9667685c1637607',
      points_awarded: 500,
      ...overrides,
    });

    it('given a committed award > then dispatches keyed on the point-ledger idempotency key', async () => {
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [awardedEffect()],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.notifications.dispatch).toHaveBeenCalledWith({
        userId: '68bf99fed9667685c1637607',
        event: 'quest.points_earned',
        // The SAME key that stops the point ledger double-paying stops the email
        // double-sending, so money and mail can never disagree on the count.
        occurrenceId:
          'quest:quest-1:task:spend-500:user:68bf99fed9667685c1637607',
        vars: { points: '500', reference: 'quest-1' },
      });
    });

    it('given a compensating reversal > then no points email is dispatched', async () => {
      // A 'remove' ledger row is a clawback (the conversion reversed). "You
      // earned 500 points" would be the exact opposite of what happened.
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [awardedEffect({ ledger_type: 'remove' })],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given progress advanced without an award > then no points email is dispatched', async () => {
      // Partial progress on a spend_target writes no ledger row. Emailing here
      // would claim points that were never credited.
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [
          {
            quest_id: 'quest-1',
            task_key: 'spend-500',
            scope_key: 'user:68bf99fed9667685c1637607',
            completed: false,
          },
        ],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the transaction was rolled back > then no points email is dispatched', async () => {
      // The award never committed, so nothing was earned. This is the case an
      // in-session dispatch would have got wrong.
      const mocks = service(new Error('FX unavailable'));

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.notifications.dispatch).not.toHaveBeenCalled();
    });

    it('given the mail transport throws > then the outbox row stays completed', async () => {
      // The points are already durably credited. A mail outage must not push a
      // completed outbox row back to retryable, which would re-run the effects.
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [awardedEffect()],
      });
      mocks.notifications.dispatch.mockRejectedValue(
        new Error('mail exploded'),
      );

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.outboxModel.updateOne).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          $set: expect.objectContaining({ status: 'retryable' }),
        }),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Quest analytics — post-commit only, never from applyEffect.
  // ---------------------------------------------------------------------------
  describe('quest analytics', () => {
    const awardedEffect = (overrides: Record<string, unknown> = {}) => ({
      quest_id: 'quest-1',
      task_key: 'spend-500',
      scope_key: 'user:68bf99fed9667685c1637607',
      completed: true,
      ledger_type: 'add',
      ledger_key: 'quest:quest-1:task:spend-500:user:68bf99fed9667685c1637607',
      beneficiary_user_id: '68bf99fed9667685c1637607',
      points_awarded: 500,
      ...overrides,
    });

    it('given a committed task completion > then emits quest_task_completed after commit', async () => {
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [awardedEffect()],
      });
      mocks.progress.questCompletionSnapshot = jest.fn().mockResolvedValue({
        complete: false,
        tasks_completed: 1,
        points_awarded: 500,
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'quest_task_completed',
        expect.objectContaining({
          userId: '68bf99fed9667685c1637607',
          distinctId: '68bf99fed9667685c1637607',
        }),
        { quest_id: 'quest-1', task_id: 'spend-500' },
      );
      expect(mocks.analytics.capture).not.toHaveBeenCalledWith(
        'quest_completed',
        expect.anything(),
        expect.anything(),
      );
    });

    it('given the quest is fully complete > then also emits quest_completed', async () => {
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [awardedEffect()],
      });
      mocks.progress.questCompletionSnapshot = jest.fn().mockResolvedValue({
        complete: true,
        tasks_completed: 2,
        points_awarded: 750,
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.analytics.capture).toHaveBeenCalledWith(
        'quest_completed',
        expect.objectContaining({
          userId: '68bf99fed9667685c1637607',
        }),
        {
          quest_id: 'quest-1',
          tasks_completed: 2,
          points_awarded: 750,
        },
      );
    });

    it('given the transaction was rolled back > then no quest analytics are emitted', async () => {
      const mocks = service(new Error('FX unavailable'));

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.analytics.capture).not.toHaveBeenCalled();
    });

    it('given progress advanced without completing a task > then no quest analytics', async () => {
      const mocks = service();
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [
          {
            quest_id: 'quest-1',
            task_key: 'spend-500',
            beneficiary_user_id: '68bf99fed9667685c1637607',
            completed: false,
          },
        ],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(mocks.analytics.capture).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // #4012: a reversed plain task award takes its rewarded-ad double back after
  // the event commits, so a double minted during the reversal is caught too.
  // ---------------------------------------------------------------------------
  describe('rewarded-ad double reversal after commit (#4012)', () => {
    const QUEST = '65c000000000000000000003';
    const MEMBER = '68bf99fed9667685c1637607';
    const IDENTITY = `quest:${QUEST}:task:task_alpha:user:${MEMBER}`;
    const DOUBLE_KEY = `ad_double:v1:${IDENTITY}`;

    const removedEffect = (ledgerKey: string) => ({
      quest_id: QUEST,
      task_key: 'task_alpha',
      scope_key: `user:${MEMBER}`,
      completed: false,
      ledger_type: 'remove',
      ledger_key: ledgerKey,
      beneficiary_user_id: MEMBER,
      points_awarded: 30,
    });

    const seedDouble = (store: ReturnType<typeof service>['store']) =>
      store.points.insert({
        user_id: new Types.ObjectId(MEMBER),
        point: 30,
        conversion_id: 0,
        type: 'add',
        action: 'quest_task_ad_double',
        idempotency_key: DOUBLE_KEY,
      });

    /** The committed award and reversal of epoch 0: the state the pass reads. */
    const seedCommittedReversal = (
      store: ReturnType<typeof service>['store'],
    ) => {
      for (const [key, type] of [
        [`${IDENTITY}:epoch:0`, 'add'],
        [`${IDENTITY}:epoch:0:compensation`, 'remove'],
      ] as const) {
        store.points.insert({
          user_id: new Types.ObjectId(MEMBER),
          point: 30,
          conversion_id: 0,
          type,
          action: 'quest_task_v2',
          idempotency_key: key,
        });
      }
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('given a committed removal of a plain task whose double exists > then the double is reversed after the commit, with no session', async () => {
      const mocks = service();
      seedDouble(mocks.store);
      seedCommittedReversal(mocks.store);
      const updateOne = jest.spyOn(mocks.store.pointModel, 'updateOne');
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [removedEffect(`${IDENTITY}:epoch:0:compensation`)],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(
        mocks.store.points.docs.filter(
          (row) => row.idempotency_key === `${DOUBLE_KEY}:compensation`,
        ),
      ).toEqual([
        expect.objectContaining({
          type: 'remove',
          point: 30,
          action: 'quest_task_ad_double',
        }),
      ]);
      expect(updateOne).toHaveBeenCalledWith(
        pointLedgerKeyFilter(`${DOUBLE_KEY}:compensation`),
        expect.anything(),
        { upsert: true },
      );
      expect(updateOne.mock.invocationCallOrder[0]).toBeGreaterThan(
        mocks.session.endSession.mock.invocationCallOrder[0],
      );
    });

    it('given a replayed reversal of epoch 0 after epoch 1 was re-earned and doubled > then the live double is not reversed', async () => {
      const mocks = service();
      seedCommittedReversal(mocks.store);
      // Epoch 1 is re-earned and live. The double is one per identity, so the
      // double it earned is the very row the replayed epoch-0 removal names.
      mocks.store.points.insert({
        user_id: new Types.ObjectId(MEMBER),
        point: 30,
        conversion_id: 0,
        type: 'add',
        action: 'quest_task_v2',
        idempotency_key: `${IDENTITY}:epoch:1`,
      });
      seedDouble(mocks.store);
      // A replayed outbox row answers with its stored outcome, so the epoch-0
      // removal is applied again after the award was doubled.
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        duplicate: true,
        effect_count: 1,
        effects: [removedEffect(`${IDENTITY}:epoch:0:compensation`)],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(
        mocks.store.points.docs.filter(
          (row) => row.idempotency_key === `${DOUBLE_KEY}:compensation`,
        ),
      ).toEqual([]);
    });

    it('given an award (add) > then no double is looked up', async () => {
      const mocks = service();
      const findOne = jest.spyOn(mocks.store.pointModel, 'findOne');
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [
          { ...removedEffect(`${IDENTITY}:epoch:0`), ledger_type: 'add' },
        ],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(findOne).not.toHaveBeenCalled();
    });

    it.each([
      [
        'a referral pair',
        `quest:${QUEST}:task:task_alpha:referrer:${MEMBER}:referee:64b000000000000000000009:epoch:0:compensation`,
      ],
      [
        'a partner display-only award',
        `${displayOnlyLedgerPrefix('acme')}quest:${QUEST}:task:task_alpha:user:${MEMBER}:epoch:0:compensation`,
      ],
    ])(
      'given %s removed > then no double is looked up',
      async (_label, ledgerKey) => {
        const mocks = service();
        const findOne = jest.spyOn(mocks.store.pointModel, 'findOne');
        mocks.progress.applyOutboxInSession.mockResolvedValue({
          effect_count: 1,
          effects: [removedEffect(ledgerKey)],
        });

        await expect(mocks.consumer.drainOne()).resolves.toBe(true);

        expect(findOne).not.toHaveBeenCalled();
      },
    );

    it('given the double reversal fails > then the drain still succeeds and logs the outbox id and error name only', async () => {
      const mocks = service();
      seedDouble(mocks.store);
      seedCommittedReversal(mocks.store);
      jest
        .spyOn(mocks.store.pointModel, 'findOne')
        .mockRejectedValueOnce(new Error('ledger unavailable'));
      const error = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [removedEffect(`${IDENTITY}:epoch:0:compensation`)],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(error).toHaveBeenCalledWith(
        'rewarded_ads_double_reverse_after_commit_failed outbox=outbox-1 error=Error',
      );
    });

    it('given the double reversal row is written here > then one reversal warning is logged', async () => {
      const mocks = service();
      seedDouble(mocks.store);
      seedCommittedReversal(mocks.store);
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [removedEffect(`${IDENTITY}:epoch:0:compensation`)],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(
        warn.mock.calls.filter(
          ([message]) =>
            message === 'rewarded_ads_double_reversed_after_commit',
        ),
      ).toHaveLength(1);
    });

    it('given the double was already reversed > then no reversal warning is logged', async () => {
      const mocks = service();
      seedDouble(mocks.store);
      seedCommittedReversal(mocks.store);
      mocks.store.points.insert({
        user_id: new Types.ObjectId(MEMBER),
        point: 30,
        conversion_id: 0,
        type: 'remove',
        action: 'quest_task_ad_double',
        idempotency_key: `${DOUBLE_KEY}:compensation`,
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      mocks.progress.applyOutboxInSession.mockResolvedValue({
        effect_count: 1,
        effects: [removedEffect(`${IDENTITY}:epoch:0:compensation`)],
      });

      await expect(mocks.consumer.drainOne()).resolves.toBe(true);

      expect(
        warn.mock.calls.filter(
          ([message]) =>
            message === 'rewarded_ads_double_reversed_after_commit',
        ),
      ).toEqual([]);
    });
  });
});
