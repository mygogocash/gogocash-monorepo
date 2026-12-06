import { HttpException, NotFoundException } from '@nestjs/common';
import axios from 'axios';

import type { UserReadPort } from 'src/user/user-read.port';

import type { InvolveReadPort, MemberConversionRow } from './involve-read.port';
import type { InvolveStorageIndexPort } from './involve-storage-index.port';
import { MongoInvolveClickWriteAdapter } from './involve-click-write.mongo.adapter';
import { InvolveService } from './involve.service';
import { MongoAffiliateCatalogueAdapter } from 'src/affiliate/affiliate-catalogue.mongo.adapter';
import { MongoInvolveCatalogueSyncAdapter } from './involve-catalogue-sync.mongo.adapter';
import { MongoInvolveMintReservationAdapter } from './involve-mint-reservation.mongo.adapter';
import { offerHopPersistPort } from './involve-tracking-liveness.mongo.adapter';

jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  const isAxiosError = (error: unknown) =>
    Boolean(
      error &&
      typeof error === 'object' &&
      (error as { isAxiosError?: boolean }).isAxiosError === true,
    );
  return {
    __esModule: true,
    default: { post, get, isAxiosError },
    post,
    get,
    isAxiosError,
  };
});

// The exchange-rate helpers leave the process. They answer nothing, so a
// total only counts the rows already in its own currency.
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual<typeof import('src/utils/helper')>('src/utils/helper'),
  convertToUSD: jest.fn(async () => ({ usdAmount: 0 })),
  convertToTHB: jest.fn(async () => ({ amount: 0 })),
}));

/**
 * #6465 Part 4: what `InvolveService` does with the four reads that moved
 * behind `InvolveReadPort`, and with the member check that moved behind
 * `UserReadPort`, with a stub for each port.
 *
 * Every model the service holds is `{}`, and the category-integrity service,
 * which opens every transaction the module opens, throws when it is touched.
 * So a method that bypassed a port, opened a transaction, took a lock or
 * wrote a row would fail here. The four methods are reads.
 */

const MEMBER = '0fa100000000000000000001';

type Calls = string[];

function build(
  options: {
    exists?: boolean;
    fee?: { system: number; max_cap: number } | null;
    categories?: { categories?: string }[];
    duplicates?: { _id: number | null; count: number }[];
    conversions?: MemberConversionRow[];
  } = {},
) {
  const calls: Calls = [];
  const involveRead = {
    listOfferCategories: jest.fn(async () => {
      calls.push('categories');
      return options.categories ?? [];
    }),
    findDuplicateOfferIds: jest.fn(async () => {
      calls.push('duplicates');
      return options.duplicates ?? [];
    }),
    findFeeRate: jest.fn(async () => {
      calls.push('fee');
      return options.fee === undefined
        ? { system: 30, max_cap: 1000 }
        : options.fee;
    }),
    listMemberConversions: jest.fn(async () => {
      calls.push('conversions');
      return options.conversions ?? [];
    }),
  };
  const userRead = {
    existsById: jest.fn(async () => {
      calls.push('user');
      return options.exists ?? true;
    }),
  };
  const cache = { get: jest.fn(async () => 'token'), set: jest.fn() };
  const touched: string[] = [];
  const integrity = new Proxy(
    {},
    {
      get(_target, property) {
        touched.push(String(property));
        throw new Error(
          `the integrity service was touched: ${String(property)}`,
        );
      },
    },
  );
  const service = new InvolveService(
    cache as never,
    integrity as never,
    {} as unknown as InvolveStorageIndexPort,
    involveRead as unknown as InvolveReadPort,
    userRead as unknown as UserReadPort,
    new MongoInvolveClickWriteAdapter({} as never, {} as never, {} as never),
    new MongoAffiliateCatalogueAdapter({} as never, {} as never),
    new MongoInvolveMintReservationAdapter({} as never),
    new MongoInvolveCatalogueSyncAdapter({} as never, {} as never),
    offerHopPersistPort({} as never),
  );
  return { service, involveRead, userRead, cache, calls, touched };
}

describe('InvolveService reads through the ports (#6465 Part 4)', () => {
  const saved = {
    cap: process.env.MAX_CAP_ENFORCE_FROM,
    paidOnly: process.env.PAID_ONLY_WITHDRAW_FROM,
  };

  beforeEach(() => {
    delete process.env.MAX_CAP_ENFORCE_FROM;
    delete process.env.PAID_ONLY_WITHDRAW_FROM;
    (axios.post as jest.Mock).mockReset();
  });

  afterAll(() => {
    for (const [name, value] of [
      ['MAX_CAP_ENFORCE_FROM', saved.cap],
      ['PAID_ONLY_WITHDRAW_FROM', saved.paidOnly],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  describe('getCategoryList', () => {
    it('answers each category once, in the order it was first met, and skips an offer with none', async () => {
      const { service } = build({
        categories: [
          { categories: 'Fashion' },
          { categories: 'Travel' },
          { categories: 'Fashion' },
          {},
          { categories: '' },
          { categories: 'Beauty' },
          { categories: 'Travel' },
        ],
      });

      await expect(service.getCategoryList()).resolves.toEqual([
        'Fashion',
        'Travel',
        'Beauty',
      ]);
    });

    it('answers no categories when no offer has one', async () => {
      const { service } = build({ categories: [{}, { categories: '' }] });

      await expect(service.getCategoryList()).resolves.toEqual([]);
    });

    it('lets the store error through, and answers no empty list', async () => {
      const { service, involveRead } = build();
      const down = new Error('store down');
      involveRead.listOfferCategories.mockRejectedValueOnce(down);

      await expect(service.getCategoryList()).rejects.toBe(down);
    });
  });

  describe('checkOfferDuplicate', () => {
    it('answers the rows the port found, unchanged', async () => {
      const rows = [
        { _id: 5116, count: 3 },
        { _id: null, count: 2 },
      ];
      const { service } = build({ duplicates: rows });

      await expect(service.checkOfferDuplicate()).resolves.toStrictEqual(rows);
    });

    it('lets the store error through, and answers no empty list', async () => {
      const { service, involveRead } = build();
      const down = new Error('store down');
      involveRead.findDuplicateOfferIds.mockRejectedValueOnce(down);

      await expect(service.checkOfferDuplicate()).rejects.toBe(down);
    });
  });

  describe('getConversion', () => {
    const body = { page: 1, limit: 10 } as never;

    it('throws not found for a subject that is not an id, and asks nobody', async () => {
      const { service, userRead, cache } = build();

      await expect(
        service.getConversion('7001', body, 'not-an-id'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(userRead.existsById).not.toHaveBeenCalled();
      expect(cache.get).not.toHaveBeenCalled();
      expect(axios.post).not.toHaveBeenCalled();
    });

    it('throws not found for a member the port does not know, before the token and the provider', async () => {
      const { service, userRead, cache } = build({ exists: false });

      await expect(
        service.getConversion('7001', body, MEMBER),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
      expect(userRead.existsById).toHaveBeenCalledWith(MEMBER);
      expect(cache.get).not.toHaveBeenCalled();
      expect(axios.post).not.toHaveBeenCalled();
    });

    it('keeps the provider rows tagged with the member, whatever case the subject was written in', async () => {
      const { service, userRead } = build();
      (axios.post as jest.Mock).mockResolvedValue({
        data: {
          data: {
            data: [
              { aff_sub1: `user_id:${MEMBER}`, conversion_id: 1 },
              {
                aff_sub1: 'user_id:0fa100000000000000000002',
                conversion_id: 2,
              },
            ],
          },
        },
      });

      const answer = await service.getConversion(
        '7001',
        body,
        MEMBER.toUpperCase(),
      );

      // The tag is the ObjectId's own text, which is lower case.
      expect(answer.data.data).toEqual([
        { aff_sub1: `user_id:${MEMBER}`, conversion_id: 1 },
      ]);
      expect(userRead.existsById).toHaveBeenCalledTimes(1);
    });

    it('lets the store error of the member check through, and asks the provider nothing', async () => {
      const { service, userRead } = build();
      const down = new Error('store down');
      userRead.existsById.mockRejectedValueOnce(down);

      await expect(service.getConversion('7001', body, MEMBER)).rejects.toBe(
        down,
      );
      expect(axios.post).not.toHaveBeenCalled();
    });
  });

  describe('getConversationAllPage', () => {
    const body = { page: 1, limit: 10 } as never;

    it('throws not found for a subject that is not an id, and reads nothing', async () => {
      const { service, calls } = build();

      await expect(
        service.getConversationAllPage(body, 'not-an-id'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(calls).toEqual([]);
    });

    it('throws not found for a member the port does not know, and reads no fee rate and no conversion', async () => {
      const { service, calls } = build({ exists: false });

      await expect(
        service.getConversationAllPage(body, MEMBER),
      ).rejects.toMatchObject({
        message: 'User not found',
        response: { statusCode: 404 },
      });
      expect(calls).toEqual(['user']);
    });

    it('throws 400 when no fee rate is stored, and reads no conversion', async () => {
      const { service, calls } = build({ fee: null });

      const failure = await service
        .getConversationAllPage(body, MEMBER)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(HttpException);
      expect((failure as HttpException).getStatus()).toBe(400);
      expect((failure as HttpException).getResponse()).toEqual({
        message: 'Fee rate not found',
      });
      expect(calls).toEqual(['user', 'fee']);
    });

    it('reads the member, then the fee rate, then the conversions, once each', async () => {
      const { service, calls, userRead, involveRead } = build();

      await service.getConversationAllPage(body, MEMBER);

      expect(calls).toEqual(['user', 'fee', 'conversions']);
      expect(userRead.existsById).toHaveBeenCalledWith(MEMBER);
      expect(involveRead.findFeeRate).toHaveBeenCalledTimes(1);
      expect(involveRead.listMemberConversions).toHaveBeenCalledTimes(1);
    });

    it('asks for the conversions of the id as given, with the two fee numbers and the cap date', async () => {
      process.env.MAX_CAP_ENFORCE_FROM = '2026-03-01T00:00:00.000Z';
      const { service, involveRead } = build({
        fee: { system: 25, max_cap: 800 },
      });

      await service.getConversationAllPage(body, MEMBER);

      expect(involveRead.listMemberConversions).toHaveBeenCalledWith(MEMBER, {
        feeSystemPercent: 25,
        feeMaxCap: 800,
        maxCapEnforceFrom: new Date('2026-03-01T00:00:00.000Z'),
        paidOnlyFacts: false,
      });
    });

    it.each([
      ['unset', undefined, false],
      ['blank', '   ', false],
      ['not a date', 'next week', false],
      ['an instant', '2026-11-10T00:00:00+07:00', true],
    ])(
      'asks for the paid-only facts only when the cut-over is a date: %s',
      async (_case, value, asked) => {
        if (value !== undefined) process.env.PAID_ONLY_WITHDRAW_FROM = value;
        const { service, involveRead } = build();

        await service.getConversationAllPage(body, MEMBER);

        expect(
          (involveRead.listMemberConversions.mock.calls[0] as unknown[])[1],
        ).toMatchObject({ paidOnlyFacts: asked });
      },
    );

    it('sends each row as the port answered it, minus the hold facts, with the totals and the page', async () => {
      const { service } = build({
        conversions: [
          {
            _id: MEMBER,
            conversion_id: 1,
            conversion_status: 'approved',
            currency: 'USD',
            payoutNew: 100,
            member_hold: { flagged: false },
          },
          {
            _id: '0fc100000000000000000002',
            conversion_id: 2,
            conversion_status: 'pending',
            currency: 'THB',
            payoutNew: 40,
            member_hold: { flagged: false },
          },
        ],
      });

      const answer = await service.getConversationAllPage(
        { data: { page: 2, limit: 5 } } as never,
        MEMBER,
      );

      expect(answer.data.map((row) => row.conversion_id)).toEqual([1, 2]);
      expect(answer.data.some((row) => 'member_hold' in row)).toBe(false);
      expect(answer.totalUSD.approved).toBe(100);
      expect(answer.totalTHB.pending).toBe(40);
      expect(answer.pagination).toEqual({
        total: 2,
        limit: 5,
        page: 2,
        totalPages: 1,
      });
    });

    it('lets the store error of each read through, and answers no empty page', async () => {
      const down = new Error('store down');
      for (const failing of [
        'existsById',
        'findFeeRate',
        'listMemberConversions',
      ]) {
        const { service, userRead, involveRead } = build();
        const stub =
          failing === 'existsById'
            ? userRead.existsById
            : involveRead[failing as 'findFeeRate'];
        (stub as jest.Mock).mockRejectedValueOnce(down);

        await expect(service.getConversationAllPage(body, MEMBER)).rejects.toBe(
          down,
        );
      }
    });
  });

  describe('the four reads', () => {
    it('touch no model and never reach the integrity service that opens every transaction', async () => {
      const { service, touched } = build({
        categories: [{ categories: 'Fashion' }],
        duplicates: [{ _id: 1, count: 2 }],
        conversions: [],
      });
      (axios.post as jest.Mock).mockResolvedValue({
        data: { data: { data: [] } },
      });

      await service.getCategoryList();
      await service.checkOfferDuplicate();
      await service.getConversion('7001', { page: 1 } as never, MEMBER);
      await service.getConversationAllPage({ page: 1 } as never, MEMBER);

      expect(touched).toEqual([]);
    });
  });
});
