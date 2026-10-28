import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { AdminMemberErasureService } from './admin-member-erasure.service';

const USER = '69520564e1e210338c1d2b87';
const NOW = new Date('2026-10-28T10:00:00.000Z');
const IN_30_DAYS = '2026-11-27T10:00:00.000Z';
const ACTOR = { id: 'admin-1', label: 'Owner' };

describe('AdminMemberErasureService (#4066, D20)', () => {
  const userModel = { findById: jest.fn(), findOneAndUpdate: jest.fn() };
  const adminActivity = { appendRequired: jest.fn() };
  const withTransaction = jest.fn(async (work: () => Promise<void>) => work());
  const endSession = jest.fn().mockResolvedValue(undefined);
  const session = { withTransaction, endSession };
  const connection = { startSession: jest.fn().mockResolvedValue(session) };
  const service = new AdminMemberErasureService(
    userModel as never,
    connection as never,
    adminActivity as never,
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
});
