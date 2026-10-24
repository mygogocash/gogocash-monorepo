import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { AdminActivityService } from './admin-activity.service';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';

describe('AdminActivityService', () => {
  let service: AdminActivityService;
  let activityModel: {
    create: jest.Mock;
    find: jest.Mock;
    countDocuments: jest.Mock;
  };

  beforeEach(async () => {
    const leanExec = jest.fn().mockResolvedValue([]);
    const chain = {
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnValue({ exec: leanExec }),
      exec: leanExec,
    };
    activityModel = {
      create: jest.fn().mockResolvedValue({}),
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest.fn().mockReturnValue({
        exec: jest.fn().mockResolvedValue(0),
      }),
    };

    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        AdminActivityService,
        {
          provide: getModelToken(AdminActivityEvent.name),
          useValue: activityModel,
        },
      ],
    }).compile();

    service = moduleRef.get(AdminActivityService);
  });

  it('append > given valid event > then persists with occurred_at', async () => {
    await service.append({
      actor_type: 'admin',
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'withdraw.status_changed',
      entity_type: 'withdraw',
      entity_id: 'w1',
      summary: 'Withdraw rejected',
      metadata: { from: 'pending', to: 'rejected' },
    });

    expect(activityModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        action: 'withdraw.status_changed',
        entity_type: 'withdraw',
        entity_id: 'w1',
        summary: 'Withdraw rejected',
        occurred_at: expect.any(Date),
      }),
    );
  });

  it('append > given create throws > then propagates the failure', async () => {
    activityModel.create.mockRejectedValue(new Error('mongo down'));
    await expect(
      service.append({
        actor_type: 'system',
        action: 'wallet.adjusted',
        entity_type: 'wallet',
        summary: 'x',
      }),
    ).rejects.toThrow('mongo down');
  });

  it('appendRequired > writes through the supplied transaction session', async () => {
    const session = { id: 'audit-session' } as never;

    await service.appendRequired(
      {
        actor_type: 'admin',
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.com',
        action: 'wallet.adjusted',
        entity_type: 'wallet_adjustment',
        entity_id: 'adjustment-1',
        summary: 'Credited customer wallet',
      },
      session,
    );

    expect(activityModel.create).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          action: 'wallet.adjusted',
          entity_id: 'adjustment-1',
          occurred_at: expect.any(Date),
        }),
      ],
      { session },
    );
  });

  it('appendRequired > propagates persistence failure so the mutation aborts', async () => {
    activityModel.create.mockRejectedValue(new Error('mongo down'));

    await expect(
      service.appendRequired(
        {
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.com',
          action: 'admin_user.deleted',
          entity_type: 'admin_user',
          summary: 'Deleted admin',
        },
        {} as never,
      ),
    ).rejects.toThrow('mongo down');
  });

  it('list > given filters > then queries newest first with pagination', async () => {
    const result = await service.list({
      page: 2,
      limit: 10,
      action: 'withdraw.status_changed',
      search: 'rejected',
    });

    expect(activityModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'withdraw.status_changed',
        access_kind: { $ne: 'read' },
        $or: expect.any(Array),
      }),
    );
    expect(result).toEqual({ data: [], total: 0, page: 2, limit: 10 });
  });

  it('list > redacts payout-evidence metadata keys for viewers', async () => {
    const leanExec = jest.fn().mockResolvedValue([
      {
        action: 'withdraw.slip_updated',
        summary: 'Updated withdrawal payout evidence',
        metadata: {
          slip_file: 'gs://bucket/slip.png',
          previous_slip_file: 'gs://bucket/old.png',
          status: 'approved',
        },
      },
    ]);
    activityModel.find.mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnValue({ exec: leanExec }),
      exec: leanExec,
    });

    const result = await service.list({ page: 1, limit: 20 });

    expect(result.data[0].metadata).toEqual({
      slip_file: '[redacted]',
      previous_slip_file: '[redacted]',
      status: 'approved',
    });
  });

  it('list > redacts returned-transfer evidence like a payout slip (#3113)', async () => {
    const leanExec = jest.fn().mockResolvedValue([
      {
        action: 'withdraw.status_changed',
        summary: 'Withdraw status approved → returned',
        metadata: {
          from: 'approved',
          to: 'returned',
          return_evidence_file: 'gs://bucket/return.png',
        },
      },
    ]);
    activityModel.find.mockReturnValue({
      sort: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      limit: jest.fn().mockReturnThis(),
      lean: jest.fn().mockReturnValue({ exec: leanExec }),
      exec: leanExec,
    });

    const result = await service.list({ page: 1, limit: 20 });

    expect(result.data[0].metadata).toEqual({
      from: 'approved',
      to: 'returned',
      return_evidence_file: '[redacted]',
    });
  });

  it('list > accepts integer query-string pagination values', async () => {
    const result = await service.list({ page: '2', limit: '10' });

    expect(result).toMatchObject({ page: 2, limit: 10 });
  });

  it('list > given a country token > then only events tagged with that market remain', async () => {
    await service.list(
      { page: 1, limit: 20 },
      {
        scope: { kind: 'country', countryCodes: ['TH'] },
        countrySet: ['TH'],
      },
    );

    expect(activityModel.find).toHaveBeenCalledWith({
      access_kind: { $ne: 'read' },
      'metadata.market': { $in: ['TH'] },
    });
  });

  it('listEntityHistory > queries one entity and the named actions, newest first, writes only (#3479)', async () => {
    const result = await service.listEntityHistory({
      entity_type: 'user',
      entity_id: 'u1',
      actions: ['wallet.frozen', 'wallet.unfrozen'],
      page: '3',
      limit: '5',
    });

    const filter = {
      entity_type: 'user',
      entity_id: 'u1',
      action: { $in: ['wallet.frozen', 'wallet.unfrozen'] },
      access_kind: { $ne: 'read' },
    };
    expect(activityModel.find).toHaveBeenCalledWith(filter);
    expect(activityModel.countDocuments).toHaveBeenCalledWith(filter);
    const chain = activityModel.find.mock.results[0].value;
    expect(chain.sort).toHaveBeenCalledWith({ occurred_at: -1 });
    expect(chain.skip).toHaveBeenCalledWith(10);
    expect(chain.limit).toHaveBeenCalledWith(5);
    expect(result).toEqual({ rows: [], total: 0, page: 3, limit: 5 });
  });

  it('listEntityHistory > refuses a page size above the activity maximum', async () => {
    await expect(
      service.listEntityHistory({
        entity_type: 'user',
        entity_id: 'u1',
        actions: ['wallet.frozen'],
        limit: '101',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('appendRead > given a registered read action > then stamps access_kind and expire_at', async () => {
    await service.appendRead({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'user.list_viewed',
      entity_type: 'user',
      summary: 'Viewed customer list',
      metadata: {
        result_count: 2,
        query_kind: 'email',
        query_len: 17,
        subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
        email: 'alice@example.com',
      },
    });

    expect(activityModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        actor_type: 'admin',
        action: 'user.list_viewed',
        access_kind: 'read',
        expire_at: expect.any(Date),
        metadata: {
          result_count: 2,
          query_kind: 'email',
          query_len: 17,
          subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbbbbbb'],
        },
      }),
    );
    const written = activityModel.create.mock.calls[0][0] as {
      metadata: Record<string, unknown>;
    };
    expect(JSON.stringify(written.metadata)).not.toContain('alice@example.com');
  });

  it('appendRead > given a mutation action > then refuses so a caller cannot TTL a write', async () => {
    await expect(
      service.appendRead({
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.com',
        action: 'wallet.frozen' as never,
        entity_type: 'wallet',
        summary: 'nope',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(activityModel.create).not.toHaveBeenCalled();
  });

  it('list > excludes read events by default so Platform Activity stays a mutation log', async () => {
    await service.list({ page: 1, limit: 20 });

    expect(activityModel.find).toHaveBeenCalledWith({
      access_kind: { $ne: 'read' },
    });
  });

  it('list > includes reads when include_reads is set', async () => {
    await service.list({ page: 1, limit: 20, include_reads: true });

    expect(activityModel.find).toHaveBeenCalledWith({});
  });

  it('list > includes reads when filtering a read action or a subject id', async () => {
    await service.list({ page: 1, limit: 20, action: 'user.list_viewed' });
    expect(activityModel.find).toHaveBeenCalledWith({
      action: 'user.list_viewed',
    });

    activityModel.find.mockClear();
    await service.list({ page: 1, limit: 20, entity_id: 'u1' });
    expect(activityModel.find).toHaveBeenCalledWith({
      $or: [{ entity_id: 'u1' }, { 'metadata.subject_ids': 'u1' }],
    });
  });

  it.each([
    [{ page: 0 }, 'page'],
    [{ limit: 101 }, 'limit'],
    [{ from: 'not-a-date' }, 'from'],
    [{ from: '2026-02-01', to: '2026-01-01' }, 'range'],
    [{ search: 'x'.repeat(101) }, 'search'],
  ])('list > rejects unsafe %s query input', async (query, _field) => {
    await expect(service.list(query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(activityModel.find).not.toHaveBeenCalled();
  });
});
