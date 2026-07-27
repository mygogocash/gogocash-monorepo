import { QuestOutboxConsumerService } from './quest-outbox-consumer.service';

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
    const progress = {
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
    return {
      consumer: new QuestOutboxConsumerService(
        connection as never,
        outboxModel as never,
        ingestionModel as never,
        progress as never,
        transactions as never,
        analytics as never,
        notifications as never,
      ),
      session,
      outboxModel,
      ingestionModel,
      progress,
      transactions,
      notifications,
      analytics,
    };
  }

  it('marks completion only after effects succeed in the same transaction', async () => {
    const mocks = service();
    await expect(mocks.consumer.drainOne()).resolves.toBe(true);
    expect(mocks.progress.applyOutboxInSession).toHaveBeenCalledWith(
      expect.objectContaining({ _id: 'outbox-1' }),
      mocks.session,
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
});
