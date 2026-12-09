import path from 'node:path';

import { HttpException } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoAdminLookupAdapter } from 'src/admin/lookup/admin-lookup.mongo.adapter';
import { AdminLookupService } from 'src/admin/lookup/admin-lookup.service';
import { MemberLookupService } from 'src/admin/member-lookup/member-lookup.service';
import { MembershipSummaryService } from 'src/admin/membership/membership-summary.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { SubscriptionsService } from 'src/admin/subscriptions/subscriptions.service';
import { TransactionsService } from 'src/admin/transactions/transactions.service';
import { MongoTransactionsAdapter } from 'src/admin/transactions/transactions.mongo.adapter';
import {
  classifyUniversalQuery,
  UniversalSearchService,
} from 'src/admin/universal-search/universal-search.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import {
  assertAllRecordedStepsReplayed,
  insertUserPgRow,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';
import type { MemberTextSearch } from './user-read.port';
import { PostgresUserReadAdapter } from './user-read.postgres.adapter';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-read-0c',
);

const ADA = '63990c000000000000000001';
const ADA_LOWER = '63990c000000000000000002';
const ADA_INFIX = '63990c000000000000000003';
const ADA_UPPER = '63990c000000000000000004';
const DOT = '63990c000000000000000005';
const WILD = '63990c000000000000000006';
const NAME_INFIX = '63990c000000000000000007';
const VN_USER = '63990c000000000000000008';
const NULL_MARKET = '63990c000000000000000009';
const ANON = '63990c00000000000000000a';
const PHONE_LOCAL = '63990c00000000000000000b';
const PHONE_INFIX = '63990c00000000000000000c';
const PHONE_E164 = '63990c00000000000000000d';
const PHONE_PLUS = '63990c00000000000000000e';
const LINKED = '63990c00000000000000000f';
const EXACT_MAIL = '63990c000000000000000011';
const EXACT_PHONE_A = '63990c000000000000000012';
const EXACT_PHONE_B = '63990c000000000000000013';
const FROZEN = '63990c000000000000000014';
const MISSING = '63990c000000000000000099';
const ACCOUNT = '63990c0000000000000000a1';

const TH: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const VN: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const EMPTY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const oid = (hex: string) => new Types.ObjectId(hex);

function ids(value: Map<string, string | null>): [string, string | null][] {
  return [...value.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function people(
  value: Map<string, Types.ObjectId[]>,
): { key: string; ids: string[] }[] {
  return [...value.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, list]) => ({
      key,
      ids: list.map((id) => (typeof id === 'string' ? id : id.toHexString())),
    }));
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Types.ObjectId) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = plain((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function jsonReady(value: unknown): unknown {
  return JSON.parse(JSON.stringify(plain(value)));
}

function thrown(
  error: unknown,
): { ok: false; status?: number } & Record<string, unknown> {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: typeof response === 'string' ? response : jsonReady(response),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}

describePg(
  'User reader outputs and reads on PostgreSQL 19, part 0c (#6399 / #6424)',
  () => {
    jest.setTimeout(60_000);
    let ctx: UserPgContext;
    const replayed = new Set<string>();

    beforeAll(async () => {
      ctx = await startUserPg('user_read_0c_pg');
    });

    afterAll(async () => {
      await ctx?.close();
      assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
    });

    beforeEach(async () => {
      await truncateUserPgTables(ctx, ['user_mycashback_links', 'users']);
      const seed = async (
        id: string,
        fields: Partial<Parameters<typeof insertUserPgRow>[1]> = {},
      ) => {
        await insertUserPgRow(ctx, {
          id,
          market: 'TH',
          mobile: `08${id.slice(-4)}0000`,
          ...fields,
        });
      };

      await seed(ADA, {
        email: 'Ada.Prefix@Example.com',
        username: 'AdaUser',
        mobile: '0811111111',
        verifiedPhoneE164: '+66811111111',
      });
      await seed(ADA_LOWER, {
        email: 'ada.prefix@example.com',
        username: 'other-lower',
      });
      await seed(ADA_INFIX, {
        email: 'xxada.prefix@example.com',
        username: 'infix-email',
      });
      await seed(ADA_UPPER, {
        email: 'ADA.PREFIX@example.com',
        username: 'upper-email',
      });
      await seed(DOT, { email: 'a.b@example.com', username: 'Mi.xed' });
      await seed(WILD, { email: 'axb@example.com', username: 'Mixxed' });
      await seed(NAME_INFIX, {
        email: 'other-name@example.com',
        username: 'xxMi.xed',
      });
      await seed(VN_USER, {
        market: 'VN',
        email: 'vn.prefix@example.com',
        username: 'VnUser',
      });
      await seed(NULL_MARKET, {
        market: null,
        email: 'null.market@example.com',
        username: 'NullMarket',
      });
      await seed(ANON, {
        email: 'anon.prefix@example.com',
        username: 'AnonUser',
        anonymizedAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      await seed(PHONE_LOCAL, {
        email: 'phone-local@example.com',
        username: 'phone-local',
        mobile: '0899990001',
      });
      await seed(PHONE_INFIX, {
        email: 'phone-infix@example.com',
        username: 'phone-infix',
        mobile: '11089999001',
      });
      await seed(PHONE_E164, {
        email: 'phone-e164@example.com',
        username: 'phone-e164',
        mobile: '0800000002',
        verifiedPhoneE164: '+66899990002',
      });
      await seed(PHONE_PLUS, {
        email: 'phone-plus@example.com',
        username: 'phone-plus',
        mobile: '+66899990003',
      });
      await seed(LINKED, {
        email: 'linked@example.com',
        username: 'linked-member',
        mycashbackLinkedIds: [ACCOUNT],
      });
      await seed(EXACT_MAIL, {
        email: 'Exact.Mail@Example.com',
        username: 'exact-mail',
      });
      await seed(EXACT_PHONE_A, {
        email: 'exact-a@example.com',
        username: 'exact-phone-a',
        mobile: '0812345000',
      });
      await seed(EXACT_PHONE_B, {
        email: 'exact-b@example.com',
        username: 'exact-phone-b',
        mobile: '0800000003',
        verifiedPhoneE164: '+66812345000',
      });
      await seed(FROZEN, {
        email: 'frozen@example.com',
        username: 'frozen-member',
        disabled: true,
        walletFrozen: true,
        walletFrozenAt: new Date('2026-03-01T00:00:00.000Z'),
      });
      await seed('63990c00000000000000010d', {
        email: 'xxlimituser@ex.com',
        username: 'limit-infix',
      });
      await seed('63990c00000000000000010e', {
        market: null,
        email: 'limitusernull@ex.com',
        username: 'limit-null',
      });
      await seed('63990c00000000000000010f', {
        market: 'VN',
        email: 'limituservn@ex.com',
        username: 'limit-vn',
      });
      await seed('63990c000000000000000110', {
        email: 'limituseranon@ex.com',
        username: 'limit-anon',
        anonymizedAt: new Date('2026-01-02T00:00:00.000Z'),
      });
      for (let index = 0; index < 12; index += 1) {
        const n = (index + 1).toString(16).padStart(2, '0');
        await seed(`63990c0000000000000001${n}`, {
          email: `limituser${n}@ex.com`,
          username: `lim-${n}`,
        });
      }
    });

    const livePort = () => new PostgresUserReadAdapter(ctx.pool, ctx.schema);
    const downPort = () =>
      new PostgresUserReadAdapter(ctx.pool, 'missing_schema_down');

    async function replay(name: string, body: () => Promise<unknown>) {
      replayed.add(`${name}.json`);
      let output: { ok: boolean; status?: number } & Record<string, unknown>;
      try {
        output = { ok: true, value: jsonReady(await body()) };
      } catch (error) {
        output = thrown(error);
      }
      const recorded = readRecordedJson<{
        output: { ok: boolean; status?: number } & Record<string, unknown>;
      }>(RECORDED_DIR, name);
      if (
        recorded.output.ok === false &&
        recorded.output.status === undefined
      ) {
        expect(output.ok).toBe(false);
        expect(output.status).toBeUndefined();
      } else {
        expect(output).toStrictEqual(recorded.output);
      }
    }

    function lookup(userPort: PostgresUserReadAdapter) {
      return new AdminLookupService(
        userPort,
        new MongoAdminLookupAdapter({} as never, {} as never, {} as never),
      ) as unknown as {
        findMembers(q: string, access: AdminGeoAccess): Promise<unknown>;
        ownersInMemberScope(
          ownerIds: string[],
          access: AdminGeoAccess,
        ): Promise<Map<string, string | null>>;
        lookup(q: string, access: AdminGeoAccess): Promise<unknown>;
      };
    }

    function universal(userPort: PostgresUserReadAdapter) {
      return new UniversalSearchService(userPort, {} as never) as unknown as {
        findMembers(
          query: string,
          kinds: ReadonlySet<string>,
          limit: number,
          access: AdminGeoAccess,
        ): Promise<unknown>;
        membersByIds(ids: string[], access: AdminGeoAccess): Promise<unknown>;
      };
    }

    function membership(userPort: PostgresUserReadAdapter) {
      return new MembershipSummaryService({} as never, userPort) as unknown as {
        scopedMemberIds(
          search: string | undefined,
          access: AdminGeoAccess,
        ): Promise<Types.ObjectId[] | null>;
      };
    }

    function subscriptions(userPort: PostgresUserReadAdapter) {
      return new SubscriptionsService(
        userPort,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      ) as unknown as {
        membersIn(
          holderIds: Types.ObjectId[],
          search: MemberTextSearch,
          access: AdminGeoAccess,
        ): Promise<unknown>;
      };
    }

    function cashbackFinder(
      userPort: PostgresUserReadAdapter,
      accounts: Array<{ _id: Types.ObjectId; buyerId: string }>,
    ) {
      const query = {
        lean: () => query,
        exec: async () => accounts,
      };
      return new TransactionsService(
        new MongoTransactionsAdapter(
          {} as never,
          {} as never,
          { find: () => query } as never,
          {} as never,
        ),
        {} as never,
        userPort,
      ) as unknown as {
        myCashbackPeopleOf(
          subs: readonly unknown[],
        ): Promise<Map<string, Types.ObjectId[]>>;
      };
    }

    it('records the admin member search, the owner markets, and a store failure', async () => {
      const service = lookup(livePort());
      await replay('01-lookup-email-prefix-hq', () =>
        service.findMembers('Ada.Prefix@', HQ_ACCESS),
      );
      await replay('02-lookup-email-prefix-th', () =>
        service.findMembers('Ada.Prefix@', TH),
      );
      await replay('03-lookup-email-prefix-vn', () =>
        service.findMembers('Ada.Prefix@', VN),
      );
      await replay('04-lookup-email-metachar', () =>
        service.findMembers('a.b@', TH),
      );
      await replay('05-lookup-username-case', () =>
        service.findMembers('Mi.xed', TH),
      );
      await replay('06-lookup-phone-prefix', () =>
        service.findMembers('089999', TH),
      );
      await replay('07-lookup-phone-plus', () =>
        service.findMembers('+6689999000', TH),
      );
      await replay('08-lookup-by-id', () => service.findMembers(ADA, TH));
      await replay('09-lookup-anonymized-id', () =>
        service.findMembers(ANON, TH),
      );
      await replay('10-lookup-missing-id', () =>
        service.findMembers(MISSING, TH),
      );
      await replay('11-lookup-limit-and-sort', () =>
        service.findMembers('limituser', TH),
      );
      await replay('12-lookup-empty-country-skips', () =>
        service.lookup('Ada.Prefix@', EMPTY),
      );
      await replay('13-lookup-owners-th', () =>
        service
          .ownersInMemberScope([ADA, VN_USER, NULL_MARKET, ANON, MISSING], TH)
          .then(ids),
      );
      await replay('14-lookup-owners-hq-null-market', () =>
        service.ownersInMemberScope([NULL_MARKET, ADA], HQ_ACCESS).then(ids),
      );
      await replay('15-lookup-owners-empty', () =>
        service.ownersInMemberScope([], TH).then(ids),
      );
      await replay('16-lookup-store-down', () =>
        lookup(downPort()).findMembers(ADA, TH),
      );
    });

    it('records the exact member lookup', async () => {
      const service = new MemberLookupService(livePort());
      await replay('17-member-exact-email', () =>
        service.lookup('Exact.Mail@Example.com', TH),
      );
      await replay('18-member-exact-email-lower-only', () =>
        service.lookup('exact.mail@example.com', TH),
      );
      await replay('19-member-exact-id', () => service.lookup(FROZEN, TH));
      await replay('20-member-exact-id-anonymized', () =>
        service.lookup(ANON, HQ_ACCESS),
      );
      await replay('21-member-exact-id-other-market', () =>
        service.lookup(ADA, VN),
      );
      await replay('22-member-exact-phone-ambiguous', () =>
        service.lookup('0812345000', TH),
      );
      await replay('23-member-exact-invalid', () =>
        service.lookup('not a member', TH),
      );
      await replay('24-member-exact-empty-country', () =>
        service.lookup(ADA, EMPTY),
      );
      await replay('25-member-exact-null-market-excluded', () =>
        service.lookup(NULL_MARKET, TH),
      );
      await replay('26-member-exact-store-down', () =>
        new MemberLookupService(downPort()).lookup(ADA, TH),
      );
    });

    it('records the universal member search and the id expansion', async () => {
      const service = universal(livePort());
      await replay('27-universal-email-exact', () =>
        service.findMembers(
          'Ada.Prefix@Example.com',
          classifyUniversalQuery('Ada.Prefix@Example.com'),
          5,
          TH,
        ),
      );
      await replay('28-universal-phone-exact', () =>
        service.findMembers(
          '+66811111111',
          classifyUniversalQuery('+66811111111'),
          5,
          TH,
        ),
      );
      await replay('29-universal-id', () =>
        service.findMembers(ADA, classifyUniversalQuery(ADA), 5, VN),
      );
      await replay('30-universal-no-kind', () =>
        service.findMembers('hello', classifyUniversalQuery('hello'), 5, TH),
      );
      await replay('31-universal-empty-country-is-a-query', () =>
        service.findMembers(ADA, classifyUniversalQuery(ADA), 5, EMPTY),
      );
      await replay('32-universal-null-market-folds', () =>
        service.findMembers(
          'null.market@example.com',
          classifyUniversalQuery('null.market@example.com'),
          5,
          TH,
        ),
      );
      await replay('33-universal-by-ids-th', () =>
        service.membersByIds([ADA, VN_USER, NULL_MARKET, MISSING], TH),
      );
      await replay('34-universal-by-ids-empty', () =>
        service.membersByIds([], TH),
      );
      const many = Array.from(
        { length: 21 },
        (_, index) =>
          `63990c0000000000000002${index.toString(16).padStart(2, '0')}`,
      );
      await replay('35-universal-by-ids-limit', () =>
        service.membersByIds(many, HQ_ACCESS),
      );
      await replay('36-universal-store-down', () =>
        universal(downPort()).findMembers(
          ADA,
          classifyUniversalQuery(ADA),
          5,
          TH,
        ),
      );
    });

    it('records membership, subscription, tracking and linked-account reads', async () => {
      await replay('37-membership-search-th', () =>
        membership(livePort()).scopedMemberIds('a.b', TH),
      );
      await replay('38-membership-search-case', () =>
        membership(livePort()).scopedMemberIds('MI.XED', HQ_ACCESS),
      );
      await replay('39-membership-hq-no-search', () =>
        membership(livePort()).scopedMemberIds(undefined, HQ_ACCESS),
      );
      await replay('40-membership-th-no-search-folds-null', () =>
        membership(livePort()).scopedMemberIds(undefined, TH),
      );
      await replay('41-membership-empty-country', () =>
        membership(livePort()).scopedMemberIds('a.b', EMPTY),
      );
      await replay('42-membership-store-down', () =>
        membership(downPort()).scopedMemberIds('a.b', TH),
      );

      const holders = [oid(DOT), oid(WILD), oid(NULL_MARKET), oid(VN_USER)];
      const emailSearch: MemberTextSearch = {
        kind: 'emailOrUsername',
        text: 'a.b',
      };
      const noSearch: MemberTextSearch = { kind: 'none' };
      await replay('43-subscriptions-search-hq', () =>
        subscriptions(livePort()).membersIn(holders, emailSearch, HQ_ACCESS),
      );
      await replay('44-subscriptions-th-folds-null', () =>
        subscriptions(livePort()).membersIn(holders, noSearch, TH),
      );
      await replay('45-subscriptions-empty-holders', () =>
        subscriptions(livePort()).membersIn([], emailSearch, TH),
      );
      await replay('46-subscriptions-store-down', () =>
        subscriptions(downPort()).membersIn([oid(ADA)], noSearch, TH),
      );

      await replay('47-tracking-email-search', () =>
        livePort().listMemberIdsByEmailSearch('a.b', 500),
      );
      await replay('48-tracking-market-scope', () =>
        livePort().listMemberIdsInMarketScope(TH.countrySet),
      );
      await replay('49-tracking-store-down', () =>
        downPort().listMemberIdsByEmailSearch('a.b', 500),
      );

      const accounts = [{ _id: oid(ACCOUNT), buyerId: 'tmn.0812345678' }];
      await replay('50-linked-found', () =>
        cashbackFinder(livePort(), accounts)
          .myCashbackPeopleOf(['tmn.0812345678'])
          .then(people),
      );
      await replay('51-linked-empty-subs', () =>
        cashbackFinder(livePort(), accounts)
          .myCashbackPeopleOf([])
          .then(people),
      );
      await replay('52-linked-no-accounts', () =>
        cashbackFinder(livePort(), [])
          .myCashbackPeopleOf(['tmn.0812345678'])
          .then(people),
      );
      await replay('53-linked-store-down', () =>
        cashbackFinder(downPort(), accounts).myCashbackPeopleOf([
          'tmn.0812345678',
        ]),
      );
    });
  },
);
