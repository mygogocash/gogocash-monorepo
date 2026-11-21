import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES } from 'src/customer-billing/gogopass-billing-ledger.contract';
import type { GoGoPassIndexInfo } from 'src/customer-billing/gogopass-index.contract';
import type { UserReadPort } from 'src/user/user-read.port';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { MembershipSummaryPort } from './membership-summary.port';
import {
  MembershipSummaryService,
  type MembershipSummaryQuery,
} from './membership-summary.service';

/**
 * #6402 Part 21b: `MembershipSummaryService` on a stub `MembershipSummaryPort`
 * (CI). It pins what the service now decides and sends across the port: the
 * criteria of each count, key for key and in order (the left frame never
 * takes the list's status), the member ids as text, the month, the billing
 * switch and the index check, the charges with no member link dropped, no
 * paid count when nobody was charged, and every port failure reaching the
 * caller as it came.
 */

const NOW = new Date('2026-11-21T05:00:00.000Z');
/** November 2026 in Bangkok, the month NOW falls in. */
const MONTH = {
  monthStart: new Date('2026-10-31T17:00:00.000Z'),
  nextMonthStart: new Date('2026-11-30T17:00:00.000Z'),
};
const ON = { GOGOPASS_BILLING_LEDGER_ENABLED: '1' } as NodeJS.ProcessEnv;
const hex = (n: number) => n.toString(16).padStart(24, '0');
const TIER = hex(0xb02);
const THAI_TEAM: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NO_COUNTRY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

/** The index list of a ledger its migration has built. */
function builtIndexes(without?: string): GoGoPassIndexInfo[] {
  return [
    { key: { _id: 1 }, name: '_id_' },
    ...GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.filter(
      (index) => index.name !== without,
    ).map((index) => ({
      key: { ...index.key },
      name: index.name,
      ...(index.unique ? { unique: true } : {}),
      ...(index.partialFilterExpression
        ? { partialFilterExpression: index.partialFilterExpression }
        : {}),
    })),
  ];
}

type Answers = {
  indexes?: GoGoPassIndexInfo[] | 'missing';
  left?: number;
  charged?: Array<string | null>;
  paid?: number;
  members?: Types.ObjectId[];
};

function stubbed(answers: Answers = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const port = {
    listLedgerIndexes: jest.fn(async (...args: unknown[]) => {
      calls.push(['listLedgerIndexes', args]);
      return answers.indexes ?? builtIndexes();
    }),
    countLeftInMonth: jest.fn(async (...args: unknown[]) => {
      calls.push(['countLeftInMonth', args]);
      return answers.left ?? 4;
    }),
    listChargedMemberIds: jest.fn(async (...args: unknown[]) => {
      calls.push(['listChargedMemberIds', args]);
      return answers.charged ?? [hex(0x201), hex(0x202)];
    }),
    countChargedMembers: jest.fn(async (...args: unknown[]) => {
      calls.push(['countChargedMembers', args]);
      return answers.paid ?? 2;
    }),
  };
  const users = {
    listMemberIdsBySearchAndMarket: jest.fn(async (...args: unknown[]) => {
      calls.push(['listMemberIdsBySearchAndMarket', args]);
      return answers.members ?? [];
    }),
  };
  const service = new MembershipSummaryService(
    port as unknown as MembershipSummaryPort,
    users as unknown as UserReadPort,
  );
  const callOf = (method: string) => {
    const found = calls.filter(([name]) => name === method);
    expect(found).toHaveLength(1);
    return found[0][1];
  };
  return { port, users, service, calls, callOf };
}

const methodsOf = (calls: Array<[string, unknown[]]>) =>
  calls.map(([name]) => name);
const countsOf = async (
  service: MembershipSummaryService,
  query: MembershipSummaryQuery = {},
  access: AdminGeoAccess = HQ_ACCESS,
  env: NodeJS.ProcessEnv = ON,
) => (await service.summary(query, access, NOW, env)).summary.counts;

describe('MembershipSummaryService on MembershipSummaryPort (#6402 Part 21b)', () => {
  it('reads the index list, then counts the left frame and reads the charges together, then counts the charged members', async () => {
    const { service, calls } = stubbed();
    expect(await countsOf(service)).toEqual({
      left_this_month: 4,
      paid_this_month: 2,
    });
    expect(methodsOf(calls)).toEqual([
      'listLedgerIndexes',
      'countLeftInMonth',
      'listChargedMemberIds',
      'countChargedMembers',
    ]);
  });

  it('hands each read the Bangkok month NOW falls in, its two bounds alone', async () => {
    const { service, callOf } = stubbed();
    await countsOf(service);
    for (const method of ['countLeftInMonth', 'listChargedMemberIds']) {
      const args = callOf(method);
      const month = args[args.length - 1] as Record<string, unknown>;
      expect(Object.keys(month)).toEqual(['monthStart', 'nextMonthStart']);
      expect(month).toEqual(MONTH);
    }
  });

  it('head office with no search: the left count takes renews and the tier, never the status; the paid count takes the status first', async () => {
    const { service, users, callOf } = stubbed();
    await countsOf(service, {
      status: 'expired',
      autoRenew: 'false',
      tierId: TIER,
    });
    expect(users.listMemberIdsBySearchAndMarket).not.toHaveBeenCalled();
    const [left] = callOf('countLeftInMonth') as [Record<string, unknown>];
    expect(Object.keys(left)).toEqual(['renews', 'tierId']);
    expect(left).toEqual({ renews: false, tierId: TIER });
    const [paid, charged] = callOf('countChargedMembers') as [
      Record<string, unknown>,
      string[],
    ];
    expect(Object.keys(paid)).toEqual(['status', 'renews', 'tierId']);
    expect(paid).toEqual({ status: 'expired', renews: false, tierId: TIER });
    expect(charged).toEqual([hex(0x201), hex(0x202)]);
  });

  it.each([
    ['true', true],
    ['false', false],
  ] as const)(
    'autoRenew %s is renews %s at both counts',
    async (autoRenew, renews) => {
      const { service, callOf } = stubbed();
      await countsOf(service, { autoRenew });
      expect(callOf('countLeftInMonth')[0]).toEqual({ renews });
      expect(callOf('countChargedMembers')[0]).toEqual({ renews });
    },
  );

  it('an autoRenew that is neither true nor false narrows nothing', async () => {
    const { service, callOf } = stubbed();
    await countsOf(service, {
      autoRenew: 'yes' as MembershipSummaryQuery['autoRenew'],
    });
    expect(callOf('countLeftInMonth')[0]).toEqual({});
    expect(callOf('countChargedMembers')[0]).toEqual({});
  });

  it('a tier id in upper case crosses the port in lower case', async () => {
    const { service, callOf } = stubbed();
    await countsOf(service, { tierId: TIER.toUpperCase() });
    expect(callOf('countLeftInMonth')[0]).toEqual({ tierId: TIER });
    expect(callOf('countChargedMembers')[0]).toEqual({ tierId: TIER });
  });

  it("a search or a country team adds the list's members last, as lower-case text, in the order the user port answers them", async () => {
    const members = [
      new Types.ObjectId(hex(0x203)),
      new Types.ObjectId(hex(0xabc).toUpperCase()),
      new Types.ObjectId(hex(0x201)),
    ];
    for (const [query, access] of [
      [{ search: 'nok' }, HQ_ACCESS],
      [{}, THAI_TEAM],
    ] as Array<[MembershipSummaryQuery, AdminGeoAccess]>) {
      const { service, users, callOf } = stubbed({ members });
      await countsOf(
        service,
        { ...query, status: 'active', tierId: TIER },
        access,
      );
      expect(users.listMemberIdsBySearchAndMarket).toHaveBeenCalledTimes(1);
      const ids = [hex(0x203), hex(0xabc), hex(0x201)];
      const [left] = callOf('countLeftInMonth') as [Record<string, unknown>];
      expect(Object.keys(left)).toEqual(['tierId', 'memberIds']);
      expect(left).toEqual({ tierId: TIER, memberIds: ids });
      const [paid] = callOf('countChargedMembers') as [Record<string, unknown>];
      expect(Object.keys(paid)).toEqual(['status', 'tierId', 'memberIds']);
      expect(paid).toEqual({ status: 'active', tierId: TIER, memberIds: ids });
    }
  });

  it('a search that finds nobody still counts, with an empty member list at both counts', async () => {
    const { service, callOf } = stubbed({ members: [] });
    await countsOf(service, { search: 'nobody' });
    expect(callOf('countLeftInMonth')[0]).toEqual({ memberIds: [] });
    expect(callOf('countChargedMembers')[0]).toEqual({ memberIds: [] });
  });

  it('drops the charges with no member link and counts the rest, in the order answered', async () => {
    const { service, callOf } = stubbed({
      charged: [hex(0x202), null, hex(0x201)],
    });
    await countsOf(service);
    expect(callOf('countChargedMembers')[1]).toEqual([hex(0x202), hex(0x201)]);
  });

  it.each([
    ['nobody was charged', []],
    ['only charges with no member link', [null]],
  ] as Array<[string, Array<string | null>]>)(
    'answers paid 0 without counting members when %s',
    async (_label, charged) => {
      const { service, port } = stubbed({ charged });
      expect(await countsOf(service)).toEqual({
        left_this_month: 4,
        paid_this_month: 0,
      });
      expect(port.countChargedMembers).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['unset', {}],
    ["'0'", { GOGOPASS_BILLING_LEDGER_ENABLED: '0' }],
    ["'true'", { GOGOPASS_BILLING_LEDGER_ENABLED: 'true' }],
  ])(
    'answers paid as not recorded while the switch is %s, and reads no ledger',
    async (_label, env) => {
      const { service, calls } = stubbed();
      expect(
        await countsOf(service, {}, HQ_ACCESS, env as NodeJS.ProcessEnv),
      ).toEqual({ left_this_month: 4, paid_this_month: null });
      expect(methodsOf(calls)).toEqual(['countLeftInMonth']);
    },
  );

  it("answers paid as not recorded while the ledger is 'missing', and reads no charge", async () => {
    const { service, calls } = stubbed({ indexes: 'missing' });
    expect(await countsOf(service)).toEqual({
      left_this_month: 4,
      paid_this_month: null,
    });
    expect(methodsOf(calls)).toEqual(['listLedgerIndexes', 'countLeftInMonth']);
  });

  it.each(
    GOGOPASS_BILLING_LEDGER_REQUIRED_INDEXES.map((index) => [index.name]),
  )('answers paid as not recorded while the ledger lacks %s', async (name) => {
    const { service, port } = stubbed({ indexes: builtIndexes(name) });
    expect((await countsOf(service)).paid_this_month).toBeNull();
    expect(port.listChargedMemberIds).not.toHaveBeenCalled();
  });

  it('answers 0 for a team with no country, after the index list, without reading a member or counting', async () => {
    for (const [env, paid] of [
      [ON, 0],
      [{} as NodeJS.ProcessEnv, null],
    ] as const) {
      const { service, calls } = stubbed();
      expect(
        await countsOf(service, { status: 'frozen' }, NO_COUNTRY, env),
      ).toEqual({ left_this_month: 0, paid_this_month: paid });
      expect(methodsOf(calls)).toEqual(env === ON ? ['listLedgerIndexes'] : []);
    }
  });

  it.each([
    ['a status outside the list', { status: 'frozen' }],
    ['a tier id that is no id', { tierId: 'not-an-id' }],
  ] as Array<[string, MembershipSummaryQuery]>)(
    'refuses %s with a 400 after the index list, before any member read or count',
    async (_label, query) => {
      const { service, calls } = stubbed();
      await expect(
        service.summary({ ...query, search: 'nok' }, HQ_ACCESS, NOW, ON),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(methodsOf(calls)).toEqual(['listLedgerIndexes']);
    },
  );

  it('starts the charged-member read while the left count is still running', async () => {
    const { service, port, calls } = stubbed();
    let finishLeft: (count: number) => void = () => undefined;
    port.countLeftInMonth.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise<number>((resolve) => {
          calls.push(['countLeftInMonth', args]);
          finishLeft = resolve;
        }),
    );
    const answered = service.summary({}, HQ_ACCESS, NOW, ON);
    // Every stub settles in microtasks, so the charged read starts within a
    // few turns; a service that waits for the left count never starts it.
    for (
      let turn = 0;
      turn < 1000 && !methodsOf(calls).includes('listChargedMemberIds');
      turn += 1
    ) {
      await Promise.resolve();
    }
    expect(methodsOf(calls)).toContain('listChargedMemberIds');
    finishLeft(7);
    expect((await answered).summary.counts).toEqual({
      left_this_month: 7,
      paid_this_month: 2,
    });
  });

  it.each([
    'listLedgerIndexes',
    'countLeftInMonth',
    'listChargedMemberIds',
    'countChargedMembers',
    'listMemberIdsBySearchAndMarket',
  ])(
    'fails the call with the very failure of %s: never a zero, never null',
    async (method) => {
      const { service, port, users } = stubbed();
      const failure = Object.assign(new Error('store down'), { code: 6 });
      const target = (method in port ? port : users) as unknown as Record<
        string,
        jest.Mock
      >;
      target[method].mockRejectedValueOnce(failure);
      await expect(
        service.summary({ search: 'nok' }, HQ_ACCESS, NOW, ON),
      ).rejects.toBe(failure);
    },
  );
});
