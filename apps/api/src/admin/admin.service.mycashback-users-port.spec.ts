import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { UserService } from 'src/user/user.service';

import {
  AdminMyCashbackUsersPort,
  type MyCashbackUsersCriteria,
} from './admin-mycashback-users.port';
import { AdminService } from './admin.service';
import {
  ADMIN_GEO_OUT_OF_SCOPE,
  HQ_ACCESS,
  type AdminGeoAccess,
} from './scope/admin-geo-scope';
import { OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE } from './two-person-approval';

/**
 * #6402 Part 12: the MyCashback-user methods of `AdminService` on their
 * port, with a stub port in CI (the recorded routes and the port's MongoDB
 * contract skip there). It pins what stays in the service: every refusal
 * and its ORDER (a step for each pair of refusals that can both be true,
 * whose answer is the earlier one: on a member-data route the 403 against
 * 400 split must not say whether a guessed mobile is a member's), the
 * head-office checks and early answers, the criteria each read is sent, the
 * order in which reads started together are asked for, and that a failure
 * of each moved read still fails its method, as it did before the move.
 */
const ADMIN_EMAIL = 'own-admin@example.invalid';
const MEMBER_HEX = '6c12bb000000000000000005';
const ACCOUNT_HEX = '6c12aa000000000000000005';
const OTHER_HEX = '6c12aa000000000000000006';
const PHONE_REFUSAL =
  'Phone OTP delivery is not available yet. Keep the existing mobile, or contact an engineer to enable SMS before changing it.';

const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const EMPTY_ASSIGNMENT: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};
/** A scope whose two halves disagree: refused before anything is read. */
const INCONSISTENT = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: 'all',
} as unknown as AdminGeoAccess;
const ACTOR = { id: 'admin-1', label: ADMIN_EMAIL, email: ADMIN_EMAIL };

type Row = Record<string, unknown>;

function stubPort() {
  const calls: Array<[string, ...unknown[]]> = [];
  const answer =
    <T>(name: string, value: () => T) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return Promise.resolve(value());
    };
  const port = {
    findMemberById: jest.fn(answer('findMemberById', (): Row | null => null)),
    findMyCashbackUserById: jest.fn(
      answer('findMyCashbackUserById', (): Row | null => null),
    ),
    findLinkOwnerMarket: jest.fn(
      answer('findLinkOwnerMarket', (): Row | null => null),
    ),
    listMyCashbackUsersByBalance: jest.fn(
      answer('listMyCashbackUsersByBalance', (): Row[] => []),
    ),
    listMyCashbackUsers: jest.fn(
      answer('listMyCashbackUsers', (): Row[] => []),
    ),
    countMyCashbackUsers: jest.fn(answer('countMyCashbackUsers', () => 0)),
    countMyCashbackUsersWithin: jest.fn(
      answer('countMyCashbackUsersWithin', () => 0),
    ),
    listLinkedMyCashbackIds: jest.fn(
      answer('listLinkedMyCashbackIds', (): string[] => []),
    ),
    findMembersLinkingAny: jest.fn(
      answer('findMembersLinkingAny', (): Row[] => []),
    ),
    listMatchedMyCashbackUserIds: jest.fn(
      answer('listMatchedMyCashbackUserIds', (): string[] => []),
    ),
  };
  return { port, calls };
}

async function serviceOn(port: ReturnType<typeof stubPort>['port']) {
  const userService = { getBalanceMyCashback: jest.fn() };
  const moduleRef = await Test.createTestingModule({
    providers: [
      AdminService,
      { provide: AdminMyCashbackUsersPort, useValue: port },
      { provide: UserService, useValue: userService },
    ],
  })
    // Every other dependency, every model included, is a bare object: a
    // moved read that went to a model instead of the port would throw.
    .useMocker(() => ({}))
    .compile();
  return { service: moduleRef.get(AdminService), userService };
}

/** A member as the store holds it. */
const member = (fields: Row = {}): Row => ({
  _id: new Types.ObjectId(MEMBER_HEX),
  email: 'member5@example.invalid',
  mobile: '0800000005',
  market: 'TH',
  ...fields,
});

/** What a call ended with: the status and text of a refusal, or the answer. */
async function outcome(run: () => Promise<unknown>) {
  try {
    return { answered: await run() };
  } catch (error) {
    if (
      error instanceof BadRequestException ||
      error instanceof ForbiddenException ||
      error instanceof NotFoundException
    ) {
      return { status: error.getStatus(), message: error.message };
    }
    throw error;
  }
}

describe('AdminService MyCashback-user methods on their port (#6402 Part 12)', () => {
  // ========================================================================
  // updateUser: the refusals and their order
  // ========================================================================
  describe('updateUser', () => {
    type Step = {
      name: string;
      id?: string;
      mobile: string;
      access: AdminGeoAccess;
      stored: Row | null;
      expected: { status: number; message: string } | 'answers';
      reads: boolean;
    };
    const steps: Step[] = [
      {
        name: '01 a scope whose halves disagree, with an id that is no id: the scope refusal first, nothing read',
        id: 'not-an-id',
        mobile: '0899999999',
        access: INCONSISTENT,
        stored: member(),
        expected: { status: 403, message: ADMIN_GEO_OUT_OF_SCOPE },
        reads: false,
      },
      {
        name: '02 an id that is no id, for a member that would be out of scope with another mobile: the 400 of the id first, nothing read',
        id: 'abcdefghijkl',
        mobile: '0899999999',
        access: TH,
        stored: member({ market: 'VN' }),
        expected: {
          status: 400,
          message: 'The id you provided is not valid.',
        },
        reads: false,
      },
      {
        name: '03 an unknown id for a country admin, with another mobile: not found first',
        mobile: '0899999999',
        access: TH,
        stored: null,
        expected: { status: 404, message: 'User not found' },
        reads: true,
      },
      {
        name: "04 a member out of scope whose address is the admin's own and whose mobile differs: the scope refusal first",
        mobile: '0899999999',
        access: TH,
        stored: member({ market: 'VN', email: ADMIN_EMAIL }),
        expected: { status: 403, message: ADMIN_GEO_OUT_OF_SCOPE },
        reads: true,
      },
      {
        name: "05 a member out of scope whose address is the admin's own, the same mobile: the scope refusal before the own address",
        mobile: '0800000005',
        access: TH,
        stored: member({ market: 'VN', email: ADMIN_EMAIL }),
        expected: { status: 403, message: ADMIN_GEO_OUT_OF_SCOPE },
        reads: true,
      },
      {
        name: '06 a member out of scope with another mobile: the scope refusal before the mobile',
        mobile: '0899999999',
        access: TH,
        stored: member({ market: 'VN' }),
        expected: { status: 403, message: ADMIN_GEO_OUT_OF_SCOPE },
        reads: true,
      },
      {
        name: "07 a member in scope whose address is the admin's own, with another mobile: the own-address refusal before the mobile",
        mobile: '0899999999',
        access: TH,
        stored: member({ email: ADMIN_EMAIL }),
        expected: {
          status: 403,
          message: OWN_MEMBER_CONTACT_FORBIDDEN_MESSAGE,
        },
        reads: true,
      },
      {
        name: '08 a member with no market for a country admin: out of scope (a missing market is no market)',
        mobile: '0800000005',
        access: TH,
        stored: (() => {
          const row = member();
          delete row.market;
          return row;
        })(),
        expected: { status: 403, message: ADMIN_GEO_OUT_OF_SCOPE },
        reads: true,
      },
      {
        name: '09 a member in scope, not the own address, with another mobile: the mobile refusal',
        mobile: '0899999999',
        access: TH,
        stored: member(),
        expected: { status: 400, message: PHONE_REFUSAL },
        reads: true,
      },
      {
        name: '10 a member in scope, not the own address, the same mobile padded: the member as read',
        mobile: ' 0800000005 ',
        access: TH,
        stored: member(),
        expected: 'answers',
        reads: true,
      },
    ];

    it.each(steps)('$name', async (step) => {
      const { port, calls } = stubPort();
      port.findMemberById.mockImplementation(async (...args: unknown[]) => {
        calls.push(['findMemberById', ...args]);
        return step.stored;
      });
      const { service } = await serviceOn(port);
      const result = await outcome(() =>
        service.updateUser(
          step.id ?? MEMBER_HEX,
          step.mobile,
          step.access,
          ACTOR,
        ),
      );
      if (step.expected === 'answers') {
        expect(result).toEqual({ answered: step.stored });
        expect(result.answered).toBe(step.stored);
      } else {
        expect(result).toEqual(step.expected);
      }
      expect(calls).toEqual(step.reads ? [['findMemberById', MEMBER_HEX]] : []);
    });

    it('sends the id as its 24 hex characters in lower case, whatever case the admin wrote', async () => {
      const { port } = stubPort();
      port.findMemberById.mockResolvedValue(member());
      const { service } = await serviceOn(port);
      await service.updateUser(
        MEMBER_HEX.toUpperCase(),
        '0800000005',
        HQ_ACCESS,
        ACTOR,
      );
      expect(port.findMemberById).toHaveBeenCalledWith(MEMBER_HEX);
    });

    it('a failed member read fails the update with that failure', async () => {
      const { port } = stubPort();
      const failure = new Error('synthetic store failure');
      port.findMemberById.mockRejectedValue(failure);
      const { service } = await serviceOn(port);
      await expect(
        service.updateUser(MEMBER_HEX, '0800000005', HQ_ACCESS, ACTOR),
      ).rejects.toBe(failure);
    });
  });

  // ========================================================================
  // getMyCashBackUser
  // ========================================================================
  describe('getMyCashBackUser', () => {
    const account = (fields: Row = {}): Row => ({
      _id: new Types.ObjectId(ACCOUNT_HEX),
      buyerId: 'synthetic-buyer-5',
      buyerToken: 'synthetic-token-0005',
      ...fields,
    });

    it('a scope whose halves disagree, with an id that is no id: refused first, nothing read', async () => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      await expect(
        outcome(() => service.getMyCashBackUser('not-an-id', INCONSISTENT)),
      ).resolves.toEqual({ status: 403, message: ADMIN_GEO_OUT_OF_SCOPE });
      expect(calls).toEqual([]);
    });

    it.each([
      'not-an-id',
      'abcdefghijkl',
      `${ACCOUNT_HEX}0`,
      ACCOUNT_HEX.slice(1),
    ])(
      'an id that is not 24 hex characters (%p) answers an empty list and reads nothing',
      async (id) => {
        const { port, calls } = stubPort();
        const { service, userService } = await serviceOn(port);
        await expect(service.getMyCashBackUser(id, TH)).resolves.toEqual([]);
        expect(calls).toEqual([]);
        expect(userService.getBalanceMyCashback).not.toHaveBeenCalled();
      },
    );

    it('reads the trimmed id as written, and head office reads no owner: the account with only its token preview', async () => {
      const { port, calls } = stubPort();
      port.findMyCashbackUserById.mockImplementation(async (id: unknown) => {
        calls.push(['findMyCashbackUserById', id]);
        return account();
      });
      const { service } = await serviceOn(port);
      await expect(
        service.getMyCashBackUser(`  ${ACCOUNT_HEX.toUpperCase()} `, HQ_ACCESS),
      ).resolves.toEqual([
        {
          _id: new Types.ObjectId(ACCOUNT_HEX),
          buyerId: 'synthetic-buyer-5',
          buyerTokenPreview: '\u20260005',
        },
      ]);
      expect(calls).toEqual([
        ['findMyCashbackUserById', ACCOUNT_HEX.toUpperCase()],
      ]);
    });

    it.each<[string, Row | null, 'answers' | 'refused']>([
      ['held by a member of its market', { _id: 'm', market: 'TH' }, 'answers'],
      [
        'held by a member of another market',
        { _id: 'm', market: 'VN' },
        'refused',
      ],
      ['held by a member with no market', { _id: 'm' }, 'refused'],
      ['held by no member (an unlinked account)', null, 'refused'],
    ])(
      'a country admin and an account %s: the owner is read by the account id as text',
      async (_label, owner, expected) => {
        const { port, calls } = stubPort();
        port.findMyCashbackUserById.mockResolvedValue(account());
        port.findLinkOwnerMarket.mockImplementation(async (id: unknown) => {
          calls.push(['findLinkOwnerMarket', id]);
          return owner;
        });
        const { service } = await serviceOn(port);
        const result = await outcome(() =>
          service.getMyCashBackUser(ACCOUNT_HEX, TH),
        );
        if (expected === 'answers') {
          expect(result.answered).toHaveLength(1);
        } else {
          expect(result).toEqual({
            status: 403,
            message: ADMIN_GEO_OUT_OF_SCOPE,
          });
        }
        expect(calls).toEqual([['findLinkOwnerMarket', ACCOUNT_HEX]]);
      },
    );

    it('no account: the user-service fallback answers, and its 401 is an empty list', async () => {
      const { port } = stubPort();
      const { service, userService } = await serviceOn(port);
      userService.getBalanceMyCashback.mockRejectedValue(
        new UnauthorizedException('User not found'),
      );
      await expect(
        service.getMyCashBackUser(ACCOUNT_HEX, HQ_ACCESS),
      ).resolves.toEqual([]);
      expect(userService.getBalanceMyCashback).toHaveBeenCalledWith(
        ACCOUNT_HEX,
        HQ_ACCESS,
      );
      expect(port.findLinkOwnerMarket).not.toHaveBeenCalled();
    });

    it.each(['findMyCashbackUserById', 'findLinkOwnerMarket'] as const)(
      'a failed %s fails the read with that failure',
      async (method) => {
        const { port } = stubPort();
        const failure = new Error(`synthetic ${method} failure`);
        port.findMyCashbackUserById.mockResolvedValue(account());
        port[method].mockRejectedValue(failure);
        const { service } = await serviceOn(port);
        await expect(service.getMyCashBackUser(ACCOUNT_HEX, TH)).rejects.toBe(
          failure,
        );
      },
    );
  });

  // ========================================================================
  // listMyCashbackUsers
  // ========================================================================
  describe('listMyCashbackUsers', () => {
    it.each<[string, AdminGeoAccess]>([
      ['a country admin', TH],
      ['an empty assignment', EMPTY_ASSIGNMENT],
    ])('%s gets an empty page and nothing is read', async (_label, access) => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      await expect(
        service.listMyCashbackUsers({ page: 2, limit: 12 }, access),
      ).resolves.toEqual({
        status: 'success',
        data: [],
        pagination: { page: 2, limit: 12, total: 0, totalPages: 0 },
      });
      expect(calls).toEqual([]);
    });

    it('a scope whose halves disagree is refused and nothing is read', async () => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      await expect(
        outcome(() => service.listMyCashbackUsers({}, INCONSISTENT)),
      ).resolves.toEqual({ status: 403, message: ADMIN_GEO_OUT_OF_SCOPE });
      expect(calls).toEqual([]);
    });

    it.each<['name' | 'newest', string | undefined]>([
      ['name', 'name'],
      ['newest', 'newest'],
      ['newest', 'not-a-sort'],
      ['newest', undefined],
    ])(
      'asks for the page sorted by %s (sort %p), then its total, with the trimmed criteria',
      async (sortKey, sort) => {
        const { port, calls } = stubPort();
        port.countMyCashbackUsers.mockImplementation(async (c: unknown) => {
          calls.push(['countMyCashbackUsers', c]);
          return 25;
        });
        const { service } = await serviceOn(port);
        const criteria: MyCashbackUsersCriteria = {
          search: 'a'.repeat(100),
          status: 'banned',
          bannedFilter: 'active',
          linkedIds: undefined,
        };
        await expect(
          service.listMyCashbackUsers(
            {
              page: 3,
              limit: 12,
              search: `  ${'a'.repeat(150)}  `,
              sort,
              status: ' banned ',
              banned: ' active ',
            },
            HQ_ACCESS,
          ),
        ).resolves.toEqual({
          status: 'success',
          data: [],
          pagination: { page: 3, limit: 12, total: 25, totalPages: 3 },
        });
        expect(calls).toEqual([
          ['listMyCashbackUsers', criteria, sortKey, { skip: 24, limit: 12 }],
          ['countMyCashbackUsers', criteria],
        ]);
      },
    );

    it('a balance sort asks for the page by balance, then its total, with the same criteria', async () => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      await service.listMyCashbackUsers(
        { sort: 'balance', page: 2, limit: 5 },
        HQ_ACCESS,
      );
      const criteria = {
        search: '',
        status: '',
        bannedFilter: '',
        linkedIds: undefined,
      };
      expect(calls).toEqual([
        ['listMyCashbackUsersByBalance', criteria, { skip: 5, limit: 5 }],
        ['countMyCashbackUsers', criteria],
      ]);
    });

    it.each(['linked', 'unlinked'])(
      'status %p reads the linked ids first (with no time limit), then filters by the valid ones, each once, in the order read',
      async (status) => {
        const { port, calls } = stubPort();
        port.listLinkedMyCashbackIds.mockImplementation(
          async (...args: unknown[]) => {
            calls.push(['listLinkedMyCashbackIds', ...args]);
            return [
              ACCOUNT_HEX,
              'not-an-id',
              OTHER_HEX,
              ACCOUNT_HEX,
              '[object Object]',
            ];
          },
        );
        const { service } = await serviceOn(port);
        await service.listMyCashbackUsers({ status }, HQ_ACCESS);
        const criteria = {
          search: '',
          status,
          bannedFilter: '',
          linkedIds: [ACCOUNT_HEX, OTHER_HEX],
        };
        expect(calls).toEqual([
          ['listLinkedMyCashbackIds', undefined],
          ['listMyCashbackUsers', criteria, 'newest', { skip: 0, limit: 12 }],
          ['countMyCashbackUsers', criteria],
        ]);
      },
    );

    it.each(['active', 'banned', ''])(
      'status %p reads no linked ids',
      async (status) => {
        const { port } = stubPort();
        const { service } = await serviceOn(port);
        await service.listMyCashbackUsers({ status }, HQ_ACCESS);
        expect(port.listLinkedMyCashbackIds).not.toHaveBeenCalled();
      },
    );

    it("stamps each listed account from the members linking the page's valid ids only", async () => {
      const { port, calls } = stubPort();
      const rows = [
        { _id: new Types.ObjectId(ACCOUNT_HEX), email: 'a@example.invalid' },
        { _id: OTHER_HEX, email: 'b@example.invalid' },
        { _id: 'junk', email: 'c@example.invalid' },
        { email: 'd@example.invalid' },
      ];
      port.listMyCashbackUsers.mockResolvedValue(rows);
      port.findMembersLinkingAny.mockImplementation(async (ids: unknown) => {
        calls.push(['findMembersLinkingAny', ids]);
        // m1 also holds the text `junk`, as a legacy list can: the listed
        // row whose `_id` is that text is no valid id, so it is off the page
        // set and stays unstamped (only the page set's ids are stamped).
        return [
          {
            _id: 'm1',
            mycashback_linked_ids: [
              new Types.ObjectId(ACCOUNT_HEX),
              new Types.ObjectId('6c12aa000000000000000009'),
              'junk',
            ],
          },
          { _id: 'm2' },
        ];
      });
      const { service } = await serviceOn(port);
      const result = await service.listMyCashbackUsers({}, HQ_ACCESS);
      expect(
        calls.filter(([name]) => name === 'findMembersLinkingAny'),
      ).toEqual([['findMembersLinkingAny', [ACCOUNT_HEX, OTHER_HEX]]]);
      expect(result.data).toEqual(
        rows.map((row, index) => ({
          ...row,
          hasLinkedGoGoCashUser: index === 0,
        })),
      );
    });

    it('a page of no valid id reads no member; an empty page reads none', async () => {
      const { port } = stubPort();
      port.listMyCashbackUsers.mockResolvedValueOnce([{ _id: 'junk' }]);
      const { service } = await serviceOn(port);
      const page = await service.listMyCashbackUsers({}, HQ_ACCESS);
      expect(page.data).toEqual([
        { _id: 'junk', hasLinkedGoGoCashUser: false },
      ]);
      await service.listMyCashbackUsers({}, HQ_ACCESS);
      expect(port.findMembersLinkingAny).not.toHaveBeenCalled();
    });

    const failing: Array<
      [string, Row, keyof ReturnType<typeof stubPort>['port']]
    > = [
      [
        'the page by balance',
        { sort: 'balance' },
        'listMyCashbackUsersByBalance',
      ],
      ["the balance page's total", { sort: 'balance' }, 'countMyCashbackUsers'],
      ['the page', {}, 'listMyCashbackUsers'],
      ["the page's total", {}, 'countMyCashbackUsers'],
      ['the linked ids', { status: 'linked' }, 'listLinkedMyCashbackIds'],
      ['the link stamps', {}, 'findMembersLinkingAny'],
    ];
    it.each(failing)(
      'a failed read of %s fails the list with that failure',
      async (_label, query, method) => {
        const { port } = stubPort();
        port.listMyCashbackUsers.mockResolvedValue([
          { _id: new Types.ObjectId(ACCOUNT_HEX) },
        ]);
        const failure = new Error(`synthetic ${method} failure`);
        port[method].mockRejectedValue(failure as never);
        const { service } = await serviceOn(port);
        await expect(
          service.listMyCashbackUsers(query, HQ_ACCESS),
        ).rejects.toBe(failure);
      },
    );
  });

  // ========================================================================
  // myCashbackUsersSummary and myCashbackUsersMatchedIds
  // ========================================================================
  describe('myCashbackUsersSummary', () => {
    const NOW = new Date('2026-11-23T05:00:00.000Z');

    it.each<[string, AdminGeoAccess]>([
      ['a country admin', TH],
      ['an empty assignment', EMPTY_ASSIGNMENT],
    ])('%s counts nothing and reads nothing', async (_label, access) => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      const answer = await service.myCashbackUsersSummary({}, access, NOW);
      expect(answer.summary.counts).toEqual({
        linked: 0,
        unlinked: 0,
        banned: 0,
      });
      expect(calls).toEqual([]);
    });

    it('reads the linked ids within 5 s, then the three frames in order, each within 5 s, with the valid linked ids', async () => {
      const { port, calls } = stubPort();
      port.listLinkedMyCashbackIds.mockImplementation(
        async (...args: unknown[]) => {
          calls.push(['listLinkedMyCashbackIds', ...args]);
          return [OTHER_HEX, 'not-an-id', OTHER_HEX];
        },
      );
      let n = 0;
      port.countMyCashbackUsersWithin.mockImplementation(
        async (...args: unknown[]) => {
          calls.push(['countMyCashbackUsersWithin', ...args]);
          n += 1;
          return n * 10;
        },
      );
      const { service } = await serviceOn(port);
      const answer = await service.myCashbackUsersSummary(
        { search: '  ann ', status: 'unlinked', banned: ' active ' },
        HQ_ACCESS,
        NOW,
      );
      expect(answer.summary.counts).toEqual({
        linked: 10,
        unlinked: 20,
        banned: 30,
      });
      const frame = (status: string) => ({
        search: 'ann',
        status,
        bannedFilter: 'active',
        linkedIds: [OTHER_HEX],
      });
      expect(calls).toEqual([
        ['listLinkedMyCashbackIds', 5_000],
        ['countMyCashbackUsersWithin', frame('linked'), 5_000],
        ['countMyCashbackUsersWithin', frame('unlinked'), 5_000],
        ['countMyCashbackUsersWithin', frame('banned'), 5_000],
      ]);
    });

    it.each(['listLinkedMyCashbackIds', 'countMyCashbackUsersWithin'] as const)(
      'a failed %s fails the summary with that failure, never a zero',
      async (method) => {
        const { port } = stubPort();
        const failure = new Error(`synthetic ${method} failure`);
        if (method === 'countMyCashbackUsersWithin') {
          port.countMyCashbackUsersWithin
            .mockResolvedValueOnce(1)
            .mockRejectedValueOnce(failure);
        } else {
          port.listLinkedMyCashbackIds.mockRejectedValue(failure);
        }
        const { service } = await serviceOn(port);
        await expect(
          service.myCashbackUsersSummary({}, HQ_ACCESS, NOW),
        ).rejects.toBe(failure);
      },
    );
  });

  describe('myCashbackUsersMatchedIds', () => {
    it.each<[string, Row, AdminGeoAccess]>([
      ['no search', {}, HQ_ACCESS],
      ['a search of spaces', { search: '   ' }, HQ_ACCESS],
      ['a country admin', { search: 'ann' }, TH],
      ['an empty assignment', { search: 'ann' }, EMPTY_ASSIGNMENT],
    ])('%s names nobody and reads nothing', async (_label, query, access) => {
      const { port, calls } = stubPort();
      const { service } = await serviceOn(port);
      await expect(
        service.myCashbackUsersMatchedIds(query, access),
      ).resolves.toEqual([]);
      expect(calls).toEqual([]);
    });

    it("reads the search and ban filter with no status, at most 100 within 5 s, and answers the port's ids", async () => {
      const { port, calls } = stubPort();
      port.listMatchedMyCashbackUserIds.mockImplementation(
        async (...args: unknown[]) => {
          calls.push(['listMatchedMyCashbackUserIds', ...args]);
          return [ACCOUNT_HEX, OTHER_HEX];
        },
      );
      const { service } = await serviceOn(port);
      await expect(
        service.myCashbackUsersMatchedIds(
          { search: ' ann ', status: 'linked', banned: 'banned' },
          HQ_ACCESS,
        ),
      ).resolves.toEqual([ACCOUNT_HEX, OTHER_HEX]);
      expect(calls).toEqual([
        [
          'listMatchedMyCashbackUserIds',
          { search: 'ann', status: '', bannedFilter: 'banned' },
          { limit: 100, maxTimeMS: 5_000 },
        ],
      ]);
    });

    it('a failed read fails the view with that failure', async () => {
      const { port } = stubPort();
      const failure = new Error('synthetic matched ids failure');
      port.listMatchedMyCashbackUserIds.mockRejectedValue(failure);
      const { service } = await serviceOn(port);
      await expect(
        service.myCashbackUsersMatchedIds({ search: 'ann' }, HQ_ACCESS),
      ).rejects.toBe(failure);
    });
  });
});
