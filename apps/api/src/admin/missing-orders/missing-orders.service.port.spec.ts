import {
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { MongoMissingOrdersAdapter } from './missing-orders.mongo.adapter';
import { MissingOrdersPort } from './missing-orders.port';
import { MissingOrdersService } from './missing-orders.service';
import {
  FakeMissingOrdersSession,
  fakeMissingOrdersStores,
} from './testing/fake-missing-orders-store';

/**
 * #6402 Part 33: `MissingOrdersService` on its two ports, in CI. The writes
 * run on the real adapter over the in-memory stand-ins and the real
 * transaction adapter over their connection; the reads that need no store
 * run on a stub port whose every method throws unless the test gives it one.
 */
const CLAIM = new Types.ObjectId('6402330000000000000000c1');
const MEMBER = new Types.ObjectId('6402330000000000000000a1');
const ADMIN = { adminId: 'admin-1', adminName: 'Ops' };
const FILED = new Date('2026-10-01T05:00:00.000Z');
const VIETNAM_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

/** A port whose every method throws, but the ones `methods` gives. */
function stubPort(methods: Partial<Record<keyof MissingOrdersPort, unknown>>) {
  return new Proxy({} as MissingOrdersPort, {
    get: (_target, key) =>
      key in methods
        ? methods[key as keyof MissingOrdersPort]
        : () => {
            throw new Error(`the stub port was asked for ${String(key)}`);
          },
  });
}

function onTheFake(
  options: { activity?: unknown; events?: unknown[]; market?: unknown } = {},
) {
  const stores = fakeMissingOrdersStores();
  stores.insert({
    members: [
      { _id: MEMBER, market: 'market' in options ? options.market : 'TH' },
    ],
    claims: [
      {
        _id: CLAIM,
        user_id: MEMBER,
        offer_id: new Types.ObjectId(),
        order_id: 'ORD-100100',
        status: 'pending',
        notes: [],
        createdAt: FILED,
        updatedAt: FILED,
      },
    ],
  });
  const events = options.events ?? [];
  const appendRequired = jest.fn(async (row: unknown, tx: TransactionToken) => {
    const session = tx ? mongoSessionOf(tx) : undefined;
    // The activity row joins the run as the real service's would.
    if (!(session instanceof FakeMissingOrdersSession) || !session.pending) {
      throw new Error('the activity row was written outside the run');
    }
    events.push(row);
  });
  const transactions = new MongoTransactionAdapter(stores.connection as never);
  const run = jest.spyOn(transactions, 'run');
  const service = new MissingOrdersService(
    undefined,
    (options.activity === undefined
      ? { appendRequiredInTx: appendRequired }
      : options.activity) as never,
    new MongoMissingOrdersAdapter(
      stores.claimModel as never,
      stores.offerModel as never,
      stores.userModel as never,
      stores.conversionModel as never,
      stores.feeRateModel as never,
    ),
    transactions as TransactionPort,
  );
  return { stores, service, appendRequired, run, events };
}

describe('MissingOrdersService on its ports (#6402 Part 33)', () => {
  describe('the two writes, each with its activity row in one run', () => {
    it.each([
      [
        'submit',
        (service: MissingOrdersService) =>
          service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS),
      ],
      [
        'addNote',
        (service: MissingOrdersService) =>
          service.addNote(
            CLAIM.toHexString(),
            'admin-1',
            'Ops',
            'x',
            HQ_ACCESS,
          ),
      ],
    ])(
      '%s refuses before any run when there is nowhere to record it',
      async (_name, write) => {
        const { stores, service, run } = onTheFake({ activity: null });
        await expect(write(service)).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        expect(run).not.toHaveBeenCalled();
        expect(stores.storedClaims()[0].status).toBe('pending');
        expect(
          stores.calls.filter((call) => call.method.endsWith('Update')),
        ).toEqual([]);
      },
    );

    it('submit moves the claim and records it in the same run, the row naming ids only', async () => {
      const { stores, service, run, events } = onTheFake();
      await service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS);
      expect(run).toHaveBeenCalledTimes(1);
      expect(stores.storedClaims()[0]).toMatchObject({
        status: 'under_review',
        partner_submitted_by: 'admin-1',
        partner_submitted_by_name: 'Ops',
        partner_submitted_to: null,
      });
      expect(events).toEqual([
        expect.objectContaining({
          action: 'missing_order.submitted',
          entity_id: CLAIM.toHexString(),
          metadata: {
            order_id: 'ORD-100100',
            partner: null,
            market: 'TH',
            subject_ids: [MEMBER.toHexString()],
          },
        }),
      ]);
    });

    it.each([
      [
        'submit',
        (service: MissingOrdersService) =>
          service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS),
      ],
      [
        'addNote',
        (service: MissingOrdersService) =>
          service.addNote(
            CLAIM.toHexString(),
            'admin-1',
            'Ops',
            'x',
            HQ_ACCESS,
          ),
      ],
    ])(
      '%s leaves the claim as it was when its activity row fails',
      async (_name, write) => {
        const refused = new Error('the activity row was refused');
        const { stores, service } = onTheFake({
          activity: {
            appendRequiredInTx: jest.fn().mockRejectedValue(refused),
          },
        });
        const before = stores.storedClaims();
        await expect(write(service)).rejects.toBe(refused);
        expect(stores.storedClaims()).toEqual(before);
      },
    );

    it('submit answers a 409 and records nothing for a claim that is no longer New at the move', async () => {
      const { stores, service, events } = onTheFake();
      await service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS);
      events.length = 0;
      const after = stores.storedClaims();
      await expect(
        service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(events).toEqual([]);
      expect(stores.storedClaims()).toEqual(after);
    });

    it('addNote answers a 404 and records nothing when the claim is gone at the write', async () => {
      const { service, events } = onTheFake();
      const port = (service as unknown as { missingOrders: MissingOrdersPort })
        .missingOrders;
      jest.spyOn(port, 'appendNote').mockResolvedValue(null);
      await expect(
        service.addNote(CLAIM.toHexString(), 'admin-1', 'Ops', 'x', HQ_ACCESS),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(events).toEqual([]);
    });
  });

  describe('a store that keeps no conversions', () => {
    const claimRow = {
      _id: CLAIM,
      user_id: MEMBER,
      order_id: 'ORD-100100',
      status: 'approved',
      offer_snapshot: { source: 'involve', provider_offer_id: 1, name: 'A' },
      createdAt: FILED,
    };

    it('reads no conversion and no fee rate for a claim, and answers it without tracking or settlement', async () => {
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          findClaim: async () => claimRow,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      const claim = await service.findOne(CLAIM.toHexString());
      // The stub refuses findTrackedConversions and findLiveFee: neither ran.
      expect(claim).not.toHaveProperty('trackedConversions');
      expect(claim.partnerSettlement).toBeNull();
      expect(claim.expectedCashback ?? null).toBeNull();
    });

    it('counts no claim as paid and scans none', async () => {
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          countClaimsByStatus: () =>
            Promise.resolve([{ _id: 'approved', count: 2 }]),
          averageResolutionHours: () => Promise.resolve([]),
          countResolvedSince: async () => 0,
          countUnanswered: async () => 0,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      const stats = await service.getStats();
      expect(stats.byStage).toMatchObject({ approved: 2, paid: 0 });
      expect(stats.stageCountCapped).toBe(false);
    });
  });

  describe('the stats', () => {
    it('sends the three counts before it starts the two aggregations, the order they went out in before the move', async () => {
      const events: string[] = [];
      const thenable = (name: string, rows: unknown[]) => ({
        then: (
          ok: (value: unknown) => unknown,
          fail: (reason: unknown) => unknown,
        ) => {
          events.push(`start ${name}`);
          return Promise.resolve(rows).then(ok, fail);
        },
      });
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          countClaimsByStatus: (ids: unknown) => {
            events.push(`ask countClaimsByStatus ${JSON.stringify(ids)}`);
            return thenable('countClaimsByStatus', []);
          },
          averageResolutionHours: (ids: unknown) => {
            events.push(`ask averageResolutionHours ${JSON.stringify(ids)}`);
            return thenable('averageResolutionHours', []);
          },
          countResolvedSince: async (ids: unknown, status: string) => {
            events.push(
              `start countResolvedSince ${status} ${JSON.stringify(ids)}`,
            );
            return 0;
          },
          countUnanswered: async (ids: unknown) => {
            events.push(`start countUnanswered ${JSON.stringify(ids)}`);
            return 0;
          },
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      await service.getStats();
      expect(events).toEqual([
        'ask countClaimsByStatus null',
        'ask averageResolutionHours null',
        'start countResolvedSince approved null',
        'start countResolvedSince rejected null',
        'start countUnanswered null',
        'start countClaimsByStatus',
        'start averageResolutionHours',
      ]);
    });

    it('bounds each week count at seven days before now, and the no-answer frame at now', async () => {
      const now = new Date('2026-11-15T05:00:00.000Z');
      jest.useFakeTimers({ now });
      try {
        const asked: unknown[] = [];
        const service = new MissingOrdersService(
          undefined,
          undefined,
          stubPort({
            keepsConversions: () => false,
            countClaimsByStatus: () => Promise.resolve([]),
            averageResolutionHours: () => Promise.resolve([]),
            countResolvedSince: async (
              _ids: unknown,
              status: unknown,
              since: Date,
            ) => {
              asked.push([status, since.toISOString()]);
              return 0;
            },
            countUnanswered: async (_ids: unknown, at: Date) => {
              asked.push(['unanswered', at.toISOString()]);
              return 0;
            },
          }),
          stubPort({}) as unknown as TransactionPort,
        );
        await service.getStats();
        expect(asked).toEqual([
          ['approved', '2026-11-08T05:00:00.000Z'],
          ['rejected', '2026-11-08T05:00:00.000Z'],
          ['unanswered', '2026-11-15T05:00:00.000Z'],
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it("reads a country admin's members first and hands their ids to every read", async () => {
      const memberIds = [MEMBER.toHexString()];
      const asked: unknown[] = [];
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => true,
          listMemberIdsInScope: async (countrySet: unknown) => {
            asked.push(['members', countrySet]);
            return memberIds;
          },
          countClaimsByStatus: (ids: unknown) => {
            asked.push(['byStatus', ids]);
            return Promise.resolve([]);
          },
          averageResolutionHours: (ids: unknown) => {
            asked.push(['average', ids]);
            return Promise.resolve([]);
          },
          countResolvedSince: async (ids: unknown, status: unknown) => {
            asked.push(['resolved', ids, status]);
            return 0;
          },
          countUnanswered: async (ids: unknown) => {
            asked.push(['unanswered', ids]);
            return 0;
          },
          countClaims: async (criteria: unknown) => {
            asked.push(['count', criteria]);
            return 0;
          },
          listNewestClaims: async (criteria: unknown, limit: unknown) => {
            asked.push(['newest', criteria, limit]);
            return [];
          },
          findLiveFee: async () => null,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      await service.getStats(VIETNAM_TEAM);
      expect(asked).toEqual([
        ['members', ['VN']],
        ['byStatus', memberIds],
        ['average', memberIds],
        ['resolved', memberIds, 'approved'],
        ['resolved', memberIds, 'rejected'],
        ['unanswered', memberIds],
        ['count', { memberIds, statuses: ['approved'] }],
        ['newest', { memberIds, statuses: ['approved'] }, 200],
      ]);
    });

    it('answers empty stats for a country admin whose markets hold no member, and reads no claim', async () => {
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({ listMemberIdsInScope: async () => [] }),
        stubPort({}) as unknown as TransactionPort,
      );
      await expect(service.getStats(VIETNAM_TEAM)).resolves.toMatchObject({
        totalOpen: 0,
        byStatus: {},
      });
    });
  });
  describe('the gates in front of the port calls', () => {
    /** A run of the port that hands `fn` a real token over a session that commits at once. */
    const runAtOnce = () =>
      new MongoTransactionAdapter({
        startSession: async () => ({
          withTransaction: async (work: () => Promise<unknown>) => work(),
          endSession: async () => undefined,
        }),
      } as never) as TransactionPort;
    const listing = (search: string) => {
      const asked: unknown[] = [];
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          listClaimsPage: async (criteria: unknown) => {
            asked.push(criteria);
            return [];
          },
          countClaims: async () => 0,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      return { asked, list: () => service.findAll({ search }) };
    };

    it('searches a text of 120 characters, the longest allowed', async () => {
      const text = 'a'.repeat(120);
      const { asked, list } = listing(text);
      await expect(list()).resolves.toMatchObject({ data: [] });
      expect(asked).toEqual([{ search: { text } }]);
    });

    it('refuses a text of 121 characters with a 400 before any read', async () => {
      const { asked, list } = listing('a'.repeat(121));
      await expect(list()).rejects.toMatchObject({ status: 400 });
      expect(asked).toEqual([]);
    });

    it('never counts more claims paid than the status count calls approved, when a claim is approved between the two reads', async () => {
      const paidClaim = (n: number) => ({
        _id: new Types.ObjectId(),
        user_id: MEMBER,
        order_id: `ORD-10010${n}`,
        status: 'approved',
        createdAt: FILED,
      });
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => true,
          countClaimsByStatus: () =>
            Promise.resolve([{ _id: 'approved', count: 1 }]),
          averageResolutionHours: () => Promise.resolve([]),
          countResolvedSince: async () => 0,
          countUnanswered: async () => 0,
          countClaims: async () => 2,
          listNewestClaims: async () => [paidClaim(1), paidClaim(2)],
          findTrackedConversions: async (_member: string, order: string) => [
            {
              conversion_id: `CV-${order}`,
              conversion_status: 'paid',
              merchant_id: 1001,
              offer_name: 'Alpha Shop',
              adv_sub2: order,
              payout: 10,
              terms_fee_percent: 0,
              currency: 'THB',
            },
          ],
          findLiveFee: async () => null,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      const stats = await service.getStats();
      expect(stats.byStage).toMatchObject({ approved: 0, paid: 1 });
    });

    it('records no market for a member whose stored market is blank', async () => {
      const { service, events } = onTheFake({ market: '   ' });
      await service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS);
      expect(events).toHaveLength(1);
      expect((events[0] as { metadata: object }).metadata).not.toHaveProperty(
        'market',
      );
    });

    it('reads no conversion for a claim whose order number is not a merchant order', async () => {
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => true,
          findClaim: async () => ({
            _id: CLAIM,
            user_id: MEMBER,
            order_id: 'n/a',
            status: 'pending',
            offer_snapshot: {
              source: 'involve',
              provider_offer_id: 1,
              name: 'A',
            },
            createdAt: FILED,
          }),
          findLiveFee: async () => null,
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      await expect(service.findOne(CLAIM.toHexString())).resolves.toMatchObject(
        {
          trackedConversions: [],
        },
      );
    });

    it("hands the port the claim's member id exactly as the claim holds it", async () => {
      const held = { _id: MEMBER, name: 'a legacy row' };
      const asked: unknown[] = [];
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          findClaim: async () => ({
            _id: CLAIM,
            user_id: held,
            order_id: 'ORD-100100',
            status: 'pending',
            offer_snapshot: {
              source: 'involve',
              provider_offer_id: 1,
              name: 'A',
            },
            createdAt: FILED,
          }),
          findMemberMarket: async (memberId: unknown) => {
            asked.push(memberId);
            return { _id: MEMBER, market: 'VN' };
          },
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      await service.findOne(CLAIM.toHexString(), VIETNAM_TEAM);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toBe(held);
    });

    it('reads no conversion before a hand-off when the store keeps none', async () => {
      const appendRequired = jest.fn().mockResolvedValue(undefined);
      const markSubmitted = jest.fn(async () => ({
        _id: CLAIM,
        user_id: MEMBER,
        order_id: 'ORD-100100',
        status: 'under_review',
        createdAt: FILED,
      }));
      const service = new MissingOrdersService(
        undefined,
        { appendRequiredInTx: appendRequired } as never,
        stubPort({
          keepsConversions: () => false,
          findClaim: async () => ({
            _id: CLAIM,
            user_id: MEMBER,
            order_id: 'ORD-100100',
            status: 'pending',
            createdAt: FILED,
          }),
          findMemberMarket: async () => ({ _id: MEMBER, market: 'TH' }),
          markSubmitted,
        }),
        runAtOnce(),
      );
      await service.submit(CLAIM.toHexString(), ADMIN, HQ_ACCESS);
      expect(markSubmitted).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledTimes(1);
    });

    it('reads no programme name for a claim whose programme id is not an id', async () => {
      const service = new MissingOrdersService(
        undefined,
        undefined,
        stubPort({
          keepsConversions: () => false,
          findClaim: async () => ({
            _id: CLAIM,
            user_id: MEMBER,
            offer_id: 'legacy-7',
            order_id: 'ORD-100100',
            status: 'pending',
            offer_snapshot: {
              source: 'involve',
              provider_offer_id: 1,
              name: '',
            },
            createdAt: FILED,
          }),
        }),
        stubPort({}) as unknown as TransactionPort,
      );
      await expect(service.findOne(CLAIM.toHexString())).resolves.toMatchObject(
        {
          merchantName: '',
        },
      );
    });
  });
});
