import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Types } from 'mongoose';

import { ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE } from '@gogocash/contracts';

import type { AdminGeoAccess } from '../scope/admin-geo-scope';
import type {
  AdminGoGoPassPort,
  GoGoPassMemberRow,
  GoGoPassMembershipRow,
} from './admin-gogopass.port';
import { AdminGoGoPassService } from './admin-gogopass.service';

/**
 * #6402 Part 9b: `AdminGoGoPassService` on a stub port. What the service asks
 * the port for (the admin's markets, the environment the switches name, the
 * page, the pilot's benefit months, every member's bonus), in which order (the
 * waiver read before the bonus read, as the recordings hold them), and how a
 * failed read fails the route: with the store's own error, nothing swallowed.
 * Where two reads start together, a read that fails, even one that throws at
 * once, still lets the other start, as main's `async` helpers did.
 */

type PortMethod = keyof AdminGoGoPassPort;
type Impl = (...args: never[]) => unknown;

const NOW = new Date('2026-11-15T05:00:00.000Z');
const PURCHASE = new Date('2026-09-12T03:30:00.000Z');
/** The benefit month PURCHASE is in at NOW. */
const MONTH = new Date('2026-11-12T03:30:00.000Z');
const PRODUCTION: NodeJS.ProcessEnv = { NODE_ENV: 'test' };
const SANDBOX: NodeJS.ProcessEnv = {
  NODE_ENV: 'test',
  REVENUECAT_ACCEPTED_ENVIRONMENT: 'sandbox',
};
const HQ: AdminGeoAccess = { scope: { kind: 'hq' }, countrySet: 'all' };
const country = (...codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});

const hexOf = (n: number) => `9b0c${String(n).padStart(20, '0')}`;

/** A membership in the pilot at NOW whose benefit month started at MONTH. */
function membershipRow(
  n: number,
  overrides: Partial<GoGoPassMembershipRow> = {},
) {
  return {
    user_id: hexOf(n),
    provider_status: 'active',
    provider_store: 'app_store',
    start_date: new Date('2026-10-02T00:00:00.000Z'),
    end_date: new Date('2027-03-01T00:00:00.000Z'),
    original_purchase_at: PURCHASE,
    will_renew: true,
    ...overrides,
  };
}

function memberRow(
  n: number,
  overrides: Partial<GoGoPassMembershipRow> = {},
): GoGoPassMemberRow {
  return {
    ...membershipRow(n, overrides),
    user: { username: `synthetic-${n}` },
  };
}

/** A port whose every read is a recorded stub; `order` lists the reads as they were called. */
function stubPort(impls: Partial<Record<PortMethod, Impl>> = {}) {
  const order: PortMethod[] = [];
  const defaults: Record<PortMethod, Impl> = {
    listMembers: async () => [],
    pageMembers: async () => ({ rows: [], total: 0 }),
    findMembership: async () => null,
    waiverRedemptions: async () => [],
    bonusPoints: async () => [],
  };
  const port = Object.fromEntries(
    (Object.keys(defaults) as PortMethod[]).map((method) => [
      method,
      jest.fn((...args: never[]) => {
        order.push(method);
        return (impls[method] ?? defaults[method])(...args);
      }),
    ]),
  ) as unknown as Record<PortMethod, jest.Mock>;
  return { port, order };
}

function usersAnswering(row: unknown) {
  return { findGoGoPassMemberById: jest.fn(async () => row) };
}

const account = (n: number, market: string | undefined = 'TH') => ({
  _id: new Types.ObjectId(hexOf(n)),
  username: `synthetic-${n}`,
  market,
  anonymized_at: null,
});

function serviceOn(
  port: Record<PortMethod, jest.Mock>,
  users: unknown = usersAnswering(account(1)),
) {
  return new AdminGoGoPassService(port as never, users as never);
}

const STORE_DOWN = new Error('the store is down');
const throwsAtOnce: Impl = () => {
  throw STORE_DOWN;
};
const rejects: Impl = () => Promise.reject(STORE_DOWN);

describe('AdminGoGoPassService on the port (#6402 Part 9b)', () => {
  describe('summary', () => {
    it("reads the members of the admin's markets, then the pilot's waivers and every member's bonus, the waivers first", async () => {
      const { port, order } = stubPort({
        listMembers: async () => [
          memberRow(1),
          memberRow(2, { provider_status: 'expired' }),
          // Bought after NOW: in the pilot, with no benefit month yet.
          memberRow(3, {
            original_purchase_at: new Date('2026-12-01T00:00:00.000Z'),
          }),
        ],
      });
      await serviceOn(port).summary(country('VN', 'TH'), NOW, PRODUCTION);
      expect(port.listMembers.mock.calls).toEqual([
        [['VN', 'TH'], 'production'],
      ]);
      expect(port.waiverRedemptions.mock.calls).toEqual([
        [[{ user_id: hexOf(1), period_start: MONTH }]],
      ]);
      expect(port.bonusPoints.mock.calls).toEqual([
        [[hexOf(1), hexOf(2), hexOf(3)]],
      ]);
      expect(order).toEqual([
        'listMembers',
        'waiverRedemptions',
        'bonusPoints',
      ]);
    });

    it('reads the sandbox set when the switches name the sandbox outside production', async () => {
      const { port } = stubPort();
      await serviceOn(port).summary(HQ, NOW, SANDBOX);
      expect(port.listMembers.mock.calls).toEqual([['all', 'sandbox']]);
    });

    it('counts the waivers and the bonus from the rows the port answers', async () => {
      const { port } = stubPort({
        listMembers: async () => [memberRow(1), memberRow(2)],
        waiverRedemptions: async () => [
          { user_id: hexOf(1), discount_amount: 20 },
          { user_id: hexOf(2), discount_amount: 12.4 },
        ],
        bonusPoints: async () => [
          { user_id: hexOf(1), type: 'add', point: 40 },
          { user_id: hexOf(1), type: 'remove', point: 10 },
          { user_id: hexOf(2), type: 'add', point: 8 },
        ],
      });
      await expect(
        serviceOn(port).summary(HQ, NOW, PRODUCTION),
      ).resolves.toMatchObject({
        pilotMembers: 2,
        freeWithdrawalsUsed: 2,
        feesWaived: { amount: 32.4, currency: 'THB' },
        extraQuestPoints: 38,
      });
    });

    it('reads nothing for an admin with no market assigned', async () => {
      const { port, order } = stubPort();
      await expect(
        serviceOn(port).summary(country(), NOW, PRODUCTION),
      ).resolves.toMatchObject({
        pilotMembers: 0,
        freeWithdrawalsUsed: 0,
        extraQuestPoints: 0,
      });
      expect(order).toEqual(['waiverRedemptions', 'bonusPoints']);
      expect(port.waiverRedemptions.mock.calls).toEqual([[[]]]);
      expect(port.bonusPoints.mock.calls).toEqual([[[]]]);
      expect(port.listMembers).not.toHaveBeenCalled();
    });

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a member read that fails %s, and reads nothing more',
      async (_how, failure) => {
        const { port, order } = stubPort({ listMembers: failure });
        await expect(serviceOn(port).summary(HQ, NOW, PRODUCTION)).rejects.toBe(
          STORE_DOWN,
        );
        expect(order).toEqual(['listMembers']);
      },
    );

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a waiver read that fails %s, and the bonus read still starts',
      async (_how, failure) => {
        const { port, order } = stubPort({
          listMembers: async () => [memberRow(1)],
          waiverRedemptions: failure,
        });
        await expect(serviceOn(port).summary(HQ, NOW, PRODUCTION)).rejects.toBe(
          STORE_DOWN,
        );
        expect(order).toEqual([
          'listMembers',
          'waiverRedemptions',
          'bonusPoints',
        ]);
      },
    );

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a bonus read that fails %s, after the waiver read started',
      async (_how, failure) => {
        const { port, order } = stubPort({
          listMembers: async () => [memberRow(1)],
          bonusPoints: failure,
        });
        await expect(serviceOn(port).summary(HQ, NOW, PRODUCTION)).rejects.toBe(
          STORE_DOWN,
        );
        expect(order).toEqual([
          'listMembers',
          'waiverRedemptions',
          'bonusPoints',
        ]);
      },
    );
  });

  describe('members', () => {
    it('asks for the page the query names, the search trimmed, in the environment the switches name', async () => {
      const { port } = stubPort();
      await serviceOn(port).members(
        { q: '  abc  ', status: 'cancelled', page: 2, limit: 5 },
        country('VN', 'TH'),
        NOW,
        SANDBOX,
      );
      expect(port.pageMembers.mock.calls).toHaveLength(1);
      expect(port.pageMembers.mock.calls[0]).toStrictEqual([
        {
          countrySet: ['VN', 'TH'],
          environment: 'sandbox',
          status: 'cancelled',
          search: 'abc',
          page: 2,
          limit: 5,
        },
      ]);
    });

    it('asks for the first page of 20, every status and no search, by default', async () => {
      const { port } = stubPort();
      await serviceOn(port).members({}, HQ, NOW, PRODUCTION);
      expect(port.pageMembers.mock.calls[0]).toStrictEqual([
        {
          countrySet: 'all',
          environment: 'production',
          status: undefined,
          search: '',
          page: 1,
          limit: 20,
        },
      ]);
    });

    it("reads the waivers of the page's pilot members only, and answers the port's total", async () => {
      const { port, order } = stubPort({
        pageMembers: async () => ({
          rows: [memberRow(1), memberRow(2, { provider_status: 'expired' })],
          total: 41,
        }),
        waiverRedemptions: async () => [
          { user_id: hexOf(1), discount_amount: 20 },
        ],
      });
      const answer = await serviceOn(port).members(
        { page: 2, limit: 20 },
        HQ,
        NOW,
        PRODUCTION,
      );
      expect(port.waiverRedemptions.mock.calls).toEqual([
        [[{ user_id: hexOf(1), period_start: MONTH }]],
      ]);
      expect(order).toEqual(['pageMembers', 'waiverRedemptions']);
      expect(answer.meta).toEqual({
        total: 41,
        page: 2,
        limit: 20,
        totalPages: 3,
      });
      expect(
        answer.data.map((row) => [row.userId, row.freeWithdrawalsUsed]),
      ).toEqual([
        [hexOf(1), 1],
        [hexOf(2), 0],
      ]);
    });

    it('reads nothing for an admin with no market assigned, and echoes the page', async () => {
      const { port, order } = stubPort();
      await expect(
        serviceOn(port).members(
          { page: 3, limit: 10 },
          country(),
          NOW,
          PRODUCTION,
        ),
      ).resolves.toEqual({
        data: [],
        meta: { total: 0, page: 3, limit: 10, totalPages: 0 },
      });
      expect(order).toEqual([]);
    });

    it.each([
      ['the page read', { pageMembers: rejects }, ['pageMembers']],
      [
        'the waiver read',
        {
          pageMembers: async () => ({ rows: [memberRow(1)], total: 1 }),
          waiverRedemptions: rejects,
        },
        ['pageMembers', 'waiverRedemptions'],
      ],
    ] as Array<[string, Partial<Record<PortMethod, Impl>>, PortMethod[]]>)(
      'fails with the error of %s',
      async (_read, impls, reads) => {
        const { port, order } = stubPort(impls);
        await expect(
          serviceOn(port).members({}, HQ, NOW, PRODUCTION),
        ).rejects.toBe(STORE_DOWN);
        expect(order).toEqual(reads);
      },
    );
  });

  describe('member', () => {
    it('refuses an id that is not 24 hex characters before any read', async () => {
      const { port, order } = stubPort();
      const users = usersAnswering(account(1));
      for (const id of [
        hexOf(1).slice(1),
        `${hexOf(1)}0`,
        `${hexOf(1).slice(1)}g`,
      ]) {
        await expect(
          serviceOn(port, users).member(id, HQ, NOW, PRODUCTION),
        ).rejects.toBeInstanceOf(BadRequestException);
      }
      expect(order).toEqual([]);
      expect(users.findGoGoPassMemberById).not.toHaveBeenCalled();
    });

    it('reads the account and the membership by the id in lower case, and finds the waivers and the bonus by it', async () => {
      const { port, order } = stubPort({
        findMembership: async () => membershipRow(1),
        waiverRedemptions: async () => [
          { user_id: hexOf(1), discount_amount: 20 },
          { user_id: hexOf(1), discount_amount: 1.5 },
        ],
        bonusPoints: async () => [{ user_id: hexOf(1), type: 'add', point: 7 }],
      });
      const users = usersAnswering(account(1));
      const answer = await serviceOn(port, users).member(
        hexOf(1).toUpperCase(),
        HQ,
        NOW,
        SANDBOX,
      );
      expect(users.findGoGoPassMemberById.mock.calls).toEqual([[hexOf(1)]]);
      expect(port.findMembership.mock.calls).toEqual([[hexOf(1), 'sandbox']]);
      expect(port.waiverRedemptions.mock.calls).toEqual([
        [[{ user_id: hexOf(1), period_start: MONTH }]],
      ]);
      expect(port.bonusPoints.mock.calls).toEqual([[[hexOf(1)]]]);
      expect(order).toEqual([
        'findMembership',
        'waiverRedemptions',
        'bonusPoints',
      ]);
      expect(answer).toMatchObject({
        userId: hexOf(1),
        memberName: { displayName: 'synthetic-1', source: 'username' },
        freeWithdrawalsUsed: 2,
        feesWaived: { amount: 21.5, currency: 'THB' },
        extraQuestPoints: 7,
      });
    });

    it('answers 404 without reading the membership for a missing or an erased account', async () => {
      for (const found of [null, { ...account(1), anonymized_at: NOW }]) {
        const { port, order } = stubPort();
        await expect(
          serviceOn(port, usersAnswering(found)).member(
            hexOf(1),
            HQ,
            NOW,
            PRODUCTION,
          ),
        ).rejects.toBeInstanceOf(NotFoundException);
        expect(order).toEqual([]);
      }
    });

    it("answers 403 before reading the membership of a member outside the admin's markets", async () => {
      const { port, order } = stubPort();
      await expect(
        serviceOn(port, usersAnswering(account(1, 'VN'))).member(
          hexOf(1),
          country('TH'),
          NOW,
          PRODUCTION,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(order).toEqual([]);
    });

    it('answers 404 with the no-membership words, and reads no waiver or bonus, for a member with no membership', async () => {
      const { port, order } = stubPort();
      await expect(
        serviceOn(port).member(hexOf(1), HQ, NOW, PRODUCTION),
      ).rejects.toMatchObject({
        response: { message: ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE },
      });
      expect(order).toEqual(['findMembership']);
    });

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a membership read that fails %s, and reads nothing more',
      async (_how, failure) => {
        const { port, order } = stubPort({ findMembership: failure });
        await expect(
          serviceOn(port).member(hexOf(1), HQ, NOW, PRODUCTION),
        ).rejects.toBe(STORE_DOWN);
        expect(order).toEqual(['findMembership']);
      },
    );

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a waiver read that fails %s, and the bonus read still starts',
      async (_how, failure) => {
        const { port, order } = stubPort({
          findMembership: async () => membershipRow(1),
          waiverRedemptions: failure,
        });
        await expect(
          serviceOn(port).member(hexOf(1), HQ, NOW, PRODUCTION),
        ).rejects.toBe(STORE_DOWN);
        expect(order).toEqual([
          'findMembership',
          'waiverRedemptions',
          'bonusPoints',
        ]);
      },
    );

    it.each([
      ['when it runs', rejects],
      ['at once', throwsAtOnce],
    ])(
      'fails with the error of a bonus read that fails %s, after the waiver read started',
      async (_how, failure) => {
        const { port, order } = stubPort({
          findMembership: async () => membershipRow(1),
          bonusPoints: failure,
        });
        await expect(
          serviceOn(port).member(hexOf(1), HQ, NOW, PRODUCTION),
        ).rejects.toBe(STORE_DOWN);
        expect(order).toEqual([
          'findMembership',
          'waiverRedemptions',
          'bonusPoints',
        ]);
      },
    );
  });
});
