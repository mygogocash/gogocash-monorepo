import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import {
  AdminNotificationPort,
  type MarkReadResult,
} from './admin-notification.port';
import { AdminNotificationService } from './admin-notification.service';

/**
 * #6402 Part 9: `AdminNotificationService` on a stub port, with no model at
 * all. The service now reaches the store only through `AdminNotificationPort`,
 * so a service that took a model again could not even be built here, and a
 * call that went round the port (which sends the same command, so no
 * recording can see it) has nothing to call. Each test pins what the service
 * itself decides: the bucket cap, the caller's market set, which ids it asks
 * names for, when it reads the read marks, the clock it stamps a mark with,
 * and the lines it logs.
 */

const ADMIN_ID = 'admin-1';
const AS_SUPERADMIN = { role: 'superadmin' } as const;
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const W1 = '6402a1000000000000000001';
const W2 = '6402a1000000000000000002';
const W3 = '6402a1000000000000000003';
const M1 = '6402e5000000000000000001';
const M2 = '6402e5000000000000000002';
const O1 = '6402b2000000000000000001';

function stubPort() {
  return {
    pendingWithdrawals: jest.fn().mockResolvedValue([]),
    pendingReviewOffers: jest.fn().mockResolvedValue([]),
    stuckReservations: jest.fn().mockResolvedValue([]),
    onHoldConversions: jest.fn().mockResolvedValue([]),
    openMissingOrderClaims: jest.fn().mockResolvedValue([]),
    memberNames: jest.fn().mockResolvedValue([]),
    readItemKeys: jest.fn().mockResolvedValue([]),
    markRead: jest
      .fn()
      .mockResolvedValue({ outcome: 'marked', inserted: 0 } as MarkReadResult),
    ensureReadIndex: jest.fn().mockResolvedValue('ready'),
  };
}

async function serviceOver(port: ReturnType<typeof stubPort>) {
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminNotificationService,
      { provide: AdminNotificationPort, useValue: port },
    ],
  }).compile();
  return moduleRef.get(AdminNotificationService);
}

describe('AdminNotificationService on its port (#6402 Part 9)', () => {
  let port: ReturnType<typeof stubPort>;
  let service: AdminNotificationService;
  let errors: jest.SpyInstance;
  let logs: jest.SpyInstance;

  beforeEach(async () => {
    port = stubPort();
    service = await serviceOver(port);
    errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    logs = jest
      .spyOn(Logger.prototype, 'log')
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  describe('list', () => {
    it("reads every bucket through the port, capped at 50, in the caller's market set", async () => {
      await service.list({}, ADMIN_ID, TH_ACCESS, AS_SUPERADMIN);
      expect(port.pendingWithdrawals).toHaveBeenCalledWith(['TH'], 50);
      expect(port.pendingReviewOffers).toHaveBeenCalledWith(['TH'], 50);
      expect(port.stuckReservations).toHaveBeenCalledWith(50);
      expect(port.onHoldConversions).toHaveBeenCalledWith(50);
      expect(port.openMissingOrderClaims).toHaveBeenCalledWith(50);
    });

    it('reads every market for head office', async () => {
      await service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);
      expect(port.pendingWithdrawals).toHaveBeenCalledWith('all', 50);
      expect(port.pendingReviewOffers).toHaveBeenCalledWith('all', 50);
    });

    it('reads nothing at all for an admin assigned no country', async () => {
      await expect(
        service.list(
          {},
          ADMIN_ID,
          { scope: { kind: 'country', countryCodes: [] }, countrySet: [] },
          AS_SUPERADMIN,
        ),
      ).resolves.toEqual({ items: [], unreadCount: 0, hasMore: false });
      for (const method of Object.values(port)) {
        expect(method).not.toHaveBeenCalled();
      }
    });

    it('asks names once for the distinct members on pending withdrawals, and shows them trimmed', async () => {
      port.pendingWithdrawals.mockResolvedValue([
        { _id: W1, user_id: M1, createdAt: new Date('2026-11-15T01:00:00Z') },
        { _id: W2, user_id: M1, createdAt: new Date('2026-11-15T02:00:00Z') },
        { _id: W3, user_id: M2, createdAt: new Date('2026-11-15T03:00:00Z') },
      ]);
      port.memberNames.mockResolvedValue([
        { _id: M1, username: '  Member One  ' },
      ]);
      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(port.memberNames).toHaveBeenCalledTimes(1);
      expect(port.memberNames).toHaveBeenCalledWith([M1, M2]);
      expect(items.map((item) => item.primary)).toEqual([
        'Unknown member',
        'Member One',
        'Member One',
      ]);
    });

    it('asks no names when no pending withdrawal names a member', async () => {
      port.pendingWithdrawals.mockResolvedValue([
        { _id: W1, createdAt: new Date('2026-11-15T01:00:00Z') },
      ]);
      await service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);
      expect(port.memberNames).not.toHaveBeenCalled();
    });

    it("reads this admin's marks for every item it lists, and none when it lists nothing", async () => {
      await service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN);
      expect(port.readItemKeys).not.toHaveBeenCalled();

      port.pendingWithdrawals.mockResolvedValue([
        { _id: W1, createdAt: new Date('2026-11-15T01:00:00Z') },
      ]);
      port.pendingReviewOffers.mockResolvedValue([
        { _id: O1, createdAt: new Date('2026-11-15T02:00:00Z') },
      ]);
      port.readItemKeys.mockResolvedValue([`w:${W1}`]);
      const result = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(port.readItemKeys).toHaveBeenCalledWith(
        [`o:${O1}`, `w:${W1}`],
        ADMIN_ID,
      );
      expect(result.items.map((item) => [item.key, item.read])).toEqual([
        [`o:${O1}`, false],
        [`w:${W1}`, true],
      ]);
      expect(result.unreadCount).toBe(1);
    });

    it('keeps the other buckets and logs the failed one at error when one read fails', async () => {
      port.stuckReservations.mockRejectedValue(new Error('reservations down'));
      port.openMissingOrderClaims.mockRejectedValue('claims down as text');
      port.pendingReviewOffers.mockResolvedValue([
        { _id: O1, createdAt: new Date('2026-11-15T02:00:00Z') },
      ]);
      const { items } = await service.list(
        { filter: 'all' },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(items.map((item) => item.key)).toEqual([`o:${O1}`]);
      expect(errors.mock.calls.map((call) => call[0])).toEqual([
        'admin notification bucket "stuck_reservations" failed: reservations down',
        'admin notification bucket "missing_order_claims" failed: unknown error',
      ]);
    });

    it('says there is more only when the list is longer than the limit, not when it holds exactly the limit', async () => {
      port.pendingReviewOffers.mockResolvedValue(
        [1, 2, 3].map((n) => ({
          _id: `6402b200000000000000000${n}`,
          createdAt: new Date(`2026-11-15T0${n}:00:00Z`),
        })),
      );
      const exact = await service.list(
        { filter: 'all', limit: 3 },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(exact.items).toHaveLength(3);
      expect(exact.hasMore).toBe(false);
      const shorter = await service.list(
        { filter: 'all', limit: 2 },
        ADMIN_ID,
        HQ_ACCESS,
        AS_SUPERADMIN,
      );
      expect(shorter.items).toHaveLength(2);
      expect(shorter.hasMore).toBe(true);
    });

    it('fails the whole list when the member names cannot be read', async () => {
      const failure = new Error('users down');
      port.pendingWithdrawals.mockResolvedValue([
        { _id: W1, user_id: M1, createdAt: new Date('2026-11-15T01:00:00Z') },
      ]);
      port.memberNames.mockRejectedValue(failure);
      await expect(
        service.list({}, ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN),
      ).rejects.toBe(failure);
      expect(port.readItemKeys).not.toHaveBeenCalled();
    });
  });

  describe('markRead', () => {
    it('marks the distinct valid keys for this admin at the clock, and answers what the port added', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-15T05:00:00.000Z') });
      port.markRead.mockResolvedValue({ outcome: 'marked', inserted: 2 });
      await expect(
        service.markRead(
          [`w:${W1}`, 'not-a-key', `w:${W1}`, `o:${O1}`],
          ADMIN_ID,
        ),
      ).resolves.toEqual({ marked: 2 });
      expect(port.markRead).toHaveBeenCalledWith(
        [`w:${W1}`, `o:${O1}`],
        ADMIN_ID,
        new Date('2026-11-15T05:00:00.000Z'),
      );
      expect(errors).not.toHaveBeenCalled();
    });

    it('writes nothing and answers 0 when no key is valid', async () => {
      await expect(
        service.markRead(['not-a-key', ''], ADMIN_ID),
      ).resolves.toEqual({ marked: 0 });
      expect(port.markRead).not.toHaveBeenCalled();
    });

    it('logs a failed index repair at error with its message, and answers the marks written before it', async () => {
      port.markRead.mockResolvedValue({
        outcome: 'index_repair_failed',
        inserted: 1,
        failure: new Error('index list down'),
      });
      await expect(service.markRead([`w:${W1}`], ADMIN_ID)).resolves.toEqual({
        marked: 1,
      });
      expect(errors.mock.calls).toEqual([
        [
          'admin_notification_reads index ensure after E11000 failed: index list down',
        ],
      ]);
    });

    it('logs unknown error for a repair that failed with something not an Error, undefined included', async () => {
      for (const failure of ['index list down as text', undefined]) {
        port.markRead.mockResolvedValueOnce({
          outcome: 'index_repair_failed',
          inserted: 0,
          failure,
        });
        await expect(service.markRead([`w:${W1}`], ADMIN_ID)).resolves.toEqual({
          marked: 0,
        });
      }
      expect(errors.mock.calls).toEqual([
        [
          'admin_notification_reads index ensure after E11000 failed: unknown error',
        ],
        [
          'admin_notification_reads index ensure after E11000 failed: unknown error',
        ],
      ]);
    });

    it('lets a failed write escape as it was thrown', async () => {
      const failure = new Error('store down');
      port.markRead.mockRejectedValue(failure);
      await expect(service.markRead([`w:${W1}`], ADMIN_ID)).rejects.toBe(
        failure,
      );
      expect(errors).not.toHaveBeenCalled();
    });

    it('read-all marks exactly the unread items it lists, through the port', async () => {
      port.pendingWithdrawals.mockResolvedValue([
        { _id: W1, createdAt: new Date('2026-11-15T01:00:00Z') },
        { _id: W2, createdAt: new Date('2026-11-15T02:00:00Z') },
      ]);
      port.readItemKeys.mockResolvedValue([`w:${W2}`]);
      port.markRead.mockResolvedValue({ outcome: 'marked', inserted: 1 });
      await expect(
        service.markAllRead(ADMIN_ID, HQ_ACCESS, AS_SUPERADMIN),
      ).resolves.toEqual({ marked: 1 });
      expect(port.markRead).toHaveBeenCalledWith(
        [`w:${W1}`],
        ADMIN_ID,
        expect.any(Date),
      );
    });
  });

  describe('onModuleInit', () => {
    it('logs nothing when the read index is ready', async () => {
      await service.onModuleInit();
      expect(port.ensureReadIndex).toHaveBeenCalledTimes(1);
      expect(logs).not.toHaveBeenCalled();
      expect(errors).not.toHaveBeenCalled();
    });

    it('logs what the index check changed', async () => {
      port.ensureReadIndex.mockResolvedValue('dropped_old');
      await service.onModuleInit();
      expect(logs.mock.calls).toEqual([
        ['admin_notification_reads index ensure: dropped_old'],
      ]);
    });

    it('logs a failed index check at error and does not throw', async () => {
      port.ensureReadIndex.mockRejectedValueOnce(new Error('index list down'));
      await expect(service.onModuleInit()).resolves.toBeUndefined();
      port.ensureReadIndex.mockRejectedValueOnce('down as text');
      await expect(service.onModuleInit()).resolves.toBeUndefined();
      expect(errors.mock.calls).toEqual([
        ['admin_notification_reads index ensure failed: index list down'],
        ['admin_notification_reads index ensure failed: unknown error'],
      ]);
    });
  });
});
