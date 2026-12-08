import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { projectEventPayload } from '@gogocash/analytics-schema';
import { Types } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminMemberErasureService } from './admin-member-erasure.service';
import { MongoAdminMemberErasureAdapter } from './admin-member-erasure.mongo.adapter';
import {
  mongoSessionOf,
  MongoTransactionAdapter,
} from 'src/data-access/transaction.mongo.adapter';

const USER = '69520564e1e210338c1d2b87';
const NOW = new Date('2026-10-28T10:00:00.000Z');
const IN_30_DAYS = '2026-11-27T10:00:00.000Z';
const ACTOR = { id: 'admin-1', label: 'Owner' };

describe('AdminMemberErasureService (#4066, D20)', () => {
  const userModel = {
    findById: jest.fn(),
    findOneAndUpdate: jest.fn(),
    // #4336: the accounts merged into the requested one. None unless a test
    // says so.
    find: jest.fn(),
    updateMany: jest.fn(),
  };
  const adminActivity = { appendRequiredInTx: jest.fn() };
  let lastActivitySession: unknown;
  const analytics = { capture: jest.fn() };
  const withTransaction = jest.fn(async (work: () => Promise<void>) => work());
  const endSession = jest.fn().mockResolvedValue(undefined);
  const session = { withTransaction, endSession };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  const service = new AdminMemberErasureService(
    new MongoAdminMemberErasureAdapter(userModel as never),
    new MongoTransactionAdapter(connection as never),
    adminActivity as never,
    analytics as never,
  );

  const chain = (row: Record<string, unknown> | null) => ({
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(row),
  });
  const untouched = {
    _id: new Types.ObjectId(USER),
    market: 'TH',
    deletion_requested_at: null,
    deletion_scheduled_for: null,
    anonymized_at: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    connection.startSession.mockResolvedValue(session);
    withTransaction.mockImplementation(async (work: () => Promise<void>) =>
      work(),
    );
    lastActivitySession = undefined;
    adminActivity.appendRequiredInTx.mockImplementation(async (_row, tx) => {
      lastActivitySession = tx ? mongoSessionOf(tx) : undefined;
    });
    analytics.capture.mockResolvedValue(undefined);
    userModel.findById.mockReturnValue(chain(untouched));
    userModel.find.mockReturnValue({ exec: jest.fn().mockResolvedValue([]) });
    userModel.updateMany.mockResolvedValue({ modifiedCount: 0 });
    userModel.findOneAndUpdate.mockResolvedValue({
      ...untouched,
      deletion_requested_at: NOW,
      deletion_scheduled_for: new Date(IN_30_DAYS),
    });
  });

  it('given an untouched member > then it starts the member flow deletion and records one activity event in the same transaction', async () => {
    const result = await service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW);

    expect(result).toEqual({
      status: 'scheduled',
      deletionScheduledFor: IN_30_DAYS,
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    const [filter, update, options] = userModel.findOneAndUpdate.mock.calls[0];
    expect(String(filter._id)).toBe(USER);
    expect(filter).toEqual({
      _id: expect.anything(),
      deletion_requested_at: null,
    });
    expect(update).toEqual({
      deletion_requested_at: NOW,
      deletion_scheduled_for: new Date(IN_30_DAYS),
    });
    expect(options).toEqual({ returnDocument: 'after', session });
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'Owner',
        action: 'user.erasure_scheduled',
        entity_type: 'user',
        entity_id: USER,
        summary: 'Scheduled personal data deletion in 30 days',
        metadata: { deletion_scheduled_for: IN_30_DAYS, grace_days: 30 },
      },
      expect.anything(),
    );
    expect(lastActivitySession).toBe(session);
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it('given a member who already asked > then their date is kept and nothing is written', async () => {
    userModel.findById.mockReturnValue(
      chain({
        ...untouched,
        deletion_requested_at: new Date('2026-10-20T00:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-11-19T00:00:00.000Z'),
      }),
    );

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      status: 'already_scheduled',
      deletionScheduledFor: '2026-11-19T00:00:00.000Z',
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('given an anonymized member > then it reports already_deleted and writes nothing', async () => {
    userModel.findById.mockReturnValue(
      chain({
        ...untouched,
        deletion_requested_at: new Date('2026-09-01T00:00:00.000Z'),
        deletion_scheduled_for: new Date('2026-10-01T00:00:00.000Z'),
        anonymized_at: new Date('2026-10-01T20:00:00.000Z'),
      }),
    );

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      status: 'already_deleted',
      deletionScheduledFor: '2026-10-01T00:00:00.000Z',
      anonymizedAt: '2026-10-01T20:00:00.000Z',
      mergedAccountIds: [],
    });
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('given an unknown member > then 404 and nothing is written', async () => {
    userModel.findById.mockReturnValue(chain(null));

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).rejects.toThrow(NotFoundException);
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('given a malformed id > then 400 before any read', async () => {
    await expect(
      service.scheduleErasure('abc', ACTOR, HQ_ACCESS, NOW),
    ).rejects.toThrow(BadRequestException);
    expect(userModel.findById).not.toHaveBeenCalled();
  });

  it('given a member outside the admin countries > then 403 before any write', async () => {
    await expect(
      service.scheduleErasure(
        USER,
        ACTOR,
        { ...HQ_ACCESS, countrySet: ['MY'] },
        NOW,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(connection.startSession).not.toHaveBeenCalled();
  });

  it('given the activity record cannot be written > then the call fails and reports nothing scheduled', async () => {
    adminActivity.appendRequiredInTx.mockRejectedValueOnce(
      new Error('activity store down'),
    );

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).rejects.toThrow('activity store down');
    expect(analytics.capture).not.toHaveBeenCalled();
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it('given the member asked in the same moment > then it reports their schedule and writes no event', async () => {
    userModel.findById
      .mockReturnValueOnce(chain(untouched))
      .mockReturnValueOnce(
        chain({
          ...untouched,
          deletion_requested_at: new Date('2026-10-28T09:59:59.000Z'),
          deletion_scheduled_for: new Date('2026-11-27T09:59:59.000Z'),
        }),
      );
    userModel.findOneAndUpdate.mockResolvedValueOnce(null);

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      status: 'already_scheduled',
      deletionScheduledFor: '2026-11-27T09:59:59.000Z',
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('given the state changed again in that moment > then 409', async () => {
    userModel.findById
      .mockReturnValueOnce(chain(untouched))
      .mockReturnValueOnce(chain(untouched));
    userModel.findOneAndUpdate.mockResolvedValueOnce(null);

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).rejects.toThrow(ConflictException);
  });

  // #4422: the driver's withTransaction runs the callback again when the
  // commit fails with a transient error, and the first attempt's writes roll
  // back. The stand-in in beforeEach runs the work once, so it could not tell
  // a transaction from none.
  const failFirstCommit =
    (steps: string[] = []) =>
    async (work: () => Promise<void>) => {
      await work();
      steps.push('commit failed');
      await work();
      steps.push('committed');
    };

  it('given the first commit fails > then the retry writes the request and its activity event again inside the transaction (#4422)', async () => {
    const steps: string[] = [];
    userModel.findOneAndUpdate.mockImplementation(async () => {
      steps.push('write');
      return {
        ...untouched,
        deletion_requested_at: NOW,
        deletion_scheduled_for: new Date(IN_30_DAYS),
      };
    });
    adminActivity.appendRequiredInTx.mockImplementation(async () => {
      steps.push('activity');
    });
    withTransaction.mockImplementationOnce(failFirstCommit(steps));

    const result = await service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW);

    expect(steps).toEqual([
      'write',
      'activity',
      'commit failed',
      'write',
      'activity',
      'committed',
    ]);
    expect(result).toEqual({
      status: 'scheduled',
      deletionScheduledFor: IN_30_DAYS,
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    expect(endSession).toHaveBeenCalledTimes(1);
  });

  it('given the first attempt wrote but the member asked before the retry > then it reports their schedule, not its own rolled-back one (#4422)', async () => {
    userModel.findById
      .mockReturnValueOnce(chain(untouched))
      .mockReturnValueOnce(
        chain({
          ...untouched,
          deletion_requested_at: new Date('2026-10-28T10:00:01.000Z'),
          deletion_scheduled_for: new Date('2026-11-27T10:00:01.000Z'),
        }),
      );
    userModel.findOneAndUpdate
      .mockResolvedValueOnce({
        ...untouched,
        deletion_requested_at: NOW,
        deletion_scheduled_for: new Date(IN_30_DAYS),
      })
      .mockResolvedValueOnce(null);
    withTransaction.mockImplementationOnce(failFirstCommit());

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      status: 'already_scheduled',
      deletionScheduledFor: '2026-11-27T10:00:01.000Z',
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    expect(analytics.capture).not.toHaveBeenCalled();
  });

  it('given it starts the deletion > then it sends the member path data_deletion_requested event with only the member id and the scope (#4422)', async () => {
    await service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW);

    expect(analytics.capture).toHaveBeenCalledTimes(1);
    expect(analytics.capture).toHaveBeenCalledWith(
      'data_deletion_requested',
      { userId: USER, distinctId: USER, platform: 'api' },
      { request_id: USER, scope: 'account' },
    );
    // Every key is on the event's EVENT_PAYLOAD_KEYS allowlist, so the server
    // projection drops none of them.
    const [, , props] = analytics.capture.mock.calls[0];
    expect(
      projectEventPayload('data_deletion_requested', props, { side: 'server' }),
    ).toEqual(props);
  });

  it('given the first commit fails and the retry commits > then the event goes out once, after the commit (#4422)', async () => {
    const steps: string[] = [];
    adminActivity.appendRequiredInTx.mockImplementation(async () => {
      steps.push('activity');
    });
    analytics.capture.mockImplementation(async () => {
      steps.push('analytics');
    });
    withTransaction.mockImplementationOnce(failFirstCommit(steps));

    await service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW);

    expect(steps).toEqual([
      'activity',
      'commit failed',
      'activity',
      'committed',
      'analytics',
    ]);
  });

  it('given capture rejects > then the deletion is still scheduled and the log names no member (#4422)', async () => {
    const message = `posthog down for ${USER}`;
    analytics.capture.mockRejectedValueOnce(new Error(message));
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);

    await expect(
      service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
    ).resolves.toEqual({
      status: 'scheduled',
      deletionScheduledFor: IN_30_DAYS,
      anonymizedAt: null,
      mergedAccountIds: [],
    });
    await new Promise((resolve) => setImmediate(resolve));
    const logged = JSON.stringify(errors.mock.calls);
    expect(logged).toContain(
      'Analytics emit failed for data_deletion_requested',
    );
    expect(logged).toContain('Error');
    expect(logged).not.toContain(USER);
    expect(logged).not.toContain(message);
    errors.mockRestore();
  });

  /**
   * #4336, founder answer 3 B (1 Nov 2026), replacing "both ways" from the
   * #5165 L8 note, and review round 2 (MR2-1, L-a, L-c). Deleting the KEPT
   * account also schedules the live accounts merged into it, read by id
   * from its `merged_account_ids` list, as its followers; the answer names
   * them. Deleting a CLOSED account deletes only it.
   */
  describe('merged accounts (#4336, founder answer 3 B)', () => {
    const KEPT = '69520564e1e210338c1d2b88';
    const CLOSED = '69520564e1e210338c1d2b89';
    const CLOSED_OF_CLOSED = '69520564e1e210338c1d2b8a';
    let rows: Record<string, unknown>[];

    /**
     * `findById` answers by id; `find` answers reads by `_id` only. Review
     * round 2 MR2-1: any other `find` would search the whole collection, so
     * the fake refuses it.
     */
    function accounts(list: Record<string, unknown>[]) {
      rows = list;
      userModel.findById.mockImplementation((id: unknown) =>
        chain(rows.find((row) => String(row._id) === String(id)) ?? null),
      );
      userModel.find.mockImplementation((filter: Record<string, unknown>) => {
        const ids = (filter._id as { $in?: unknown[] } | undefined)?.$in;
        if (!ids || Object.keys(filter).length !== 1) {
          throw new Error(`unexpected users scan: ${JSON.stringify(filter)}`);
        }
        const hits = rows.filter((row) =>
          ids.some((id) => String(id) === String(row._id)),
        );
        return { exec: jest.fn().mockResolvedValue(hits) };
      });
    }

    it('given the requested account is the kept one > then the accounts merged into it (straight and along a chain, read by id from its list) are scheduled as its followers in the same transaction, and the answer and the event name them', async () => {
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED_OF_CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED_OF_CLOSED),
          // #2867: a pointer stored as the hex string counts too.
          merged_into_user_id: CLOSED,
        },
      ]);

      await expect(
        service.scheduleErasure(KEPT, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'scheduled',
        deletionScheduledFor: IN_30_DAYS,
        anonymizedAt: null,
        mergedAccountIds: [CLOSED, CLOSED_OF_CLOSED],
      });
      const [filter] = userModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(KEPT);
      expect(userModel.updateMany).toHaveBeenCalledTimes(1);
      const [manyFilter, manyUpdate, manyOptions] =
        userModel.updateMany.mock.calls[0];
      expect(manyFilter).toEqual({
        _id: {
          $in: [
            new Types.ObjectId(CLOSED),
            new Types.ObjectId(CLOSED_OF_CLOSED),
          ],
        },
        deletion_requested_at: null,
        anonymized_at: null,
      });
      expect(manyUpdate).toEqual({
        $set: {
          deletion_requested_at: NOW,
          deletion_scheduled_for: new Date(IN_30_DAYS),
          deletion_follows_user_id: new Types.ObjectId(KEPT),
        },
      });
      expect(manyOptions).toEqual({ session });
      expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_id: KEPT,
          metadata: {
            deletion_scheduled_for: IN_30_DAYS,
            grace_days: 30,
            merged_account_ids: [CLOSED, CLOSED_OF_CLOSED],
            subject_ids: [CLOSED, CLOSED_OF_CLOSED],
          },
        }),
        expect.anything(),
      );
      expect(lastActivitySession).toBe(session);
    });

    it('given the kept account lists nothing (before B2 writes the lists) > then only it is scheduled, with no read of other accounts', async () => {
      accounts([{ ...untouched, _id: new Types.ObjectId(KEPT) }]);

      await expect(
        service.scheduleErasure(KEPT, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toMatchObject({ status: 'scheduled', mergedAccountIds: [] });
      expect(userModel.find).not.toHaveBeenCalled();
      expect(userModel.updateMany).not.toHaveBeenCalled();
    });

    it('given the requested account is a closed one > then only it is scheduled, never the account it was merged into', async () => {
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
        },
      ]);

      await expect(
        service.scheduleErasure(CLOSED, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'scheduled',
        deletionScheduledFor: IN_30_DAYS,
        anonymizedAt: null,
        mergedAccountIds: [],
      });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter] = userModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(CLOSED);
      expect(userModel.updateMany).not.toHaveBeenCalled();
      expect(analytics.capture).toHaveBeenCalledWith(
        'data_deletion_requested',
        expect.objectContaining({ userId: CLOSED }),
        expect.anything(),
      );
    });

    // Review round 2 L-c: A into C, then C into K. Deleting C deletes only C.
    it('given the requested closed account has an account merged into it (a chain) > then only it is scheduled, not the account below it', async () => {
      accounts([
        { ...untouched, _id: new Types.ObjectId(KEPT) },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED_OF_CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED_OF_CLOSED),
          merged_into_user_id: new Types.ObjectId(CLOSED),
        },
      ]);

      await expect(
        service.scheduleErasure(CLOSED, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toMatchObject({ status: 'scheduled', mergedAccountIds: [] });
      expect(userModel.find).not.toHaveBeenCalled();
      expect(userModel.updateMany).not.toHaveBeenCalled();
    });

    it('given the requested closed account holds a malformed pointer > then only it is scheduled (nothing is forwarded or cascaded)', async () => {
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: 'Somchai',
          merged_account_ids: [new Types.ObjectId(CLOSED_OF_CLOSED)],
        },
        // Review round 3 MR3-7: a real account behind the listed id, pointing
        // back, so treating the malformed pointer as "kept" would schedule it.
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED_OF_CLOSED),
          merged_into_user_id: new Types.ObjectId(CLOSED),
        },
      ]);

      const result = await service.scheduleErasure(
        CLOSED,
        ACTOR,
        HQ_ACCESS,
        NOW,
      );

      expect(result).toMatchObject({
        status: 'scheduled',
        mergedAccountIds: [],
      });
      const [filter] = userModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(CLOSED);
      expect(userModel.updateMany).not.toHaveBeenCalled();
    });

    it('given an account listed on the kept one that does not point at it > then it is not scheduled with it', async () => {
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(),
        },
      ]);

      await expect(
        service.scheduleErasure(KEPT, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toMatchObject({ status: 'scheduled', mergedAccountIds: [] });
      expect(userModel.updateMany).not.toHaveBeenCalled();
      errors.mockRestore();
    });

    it('given the kept account deletion already started > then its date is reported with the accounts merged into it, and nothing is written', async () => {
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          deletion_requested_at: new Date('2026-10-20T00:00:00.000Z'),
          deletion_scheduled_for: new Date('2026-11-19T00:00:00.000Z'),
          merged_account_ids: [new Types.ObjectId(CLOSED)],
        },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
        },
      ]);

      await expect(
        service.scheduleErasure(KEPT, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'already_scheduled',
        deletionScheduledFor: '2026-11-19T00:00:00.000Z',
        anonymizedAt: null,
        mergedAccountIds: [CLOSED],
      });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(userModel.updateMany).not.toHaveBeenCalled();
    });

    // Review round 3 MR3-3: the admin's delete of a closed account whose
    // deletion only followed its kept account's becomes that account's own,
    // so a cancel on the kept account can no longer take it back.
    it('given a closed account whose deletion follows its kept account > then the follow mark is cleared in one transaction with the activity entry, and it answers scheduled', async () => {
      const due = new Date('2026-11-27T10:00:00.000Z');
      accounts([
        { ...untouched, _id: new Types.ObjectId(KEPT) },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
          deletion_requested_at: NOW,
          deletion_scheduled_for: due,
          deletion_follows_user_id: new Types.ObjectId(KEPT),
        },
      ]);

      await expect(
        service.scheduleErasure(CLOSED, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'scheduled',
        deletionScheduledFor: due.toISOString(),
        anonymizedAt: null,
        mergedAccountIds: [],
      });
      expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      const [filter, update, options] =
        userModel.findOneAndUpdate.mock.calls[0];
      expect(filter).toEqual({
        _id: new Types.ObjectId(CLOSED),
        anonymized_at: null,
        deletion_follows_user_id: new Types.ObjectId(KEPT),
      });
      expect(update).toEqual({ $unset: { deletion_follows_user_id: '' } });
      expect(options).toEqual({ returnDocument: 'after', session });
      expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_id: CLOSED,
          action: 'user.erasure_scheduled',
          metadata: expect.objectContaining({
            no_longer_follows_user_id: KEPT,
          }),
        }),
        expect.anything(),
      );
      expect(lastActivitySession).toBe(session);
    });

    it('control: a closed account with its own deletion (no follow mark) > then already_scheduled, nothing written', async () => {
      accounts([
        { ...untouched, _id: new Types.ObjectId(KEPT) },
        {
          ...untouched,
          _id: new Types.ObjectId(CLOSED),
          merged_into_user_id: new Types.ObjectId(KEPT),
          deletion_requested_at: NOW,
          deletion_scheduled_for: new Date(IN_30_DAYS),
        },
      ]);

      await expect(
        service.scheduleErasure(CLOSED, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toMatchObject({ status: 'already_scheduled' });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(connection.startSession).not.toHaveBeenCalled();
    });

    it('given the closed-account read fails > then the call fails and nothing is scheduled', async () => {
      accounts([
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          merged_account_ids: [new Types.ObjectId(CLOSED)],
        },
      ]);
      userModel.find.mockReturnValue({
        exec: jest.fn().mockRejectedValue(new Error('mongo down')),
      });

      await expect(
        service.scheduleErasure(KEPT, ACTOR, HQ_ACCESS, NOW),
      ).rejects.toThrow('mongo down');
      expect(connection.startSession).not.toHaveBeenCalled();
    });
  });
});
