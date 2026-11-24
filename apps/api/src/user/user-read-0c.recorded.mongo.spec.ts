import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';

import { MongoAdminLookupAdapter } from 'src/admin/lookup/admin-lookup.mongo.adapter';
import { AdminLookupService } from 'src/admin/lookup/admin-lookup.service';
import { MemberLookupService } from 'src/admin/member-lookup/member-lookup.service';
import { MembershipSummaryService } from 'src/admin/membership/membership-summary.service';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { SubscriptionsService } from 'src/admin/subscriptions/subscriptions.service';
import { MongoTransactionsAdapter } from 'src/admin/transactions/transactions.mongo.adapter';
import { TransactionsService } from 'src/admin/transactions/transactions.service';
import {
  classifyUniversalQuery,
  UniversalSearchService,
} from 'src/admin/universal-search/universal-search.service';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';

import { User, UserSchema } from './schemas/user.schema';
import { MongoUserReadAdapter } from './user-read.mongo.adapter';
import type { MemberTextSearch } from './user-read.port';

/**
 * #6399 Part 0c. Records what the nine admin User list reads return, and
 * which `users` commands they send, on the code before those reads move to
 * UserReadPort. Dates and ids are fixed. A second run of the same code is
 * byte-identical. The database name is masked. `$readPreference` is kept.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-read-0c',
);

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
const ACCOUNT = '63990c0000000000000000a1';
const MISSING = '63990c000000000000000099';

const USER_COLLECTIONS = new Set(['users', 'users_down']);
const DROPPED_COMMAND_FIELDS = new Set([
  '$clusterTime',
  '$db',
  'lsid',
  'txnNumber',
]);

let databaseName = '';

function mask(text: string): string {
  return databaseName ? text.split(databaseName).join('db') : text;
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId' &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  );
}

function plain(value: unknown): unknown {
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof RegExp) {
    return { $regex: value.source, $options: value.flags };
  }
  if (isObjectId(value)) return { $oid: value.toHexString() };
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') {
    const boxed = value as { _bsontype?: string; toString?: () => string };
    if (boxed._bsontype === 'Long' || boxed._bsontype === 'Int32') {
      return boxed.toString?.();
    }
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

type CommandEvent = {
  commandName: string;
  command: Record<string, unknown>;
};

function usersCommands(connection: () => Connection) {
  const seen: unknown[] = [];
  let listener: ((event: CommandEvent) => void) | undefined;
  const client = () => connection().getClient();
  return {
    begin() {
      seen.length = 0;
      if (listener) client().off('commandStarted', listener);
      listener = (event) => {
        const command = event.command;
        const collection =
          command.find ??
          command.count ??
          command.aggregate ??
          command.distinct;
        if (typeof collection !== 'string') return;
        if (!USER_COLLECTIONS.has(collection)) return;
        if (event.commandName === 'getMore') return;
        if (
          event.commandName === 'find' &&
          command.filter &&
          typeof command.filter === 'object' &&
          !Array.isArray(command.filter) &&
          Object.keys(command.filter as object).length === 0
        ) {
          return;
        }
        const kept: Record<string, unknown> = {
          commandName: event.commandName,
        };
        for (const key of Object.keys(command).sort()) {
          if (DROPPED_COMMAND_FIELDS.has(key)) continue;
          kept[key] = plain(command[key]);
        }
        seen.push(kept);
      };
      client().on('commandStarted', listener);
    },
    end() {
      if (listener) client().off('commandStarted', listener);
      listener = undefined;
      return seen.splice(0);
    },
  };
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response:
        typeof response === 'string' ? mask(response) : jsonReady(response),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: mask(error instanceof Error ? error.message : String(error)),
  };
}

function oid(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex);
}

function member(
  hex: string,
  fields: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    _id: oid(hex),
    id_firebase: hex,
    email: 'secret@example.com',
    username: 'recorded-member',
    name: 'Secret Name',
    mobile: '0800000000',
    market: 'TH',
    disabled: false,
    anonymized_at: null,
    ...fields,
  };
}

function withoutMarket(
  hex: string,
  fields: Record<string, unknown>,
): Record<string, unknown> {
  const doc = member(hex, fields);
  delete doc.market;
  return doc;
}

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

describeLocalMongo('Admin User list reads, recorded (#6399 Part 0c)', () => {
  jest.setTimeout(120_000);
  const database = `recorded_user_read_0c_${process.pid}_${Date.now()}`;
  let connection: Connection;
  let userModel: Model<User>;
  let brokenUsers: Model<User>;
  const replayed = new Set<string>();

  beforeAll(async () => {
    databaseName = database;
    connection = await mongoose
      .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
        autoIndex: false,
        autoCreate: false,
        monitorCommands: true,
        serverSelectionTimeoutMS: 10_000,
      })
      .asPromise();
    userModel = connection.model(User.name, UserSchema) as Model<User>;
    await userModel.createCollection();
    await createFailingView(connection, 'users', 'users_down');
    brokenUsers = connection.model(
      'UserDown',
      UserSchema,
      'users_down',
    ) as Model<User>;
  });

  afterAll(async () => {
    await connection?.dropDatabase().catch(() => undefined);
    await connection?.close();
    const orphans = existsSync(RECORDED_DIR)
      ? readdirSync(RECORDED_DIR)
          .filter((file) => file.endsWith('.json') && !replayed.has(file))
          .sort()
      : [];
    if (orphans.length > 0) {
      throw new Error(
        `No step replayed ${orphans.join(', ')} in ${RECORDED_DIR}.`,
      );
    }
  });

  beforeEach(async () => {
    const limitRows = Array.from({ length: 12 }, (_, index) => {
      const n = (index + 1).toString(16).padStart(2, '0');
      return member(`63990c0000000000000001${n}`, {
        email: `limituser${n}@ex.com`,
        username: `lim-${n}`,
      });
    });
    await userModel.collection.deleteMany({});
    await userModel.collection.insertMany([
      member(ADA, {
        email: 'Ada.Prefix@Example.com',
        username: 'AdaUser',
        mobile: '0811111111',
        verified_phone_e164: '+66811111111',
      }),
      member(ADA_LOWER, {
        email: 'ada.prefix@example.com',
        username: 'other-lower',
      }),
      member(ADA_INFIX, {
        email: 'xxada.prefix@example.com',
        username: 'infix-email',
      }),
      member(ADA_UPPER, {
        email: 'ADA.PREFIX@example.com',
        username: 'upper-email',
      }),
      member(DOT, {
        email: 'a.b@example.com',
        username: 'Mi.xed',
      }),
      member(WILD, {
        email: 'axb@example.com',
        username: 'Mixxed',
      }),
      member(NAME_INFIX, {
        email: 'other-name@example.com',
        username: 'xxMi.xed',
      }),
      member(VN_USER, {
        market: 'VN',
        email: 'vn.prefix@example.com',
        username: 'VnUser',
      }),
      withoutMarket(NULL_MARKET, {
        email: 'null.market@example.com',
        username: 'NullMarket',
      }),
      member(ANON, {
        email: 'anon.prefix@example.com',
        username: 'AnonUser',
        anonymized_at: new Date('2026-01-02T00:00:00.000Z'),
      }),
      member(PHONE_LOCAL, {
        email: 'phone-local@example.com',
        username: 'phone-local',
        mobile: '0899990001',
      }),
      member(PHONE_INFIX, {
        email: 'phone-infix@example.com',
        username: 'phone-infix',
        mobile: '11089999001',
      }),
      member(PHONE_E164, {
        email: 'phone-e164@example.com',
        username: 'phone-e164',
        mobile: '0800000002',
        verified_phone_e164: '+66899990002',
      }),
      member(PHONE_PLUS, {
        email: 'phone-plus@example.com',
        username: 'phone-plus',
        mobile: '+66899990003',
      }),
      member(LINKED, {
        email: 'linked@example.com',
        username: 'linked-member',
        mycashback_linked_ids: [oid(ACCOUNT)],
      }),
      member(EXACT_MAIL, {
        email: 'Exact.Mail@Example.com',
        username: 'exact-mail',
      }),
      member(EXACT_PHONE_A, {
        email: 'exact-a@example.com',
        username: 'exact-phone-a',
        mobile: '0812345000',
      }),
      member(EXACT_PHONE_B, {
        email: 'exact-b@example.com',
        username: 'exact-phone-b',
        mobile: '0800000003',
        verified_phone_e164: '+66812345000',
      }),
      member(FROZEN, {
        email: 'frozen@example.com',
        username: 'frozen-member',
        disabled: true,
        wallet_frozen: true,
        wallet_frozen_at: new Date('2026-03-01T00:00:00.000Z'),
      }),
      member('63990c00000000000000010d', {
        email: 'xxlimituser@ex.com',
        username: 'limit-infix',
      }),
      withoutMarket('63990c00000000000000010e', {
        email: 'limitusernull@ex.com',
        username: 'limit-null',
      }),
      member('63990c00000000000000010f', {
        market: 'VN',
        email: 'limituservn@ex.com',
        username: 'limit-vn',
      }),
      member('63990c000000000000000110', {
        email: 'limituseranon@ex.com',
        username: 'limit-anon',
        anonymized_at: new Date('2026-01-02T00:00:00.000Z'),
      }),
      ...limitRows,
    ]);
  });

  const recorder = usersCommands(() => connection);

  async function replay(name: string, body: () => Promise<unknown>) {
    replayed.add(`${name}.json`);
    const before = await userModel.collection.countDocuments();
    recorder.begin();
    let output: unknown;
    try {
      output = { ok: true, value: jsonReady(await body()) };
    } catch (error) {
      output = thrown(error);
    }
    const live = {
      output,
      reads: recorder.end(),
      rowCount: {
        before,
        after: await userModel.collection.countDocuments(),
      },
    };
    const file = path.join(RECORDED_DIR, `${name}.json`);
    if (!existsSync(file)) {
      if (process.env.RECORD_RESPONSES !== '1') {
        throw new Error(
          `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
        );
      }
      mkdirSync(RECORDED_DIR, { recursive: true });
      writeFileSync(file, `${JSON.stringify(live, null, 2)}\n`, {
        flag: 'wx',
      });
      return;
    }
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    expect(live).toStrictEqual(recorded);
  }

  function port(users: Model<User>) {
    return new MongoUserReadAdapter(users as never);
  }

  function lookup(users: Model<User>) {
    return new AdminLookupService(
      port(users),
      // #6402 Part 6: the record models sit behind the lookup's port adapter.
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

  function universal(users: Model<User>) {
    return new UniversalSearchService(port(users), {} as never) as unknown as {
      findMembers(
        query: string,
        kinds: ReadonlySet<string>,
        limit: number,
        access: AdminGeoAccess,
      ): Promise<unknown>;
      membersByIds(ids: string[], access: AdminGeoAccess): Promise<unknown>;
    };
  }

  function membership(users: Model<User>) {
    return new MembershipSummaryService(
      {} as never,
      port(users),
    ) as unknown as {
      scopedMemberIds(
        search: string | undefined,
        access: AdminGeoAccess,
      ): Promise<Types.ObjectId[] | null>;
    };
  }

  function subscriptions(users: Model<User>) {
    return new SubscriptionsService(
      port(users),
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

  function tracking(users: Model<User>) {
    return port(users);
  }

  function cashbackFinder(
    users: Model<User>,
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
      port(users),
    ) as unknown as {
      myCashbackPeopleOf(
        subs: readonly unknown[],
      ): Promise<Map<string, Types.ObjectId[]>>;
    };
  }

  it('records the admin member search, the owner markets, and a store failure', async () => {
    const service = lookup(userModel);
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
      lookup(brokenUsers).findMembers(ADA, TH),
    );
  });

  it('records the exact member lookup', async () => {
    const service = new MemberLookupService(port(userModel));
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
      new MemberLookupService(port(brokenUsers)).lookup(ADA, TH),
    );
  });

  it('records the universal member search and the id expansion', async () => {
    const service = universal(userModel);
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
      universal(brokenUsers).findMembers(
        ADA,
        classifyUniversalQuery(ADA),
        5,
        TH,
      ),
    );
  });

  it('records membership, subscription, tracking and linked-account reads', async () => {
    await replay('37-membership-search-th', () =>
      membership(userModel).scopedMemberIds('a.b', TH),
    );
    await replay('38-membership-search-case', () =>
      membership(userModel).scopedMemberIds('MI.XED', HQ_ACCESS),
    );
    await replay('39-membership-hq-no-search', () =>
      membership(userModel).scopedMemberIds(undefined, HQ_ACCESS),
    );
    await replay('40-membership-th-no-search-folds-null', () =>
      membership(userModel).scopedMemberIds(undefined, TH),
    );
    await replay('41-membership-empty-country', () =>
      membership(userModel).scopedMemberIds('a.b', EMPTY),
    );
    await replay('42-membership-store-down', () =>
      membership(brokenUsers).scopedMemberIds('a.b', TH),
    );

    const holders = [oid(DOT), oid(WILD), oid(NULL_MARKET), oid(VN_USER)];
    const emailSearch: MemberTextSearch = {
      kind: 'emailOrUsername',
      text: 'a.b',
    };
    const noSearch: MemberTextSearch = { kind: 'none' };
    await replay('43-subscriptions-search-hq', () =>
      subscriptions(userModel).membersIn(holders, emailSearch, HQ_ACCESS),
    );
    await replay('44-subscriptions-th-folds-null', () =>
      subscriptions(userModel).membersIn(holders, noSearch, TH),
    );
    await replay('45-subscriptions-empty-holders', () =>
      subscriptions(userModel).membersIn([], emailSearch, TH),
    );
    await replay('46-subscriptions-store-down', () =>
      subscriptions(brokenUsers).membersIn([oid(ADA)], noSearch, TH),
    );

    await replay('47-tracking-email-search', () =>
      tracking(userModel).listMemberIdsByEmailSearch('a.b', 500),
    );
    await replay('48-tracking-market-scope', () =>
      tracking(userModel).listMemberIdsInMarketScope(TH.countrySet),
    );
    await replay('49-tracking-store-down', () =>
      tracking(brokenUsers).listMemberIdsByEmailSearch('a.b', 500),
    );

    const accounts = [{ _id: oid(ACCOUNT), buyerId: 'tmn.0812345678' }];
    await replay('50-linked-found', () =>
      cashbackFinder(userModel, accounts)
        .myCashbackPeopleOf(['tmn.0812345678'])
        .then(people),
    );
    await replay('51-linked-empty-subs', () =>
      cashbackFinder(userModel, accounts).myCashbackPeopleOf([]).then(people),
    );
    await replay('52-linked-no-accounts', () =>
      cashbackFinder(userModel, [])
        .myCashbackPeopleOf(['tmn.0812345678'])
        .then(people),
    );
    await replay('53-linked-store-down', () =>
      cashbackFinder(brokenUsers, accounts).myCashbackPeopleOf([
        'tmn.0812345678',
      ]),
    );
  });
});
