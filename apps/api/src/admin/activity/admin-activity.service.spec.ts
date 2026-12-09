import { BadRequestException, Logger } from '@nestjs/common';
import { MAINTENANCE_WRITES_FROZEN_ENV } from 'src/common/maintenance-gate';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { ADMIN_ACTIVITY_PORT_PROVIDER } from './admin-activity.mongo.adapter';
import { AdminActivityPort } from './admin-activity.port';
import { AdminActivityService } from './admin-activity.service';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';

describe('AdminActivityService', () => {
  let service: AdminActivityService;
  let port: AdminActivityPort;
  let activityModel: {
    create: jest.Mock;
    find: jest.Mock;
    countDocuments: jest.Mock;
  };

  beforeEach(async () => {
    const leanExec = jest.fn().mockResolvedValue([]);
    const chain = {
      select: jest.fn().mockReturnThis(),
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
        ADMIN_ACTIVITY_PORT_PROVIDER,
        {
          provide: getModelToken(AdminActivityEvent.name),
          useValue: activityModel,
        },
      ],
    }).compile();

    service = moduleRef.get(AdminActivityService);
    port = moduleRef.get(AdminActivityPort);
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

  const REQUIRED_INPUT = {
    actor_type: 'admin' as const,
    actor_id: 'admin-1',
    actor_label: 'Synthetic Admin 1',
    action: 'wallet.adjusted',
    entity_type: 'wallet_adjustment',
    entity_id: 'adjustment-1',
    summary: 'Credited customer wallet',
  };

  it('appendRequired > given an idle session (no open transaction) > then the port gets the session itself and no token', async () => {
    const session = { id: 'audit-session' } as never;
    const insert = jest.spyOn(port, 'insertRequiredChange');

    await service.appendRequired(REQUIRED_INPUT, session);

    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ entity_id: 'adjustment-1' }),
      null,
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

  it('appendRequired > given a session with an open transaction > then the port gets its token and no session', async () => {
    const session = {
      id: 'audit-session',
      transaction: { isActive: true },
    } as never;
    const insert = jest.spyOn(port, 'insertRequiredChange');

    await service.appendRequired(REQUIRED_INPUT, session);

    expect(insert).toHaveBeenCalledTimes(1);
    const [row, tx, idleSession] = insert.mock.calls[0];
    expect(row).toEqual(expect.objectContaining({ entity_id: 'adjustment-1' }));
    expect(tx).toEqual(expect.objectContaining({ kind: 'transaction-token' }));
    expect(idleSession).toBeUndefined();
    // The token's session is the caller's: the insert rides its transaction.
    expect(activityModel.create).toHaveBeenCalledWith(
      [expect.objectContaining({ entity_id: 'adjustment-1' })],
      { session },
    );
  });

  it('appendRequired > given no session > then the port gets neither a token nor a session', async () => {
    const insert = jest.spyOn(port, 'insertRequiredChange');

    await service.appendRequired(REQUIRED_INPUT);

    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ entity_id: 'adjustment-1' }),
      null,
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

  // #4537: the program order notices a takeover from the event that caused
  // it (a pause, a switch-off), so the brand history can say why.
  describe('onAppended (#4537)', () => {
    const event = {
      actor_type: 'system' as const,
      action: 'catalogue.brand_hidden',
      entity_type: 'offer',
      entity_id: 'offer-1',
      summary: 'Involve paused Shopee TH - App',
      metadata: { brand_id: 'brand-1' },
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    it('given a saved event > then each listener hears it after the write, without the caller waiting', async () => {
      const heard: unknown[] = [];
      let created = false;
      activityModel.create.mockImplementation(async () => {
        created = true;
        return {};
      });
      service.onAppended((input) => {
        heard.push({ action: input.action, created });
      });

      await service.append(event);
      await flush();

      expect(heard).toEqual([
        { action: 'catalogue.brand_hidden', created: true },
      ]);
    });

    it('given a write that fails > then no listener hears it', async () => {
      const listener = jest.fn();
      service.onAppended(listener);
      activityModel.create.mockRejectedValue(new Error('mongo down'));

      await expect(service.append(event)).rejects.toThrow('mongo down');
      await flush();

      expect(listener).not.toHaveBeenCalled();
    });

    it('given a listener that throws > then the append still succeeds and the others still hear it', async () => {
      const other = jest.fn();
      service.onAppended(() => {
        throw new Error('listener broke');
      });
      service.onAppended(async () => {
        throw new Error('async listener broke');
      });
      service.onAppended(other);

      await expect(service.append(event)).resolves.toBeUndefined();
      await flush();

      expect(other).toHaveBeenCalledTimes(1);
    });

    it('given a transaction session > then listeners hear it only once the session ends, so they read what was committed', async () => {
      const listener = jest.fn();
      service.onAppended(listener);
      const handlers: Array<() => void> = [];
      const session = {
        once: jest.fn((name: string, fn: () => void) => {
          if (name === 'ended') handlers.push(fn);
        }),
      };

      await service.appendRequired(event, session as never);
      await flush();
      expect(listener).not.toHaveBeenCalled();

      handlers.forEach((fn) => fn());
      await flush();
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('given appendRequired without a session > then listeners hear it at once', async () => {
      const listener = jest.fn();
      service.onAppended(listener);

      await service.appendRequired(event);
      await flush();

      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('given a listener removed > then it hears nothing more', async () => {
      const listener = jest.fn();
      const stop = service.onAppended(listener);
      stop();

      await service.append(event);
      await flush();

      expect(listener).not.toHaveBeenCalled();
    });

    it('given an admin read > then no listener hears it (reads change nothing)', async () => {
      const listener = jest.fn();
      service.onAppended(listener);

      await service.appendRead({
        actor_id: 'admin-1',
        actor_label: 'ops@gogocash.com',
        action: 'user.balance_viewed',
        entity_type: 'user',
        entity_id: 'u1',
        summary: 'Viewed member balance',
      });
      await flush();

      expect(listener).not.toHaveBeenCalled();
    });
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
    // Equal redaction markers are not a change (#4176 LOW).
    expect(result.data[0].changes).toEqual([]);
  });

  it('list > adds changes[] from the same parser as the CSV export (#3960)', async () => {
    const leanExec = jest.fn().mockResolvedValue([
      {
        action: 'withdraw.status_changed',
        summary: 'Withdraw status pending to rejected',
        metadata: { from: 'pending', to: 'rejected', market: 'TH' },
      },
      {
        action: 'banner.note',
        summary: 'Summary only',
        metadata: { note: 'saved' },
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

    expect(result.data[0].changes).toEqual([
      {
        field: null,
        country: null,
        before: 'pending',
        after: 'rejected',
        before_unit: null,
        after_unit: null,
      },
    ]);
    expect(result.data[1].changes).toEqual([]);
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

  describe('appendRead and the write freeze (#6406 decision 3A)', () => {
    const saved = process.env[MAINTENANCE_WRITES_FROZEN_ENV];
    const input = {
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'user.list_viewed' as const,
      entity_type: 'user',
      entity_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      summary: 'Viewed customer list',
      metadata: {
        result_count: 2,
        query_kind: 'email',
        query_len: 17,
        subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
        email: 'alice@example.com',
      },
      via: 'webmcp' as const,
    };
    let log: jest.SpyInstance;

    beforeEach(() => {
      log = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    });
    afterEach(() => {
      log.mockRestore();
      if (saved === undefined)
        delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
      else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = saved;
    });

    it('switch on > logs one structured line and does not touch the database', async () => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      await service.appendRead(input);

      expect(activityModel.create).not.toHaveBeenCalled();
      const lines = log.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => line.startsWith('admin_read_audit_diverted '));
      expect(lines).toHaveLength(1);
      const logged = JSON.parse(
        lines[0].slice('admin_read_audit_diverted '.length),
      );
      expect(logged).toEqual({
        occurred_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        actor_type: 'admin',
        actor_id: 'admin-1',
        action: 'user.list_viewed',
        entity_type: 'user',
        entity_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
        summary: 'Viewed customer list',
        metadata: {
          result_count: 2,
          query_kind: 'email',
          query_len: 17,
          subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
        },
        access_kind: 'read',
        expire_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        via: 'webmcp',
      });
    });

    it('switch on > the line holds no email, no label and no unlisted metadata', async () => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      await service.appendRead(input);
      const text = log.mock.calls.map((call) => String(call[0])).join('\n');
      expect(text).not.toContain('alice@example.com');
      expect(text).not.toContain('ops@gogocash.com');
      expect(text).not.toContain('actor_label');
    });

    it('switch on > an unregistered action is still refused, and nothing is logged', async () => {
      process.env[MAINTENANCE_WRITES_FROZEN_ENV] = '1';
      await expect(
        service.appendRead({ ...input, action: 'nope.nope' as never }),
      ).rejects.toThrow(BadRequestException);
      expect(log).not.toHaveBeenCalled();
    });

    it.each([undefined, '', '0', 'true', ' 1'])(
      'switch %p (off) > writes the row as today and logs nothing',
      async (value) => {
        if (value === undefined)
          delete process.env[MAINTENANCE_WRITES_FROZEN_ENV];
        else process.env[MAINTENANCE_WRITES_FROZEN_ENV] = value;
        await service.appendRead(input);

        expect(log).not.toHaveBeenCalled();
        expect(activityModel.create).toHaveBeenCalledTimes(1);
        expect(activityModel.create).toHaveBeenCalledWith({
          occurred_at: expect.any(Date),
          actor_type: 'admin',
          actor_id: 'admin-1',
          actor_label: 'ops@gogocash.com',
          action: 'user.list_viewed',
          entity_type: 'user',
          entity_id: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          summary: 'Viewed customer list',
          metadata: {
            result_count: 2,
            query_kind: 'email',
            query_len: 17,
            subject_ids: ['aaaaaaaaaaaaaaaaaaaaaaaa'],
          },
          access_kind: 'read',
          expire_at: expect.any(Date),
          via: 'webmcp',
        });
      },
    );
  });

  it('appendRead > given a WebMCP read > then stores via webmcp on the row, outside metadata (#5706 S17)', async () => {
    await service.appendRead({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'withdraw.list_viewed',
      entity_type: 'withdraw',
      summary: 'Viewed withdrawal queue',
      metadata: { result_count: 1 },
      via: 'webmcp',
    });

    const written = activityModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(written).toMatchObject({
      access_kind: 'read',
      via: 'webmcp',
      metadata: { result_count: 1 },
    });
  });

  it('appendRead > given a page read > then the row has no via (#5706 S17)', async () => {
    await service.appendRead({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'withdraw.list_viewed',
      entity_type: 'withdraw',
      summary: 'Viewed withdrawal queue',
    });

    const written = activityModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(written).not.toHaveProperty('via');
  });

  it('appendRead > given a via outside the list > then stores none (#5706 S17)', async () => {
    await service.appendRead({
      actor_id: 'admin-1',
      actor_label: 'ops@gogocash.com',
      action: 'withdraw.list_viewed',
      entity_type: 'withdraw',
      summary: 'Viewed withdrawal queue',
      via: 'claude' as never,
    });

    const written = activityModel.create.mock.calls[0][0] as Record<
      string,
      unknown
    >;
    expect(written).not.toHaveProperty('via');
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

  it('list > brand_id matches the brand row and its programmes (#3982)', async () => {
    await service.list({
      page: 1,
      limit: 20,
      brand_id: 'brand-1',
      entity_type: 'brand',
    });
    expect(activityModel.find).toHaveBeenCalledWith({
      $or: [
        { entity_type: 'brand', entity_id: 'brand-1' },
        { 'metadata.brand_id': 'brand-1' },
        { 'metadata.subject_ids': 'brand-1' },
      ],
    });
  });

  it('list > applies the platform activity page filters, including an action the dropdown omits', async () => {
    await service.list({
      page: 2,
      limit: 20,
      action: 'wallet.adjusted',
      actor_id: 'admin-1',
      entity_id: 'returned item',
      from: '2026-11-01',
      to: '2026-11-10',
      include_reads: true,
    });

    expect(activityModel.find).toHaveBeenCalledWith({
      action: 'wallet.adjusted',
      actor_id: 'admin-1',
      $or: [
        { entity_id: 'returned item' },
        { 'metadata.subject_ids': 'returned item' },
      ],
      occurred_at: {
        $gte: new Date('2026-11-01'),
        $lte: new Date('2026-11-10'),
      },
    });
  });

  it.each([
    [{ page: 0 }, 'page'],
    [{ limit: 101 }, 'limit'],
    [{ from: 'not-a-date' }, 'from'],
    [{ to: 'not-a-date' }, 'to'],
    [{ from: '2026-02-01', to: '2026-01-01' }, 'range'],
    [{ search: 'x'.repeat(101) }, 'search'],
    [{ action: 'x'.repeat(201) }, 'action'],
    [{ entity_id: 'x'.repeat(201) }, 'entity_id'],
  ])('list > rejects unsafe %s query input', async (query, _field) => {
    await expect(service.list(query)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(activityModel.find).not.toHaveBeenCalled();
  });

  describe('exportCsv (#3960)', () => {
    const countryAccess = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    const exportQuery = {
      action: 'withdraw.status_changed',
      search: 'rejected',
      from: '2026-10-01T00:00:00.000Z',
      to: '2026-10-27T00:00:00.000Z',
      include_reads: true,
    };
    const exportRow = (overrides: Record<string, unknown> = {}) => ({
      _id: 'e1',
      occurred_at: new Date('2026-10-20T03:04:05.000Z'),
      actor_type: 'admin',
      actor_id: 'a1',
      actor_label: 'ops@gogocash.co',
      action: 'withdraw.status_changed',
      entity_type: 'withdraw',
      entity_id: 'w1',
      summary: 'Withdraw status pending to rejected',
      metadata: { from: 'pending', to: 'rejected', market: 'TH' },
      ...overrides,
    });
    const queryReturning = (rows: unknown[]) => {
      const exec = jest.fn().mockResolvedValue(rows);
      return {
        select: jest.fn().mockReturnThis(),
        sort: jest.fn().mockReturnThis(),
        skip: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        lean: jest.fn().mockReturnValue({ exec }),
        exec,
      };
    };
    const countReturning = (count: number) => ({
      exec: jest.fn().mockResolvedValue(count),
    });
    const refusalOf = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (error: unknown) => error,
      );

    it('takes the same filter as the list, with the same country scope', async () => {
      await service.list({ page: 1, limit: 20, ...exportQuery }, countryAccess);
      await service.exportCsv(exportQuery, countryAccess);

      const listFilter = activityModel.find.mock.calls[0][0];
      expect(listFilter).toMatchObject({
        'metadata.market': { $in: ['TH'] },
      });
      expect(activityModel.find.mock.calls[1][0]).toEqual(listFilter);
      expect(activityModel.countDocuments.mock.calls[1][0]).toEqual(listFilter);
    });

    it('redacts payout evidence files, and the bucket path never reaches the CSV', async () => {
      activityModel.find.mockReturnValueOnce(
        queryReturning([
          exportRow({
            action: 'withdraw.slip_updated',
            metadata: {
              slip_file: 'gs://bucket/slip.png',
              previous_slip_file: 'gs://bucket/old.png',
              return_evidence_file: 'gs://bucket/return.png',
              status: 'approved',
            },
          }),
        ]),
      );

      const { csv } = await service.exportCsv(exportQuery, countryAccess);

      expect(csv).toContain('[redacted]');
      expect(csv).not.toContain('gs://bucket');
    });

    it('sorts newest first, reads one row past the cap, and selects only the export columns', async () => {
      const chain = queryReturning([]);
      activityModel.find.mockReturnValueOnce(chain);

      await service.exportCsv(exportQuery, countryAccess);

      expect(chain.select).toHaveBeenCalledWith(
        'occurred_at actor_type actor_id actor_label action entity_type entity_id summary metadata access_kind via',
      );
      expect(chain.sort).toHaveBeenCalledWith({ occurred_at: -1 });
      expect(chain.limit).toHaveBeenCalledWith(10001);
    });

    it('carries via into the file, so an agent read is told from a page read (#5706 review r1 L6)', async () => {
      activityModel.find.mockReturnValueOnce(
        queryReturning([
          exportRow({
            _id: 'agent',
            action: 'user.list_viewed',
            access_kind: 'read',
            via: 'webmcp',
          }),
          exportRow({
            _id: 'page',
            action: 'user.list_viewed',
            access_kind: 'read',
          }),
        ]),
      );

      const { csv } = await service.exportCsv(exportQuery, countryAccess);

      const [, agent, page] = csv.split('\n');
      expect(agent).toContain(',user.list_viewed,read,withdraw,');
      expect(agent.endsWith(',webmcp')).toBe(true);
      expect(page).toContain(',user.list_viewed,read,withdraw,');
      expect(page.endsWith('}",')).toBe(true);
    });

    it('refuses more than 10,000 matches before it reads a row', async () => {
      activityModel.countDocuments.mockReturnValueOnce(countReturning(10001));

      const failure = await refusalOf(
        service.exportCsv(exportQuery, countryAccess),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).message).toContain(
        'Narrow the dates or filters',
      );
      expect(activityModel.find).not.toHaveBeenCalled();
    });

    it('refuses when the read returns more rows than the count allowed', async () => {
      activityModel.countDocuments.mockReturnValueOnce(countReturning(10000));
      activityModel.find.mockReturnValueOnce(
        queryReturning(
          Array.from({ length: 10001 }, (_, index) =>
            exportRow({ _id: `e${index}` }),
          ),
        ),
      );

      const failure = await refusalOf(
        service.exportCsv(exportQuery, countryAccess),
      );

      expect(failure).toBeInstanceOf(BadRequestException);
      expect((failure as BadRequestException).message).toContain(
        'Narrow the dates or filters',
      );
    });

    it('returns the CSV and the row count', async () => {
      activityModel.countDocuments.mockReturnValueOnce(countReturning(2));
      activityModel.find.mockReturnValueOnce(
        queryReturning([exportRow({ _id: 'e1' }), exportRow({ _id: 'e2' })]),
      );

      const result = await service.exportCsv(exportQuery, countryAccess);

      expect(result.rowCount).toBe(2);
      const lines = result.csv.split('\n');
      expect(lines).toHaveLength(4);
      expect(lines[1].startsWith('e1,')).toBe(true);
      expect(lines[2].startsWith('e2,')).toBe(true);
      expect(lines[3]).toBe('');
    });
  });

  describe('appendRequiredInTx with TransactionToken (PG / port-owned tx)', () => {
    it('passes a TransactionToken directly to port.insertRequiredChange without idleSession and invokes onAppended after write', async () => {
      const pgToken: TransactionToken = { kind: 'transaction-token' };
      const insert = jest
        .spyOn(port, 'insertRequiredChange')
        .mockResolvedValue(undefined);
      const events: string[] = [];
      const unsubscribe = service.onAppended((event) => {
        events.push(`${event.action}:${event.entity_id ?? ''}`);
      });

      await service.appendRequiredInTx(REQUIRED_INPUT, pgToken);
      unsubscribe();

      expect(insert).toHaveBeenCalledTimes(1);
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'wallet.adjusted',
          entity_id: 'adjustment-1',
        }),
        pgToken,
      );
      expect(insert.mock.calls[0]).toHaveLength(2);
      expect(events).toEqual(['wallet.adjusted:adjustment-1']);
    });

    it('passes null to port.insertRequiredChange when called without an active transaction', async () => {
      const insert = jest
        .spyOn(port, 'insertRequiredChange')
        .mockResolvedValue(undefined);

      await service.appendRequiredInTx(REQUIRED_INPUT, null);

      expect(insert).toHaveBeenCalledTimes(1);
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'wallet.adjusted',
          entity_id: 'adjustment-1',
        }),
        null,
      );
      expect(insert.mock.calls[0]).toHaveLength(2);
    });

    it('propagates port write failure and skips onAppended when TransactionToken write rejects', async () => {
      const pgToken: TransactionToken = { kind: 'transaction-token' };
      jest
        .spyOn(port, 'insertRequiredChange')
        .mockRejectedValue(new Error('pg write failed'));
      const onAppended = jest.fn();
      const unsubscribe = service.onAppended(onAppended);

      await expect(
        service.appendRequiredInTx(REQUIRED_INPUT, pgToken),
      ).rejects.toThrow('pg write failed');
      unsubscribe();

      expect(onAppended).not.toHaveBeenCalled();
    });
  });
});
