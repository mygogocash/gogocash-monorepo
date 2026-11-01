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
import {
  AdminMemberErasureService,
  MERGED_ERASURE_LINK_BROKEN_MESSAGE,
} from './admin-member-erasure.service';

const USER = '69520564e1e210338c1d2b87';
const NOW = new Date('2026-10-28T10:00:00.000Z');
const IN_30_DAYS = '2026-11-27T10:00:00.000Z';
const ACTOR = { id: 'admin-1', label: 'Owner' };

describe('AdminMemberErasureService (#4066, D20)', () => {
  const userModel = { findById: jest.fn(), findOneAndUpdate: jest.fn() };
  const adminActivity = { appendRequired: jest.fn() };
  const analytics = { capture: jest.fn() };
  const withTransaction = jest.fn(async (work: () => Promise<void>) => work());
  const endSession = jest.fn().mockResolvedValue(undefined);
  const session = { withTransaction, endSession };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  const service = new AdminMemberErasureService(
    userModel as never,
    connection as never,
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
    adminActivity.appendRequired.mockResolvedValue(undefined);
    analytics.capture.mockResolvedValue(undefined);
    userModel.findById.mockReturnValue(chain(untouched));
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
    expect(adminActivity.appendRequired).toHaveBeenCalledTimes(1);
    expect(adminActivity.appendRequired).toHaveBeenCalledWith(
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
      session,
    );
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
    });
    expect(connection.startSession).not.toHaveBeenCalled();
    expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    expect(analytics.capture).not.toHaveBeenCalled();
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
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
    adminActivity.appendRequired.mockRejectedValueOnce(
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
    });
    expect(adminActivity.appendRequired).not.toHaveBeenCalled();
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
    adminActivity.appendRequired.mockImplementation(async () => {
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
    adminActivity.appendRequired.mockImplementation(async () => {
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
   * #4336 slice C (#5165 L8): a closed (merged) account and the account it
   * was merged into are one person. The deletion starts on the kept account,
   * the one the member signs in to and can cancel from; the purge erases the
   * merged accounts with it.
   */
  describe('a closed (merged) account (#4336 slice C)', () => {
    const KEPT = '69520564e1e210338c1d2b88';
    const MIDDLE = '69520564e1e210338c1d2b89';

    /** `findById` answers by id from `rows`. */
    function accounts(rows: Record<string, unknown>[]) {
      userModel.findById.mockImplementation((id: unknown) =>
        chain(rows.find((row) => String(row._id) === String(id)) ?? null),
      );
    }

    it('given the requested account was merged > then the kept account deletion starts, and the event names both', async () => {
      accounts([
        { ...untouched, merged_into_user_id: new Types.ObjectId(KEPT) },
        { ...untouched, _id: new Types.ObjectId(KEPT) },
      ]);

      await expect(
        service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'scheduled',
        deletionScheduledFor: IN_30_DAYS,
        anonymizedAt: null,
      });
      const [filter] = userModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(KEPT);
      expect(userModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
      expect(adminActivity.appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          entity_id: KEPT,
          metadata: {
            deletion_scheduled_for: IN_30_DAYS,
            grace_days: 30,
            requested_user_id: USER,
            subject_ids: [USER],
          },
        }),
        session,
      );
      expect(analytics.capture).toHaveBeenCalledWith(
        'data_deletion_requested',
        expect.objectContaining({ userId: KEPT }),
        expect.anything(),
      );
    });

    it('given a chain (requested into B, B into C; one pointer a string) > then C deletion starts', async () => {
      accounts([
        { ...untouched, merged_into_user_id: MIDDLE },
        {
          ...untouched,
          _id: new Types.ObjectId(MIDDLE),
          merged_into_user_id: new Types.ObjectId(KEPT),
        },
        { ...untouched, _id: new Types.ObjectId(KEPT) },
      ]);

      await service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW);

      const [filter] = userModel.findOneAndUpdate.mock.calls[0];
      expect(String(filter._id)).toBe(KEPT);
    });

    it('given the kept account deletion already started > then its date is reported and nothing is written', async () => {
      accounts([
        { ...untouched, merged_into_user_id: new Types.ObjectId(KEPT) },
        {
          ...untouched,
          _id: new Types.ObjectId(KEPT),
          deletion_requested_at: new Date('2026-10-20T00:00:00.000Z'),
          deletion_scheduled_for: new Date('2026-11-19T00:00:00.000Z'),
        },
      ]);

      await expect(
        service.scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW),
      ).resolves.toEqual({
        status: 'already_scheduled',
        deletionScheduledFor: '2026-11-19T00:00:00.000Z',
        anonymizedAt: null,
      });
      expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given the kept account is outside the admin countries > then 403 and nothing is written', async () => {
      accounts([
        { ...untouched, merged_into_user_id: new Types.ObjectId(KEPT) },
        { ...untouched, _id: new Types.ObjectId(KEPT), market: 'MY' },
      ]);

      await expect(
        service.scheduleErasure(
          USER,
          ACTOR,
          { ...HQ_ACCESS, countrySet: ['TH'] },
          NOW,
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(connection.startSession).not.toHaveBeenCalled();
    });

    it.each([
      ['a malformed pointer', 'Somchai'],
      ['a pointer to no account', new Types.ObjectId()],
    ])(
      'given the requested account holds %s > then 409 with a plain message and nothing is written (#5165 L4)',
      async (_label, pointer) => {
        const errors = jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        accounts([{ ...untouched, merged_into_user_id: pointer }]);

        const error = await service
          .scheduleErasure(USER, ACTOR, HQ_ACCESS, NOW)
          .catch((caught: unknown) => caught);

        expect(error).toBeInstanceOf(ConflictException);
        expect((error as Error).message).toBe(
          MERGED_ERASURE_LINK_BROKEN_MESSAGE,
        );
        expect(connection.startSession).not.toHaveBeenCalled();
        expect(userModel.findOneAndUpdate).not.toHaveBeenCalled();
        errors.mockRestore();
      },
    );
  });
});
