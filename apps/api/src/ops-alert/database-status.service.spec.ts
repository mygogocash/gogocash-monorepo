import { Logger } from '@nestjs/common';

import { SCHEDULER_LOCK_KEY } from 'src/common/scheduler-lock/scheduler-lock.service';
import {
  PostgresAlertMonitor,
  type PostgresAlertEvent,
} from 'src/data-access/postgres/postgres-monitor';

import type {
  DatabaseStatusReader,
  DatabaseStatusSnapshot,
} from './database-status.reader';
import { DatabaseStatusService } from './database-status.service';

const GIB = 1024 * 1024 * 1024;
const MINE = 'owner-token-of-this-process';
const SOMEONE_ELSE = 'owner-token-of-another-process';

const ENV_KEYS = ['POSTGRES_STORAGE_LIMIT_GIB', 'SCHEDULER_LOCK_ENABLED'];

function snapshot(
  overrides: Partial<DatabaseStatusSnapshot> = {},
): DatabaseStatusSnapshot {
  return {
    lock: { ownerToken: MINE, expired: false },
    databaseSizeBytes: Math.round(0.1 * GIB),
    ...overrides,
  };
}

/** Answers with whatever a test last set, and remembers the keys it was asked for. */
class FakeReader implements DatabaseStatusReader {
  readonly keys: string[] = [];
  next: DatabaseStatusSnapshot | Error = snapshot();

  async read(lockKey: string): Promise<DatabaseStatusSnapshot> {
    this.keys.push(lockKey);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

function build(
  options: {
    holdsLock?: boolean;
    withMonitor?: boolean;
    withReader?: boolean;
  } = {},
) {
  const events: PostgresAlertEvent[] = [];
  const monitor = new PostgresAlertMonitor({
    onAlert: (event) => events.push(event),
  });
  const reader = new FakeReader();
  const lock = {
    ownerToken: MINE,
    held: options.holdsLock ?? true,
    isHeld(): boolean {
      return this.held;
    },
  };
  const service = new DatabaseStatusService(
    options.withMonitor === false ? null : monitor,
    options.withReader === false ? null : reader,
    lock,
  );
  return { service, monitor, reader, lock, events };
}

async function ticks(service: DatabaseStatusService, count: number) {
  for (let i = 0; i < count; i += 1) await service.checkAndFeed();
}

describe('DatabaseStatusService (#6431, part B)', () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    jest.restoreAllMocks();
  });

  describe('when there is nothing to feed', () => {
    it('reads nothing without a monitor or a reader, as on the Mongo store', async () => {
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '1';
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      const noMonitor = build({ withMonitor: false });
      const noReader = build({ withReader: false });

      await expect(noMonitor.service.checkAndFeed()).resolves.toBe('skipped');
      await expect(noReader.service.checkAndFeed()).resolves.toBe('skipped');
      expect(noMonitor.reader.keys).toEqual([]);
    });

    it('reads nothing while neither check is switched on', async () => {
      const { service, reader, events } = build();

      await expect(service.checkAndFeed()).resolves.toBe('skipped');
      expect(reader.keys).toEqual([]);
      expect(events).toEqual([]);
    });
  });

  describe('storage', () => {
    beforeEach(() => {
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '1';
    });

    it('raises pg.storage_or_cost_budget past 80% of the limit and clears it below 75%', async () => {
      const { service, reader, events } = build();

      reader.next = snapshot({ databaseSizeBytes: Math.round(0.85 * GIB) });
      await expect(service.checkAndFeed()).resolves.toBe('checked');
      // Between 75% and 80% it neither raises nor clears.
      reader.next = snapshot({ databaseSizeBytes: Math.round(0.78 * GIB) });
      await service.checkAndFeed();
      reader.next = snapshot({ databaseSizeBytes: Math.round(0.7 * GIB) });
      await service.checkAndFeed();

      expect(events.map((event) => [event.code, event.state])).toEqual([
        ['pg.storage_or_cost_budget', 'firing'],
        ['pg.storage_or_cost_budget', 'resolved'],
      ]);
      expect(events[0].message).toBe(
        'Database budget threshold exceeded (storage 85% of its limit).',
      );
      expect(events[1].message).toBe(
        'Database storage (70%) back within budget.',
      );
    });

    it('measures against a decimal limit', async () => {
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '0.5';
      const { service, reader, events } = build();

      reader.next = snapshot({ databaseSizeBytes: Math.round(0.45 * GIB) });
      await service.checkAndFeed();

      expect(events).toHaveLength(1);
      expect(events[0].message).toContain('storage 90% of its limit');
    });

    it.each(['abc', '0', '0.0', '-1', '1e3', '0x10', 'Infinity', '1,5'])(
      'turns the check off for the unusable limit %p and says so once, without repeating it',
      async (raw) => {
        process.env.POSTGRES_STORAGE_LIMIT_GIB = raw;
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { service, reader } = build();

        await expect(service.checkAndFeed()).resolves.toBe('skipped');
        await expect(service.checkAndFeed()).resolves.toBe('skipped');
        await expect(service.checkAndFeed()).resolves.toBe('skipped');

        expect(reader.keys).toEqual([]);
        expect(warn).toHaveBeenCalledTimes(1);
        const text = String(warn.mock.calls[0][0]);
        expect(text).toContain('POSTGRES_STORAGE_LIMIT_GIB');
        expect(text).not.toContain(raw);
      },
    );

    it('treats an empty value as not set, with no warning', async () => {
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '   ';
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const { service, reader } = build();

      await expect(service.checkAndFeed()).resolves.toBe('skipped');
      expect(reader.keys).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
    });

    it('does not feed storage when no limit is set, even though the lock check reads the database size too', async () => {
      delete process.env.POSTGRES_STORAGE_LIMIT_GIB;
      process.env.SCHEDULER_LOCK_ENABLED = '1';
      const { service, reader, monitor, events } = build();
      reader.next = snapshot({ databaseSizeBytes: 900 * GIB });

      await expect(service.checkAndFeed()).resolves.toBe('checked');

      expect(events).toEqual([]);
      expect(monitor.getState('pg.storage_or_cost_budget')).toBe('ok');
      expect(monitor.getMetrics().storagePercent).toBe(0);
    });
  });

  describe('scheduler lock', () => {
    beforeEach(() => {
      process.env.SCHEDULER_LOCK_ENABLED = '1';
    });

    it('raises pg.scheduler_lock_owner on the second bad check in a row, not the first, and clears on the next good one', async () => {
      const { service, reader, events } = build({ holdsLock: true });

      reader.next = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });
      await service.checkAndFeed();
      expect(events).toEqual([]);
      await service.checkAndFeed();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        code: 'pg.scheduler_lock_owner',
        state: 'firing',
      });
      expect(events[0].message).toContain('unexpected owner');

      reader.next = snapshot();
      await service.checkAndFeed();
      expect(events).toHaveLength(2);
      expect(events[1]).toMatchObject({
        code: 'pg.scheduler_lock_owner',
        state: 'resolved',
      });
    });

    it('starts the count again after a good check', async () => {
      const { service, reader, events } = build({ holdsLock: true });
      const bad = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });

      reader.next = bad;
      await service.checkAndFeed();
      reader.next = snapshot();
      await service.checkAndFeed();
      reader.next = bad;
      await service.checkAndFeed();

      expect(events).toEqual([]);
    });

    it('lets a process that does not hold the lock accept the owner on the row, so only a lease that ran out counts', async () => {
      const { service, reader, events } = build({ holdsLock: false });

      reader.next = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });
      await ticks(service, 3);
      expect(events).toEqual([]);

      reader.next = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: true },
      });
      await ticks(service, 2);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        code: 'pg.scheduler_lock_owner',
        state: 'firing',
      });
      expect(events[0].message).toContain('lease expired');
    });

    it('gives no verdict when the table has no row for the lock', async () => {
      const { service, reader, monitor, events } = build();
      reader.next = snapshot({ lock: null });

      await ticks(service, 4);

      expect(events).toEqual([]);
      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('ok');
      expect(monitor.getMetrics().schedulerLockHealthy).toBe(1);
    });

    it('does not look at the lock row where the lock is not switched on', async () => {
      delete process.env.SCHEDULER_LOCK_ENABLED;
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '1';
      const { service, reader, events } = build();
      reader.next = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: true },
      });

      await expect(service.checkAndFeed()).resolves.toBe('checked');
      await ticks(service, 2);

      expect(
        events.filter((e) => e.code === 'pg.scheduler_lock_owner'),
      ).toEqual([]);
    });

    it('never puts an owner token in what it raises', async () => {
      const { service, reader, events } = build({ holdsLock: true });
      reader.next = snapshot({
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });
      await ticks(service, 2);
      reader.next = snapshot();
      await service.checkAndFeed();

      expect(events).toHaveLength(2);
      const text = JSON.stringify(events);
      expect(text).not.toContain(MINE);
      expect(text).not.toContain(SOMEONE_ELSE);
    });
  });

  describe('both checks together', () => {
    beforeEach(() => {
      process.env.POSTGRES_STORAGE_LIMIT_GIB = '1';
      process.env.SCHEDULER_LOCK_ENABLED = '1';
    });

    it('reads once per check, with the scheduler lock key', async () => {
      const { service, reader } = build();

      await ticks(service, 2);

      expect(reader.keys).toEqual([SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_KEY]);
    });

    it('feeds both alerts from the one read', async () => {
      const { service, reader, events } = build({ holdsLock: true });
      reader.next = snapshot({
        databaseSizeBytes: Math.round(0.9 * GIB),
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });

      await ticks(service, 2);

      expect(events.map((event) => event.code).sort()).toEqual([
        'pg.scheduler_lock_owner',
        'pg.storage_or_cost_budget',
      ]);
      expect(reader.keys).toHaveLength(2);
    });

    it('a failed read feeds nothing: it neither clears an open alert nor restarts a lock count', async () => {
      const { service, reader, monitor, events } = build({ holdsLock: true });
      const bad = snapshot({
        databaseSizeBytes: Math.round(0.9 * GIB),
        lock: { ownerToken: SOMEONE_ELSE, expired: false },
      });

      reader.next = bad;
      await service.checkAndFeed(); // storage raises; the lock count is at 1
      reader.next = new Error('the database did not answer');
      await expect(service.checkAndFeed()).rejects.toThrow(
        'the database did not answer',
      );
      expect(monitor.getState('pg.storage_or_cost_budget')).toBe('firing');
      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('ok');

      reader.next = bad;
      await service.checkAndFeed(); // the lock count reaches 2

      expect(monitor.getState('pg.scheduler_lock_owner')).toBe('firing');
      expect(events.map((event) => event.state)).toEqual(['firing', 'firing']);
    });
  });
});
