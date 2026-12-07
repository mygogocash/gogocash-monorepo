import {
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  DataAccessModule,
  POSTGRES_POOL,
} from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { User } from 'src/user/schemas/user.schema';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminBannersPort } from './admin-banners.port';
import {
  ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
  MongoAdminMyCashbackUsersAdapter,
} from './admin-mycashback-users.mongo.adapter';
import {
  AdminMyCashbackUsersPort,
  type MyCashbackUsersCriteria,
} from './admin-mycashback-users.port';
import { PostgresAdminMyCashbackUsersAdapter } from './admin-mycashback-users.postgres.adapter';
import { AdminModule } from './admin.module';
import { AdminService } from './admin.service';
import {
  FakeMyCashbackUsersStore,
  type FakeModelName,
} from './testing/fake-admin-mycashback-users-models';
import { AdminOfferRoutesRecordedModule } from './testing/offer-routes-recording';
import { UserAdmin } from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 12: the admin MyCashback-users port is wired as production
 * wires it. `AdminModule` (and the recorded offer routes' module, which the
 * MyCashback-user recordings boot) lists the provider; `AdminService` takes
 * the port in the UserMyCashback model's place (index 10), so no positional
 * argument moves and the service keeps its 39 arguments, and not as
 * `@Optional()`, so a module without the provider fails to boot; the service
 * no longer injects the UserMyCashback model and still injects the User
 * model (other methods read it). The adapter gets its two models by their own
 * tokens: each neighbouring model token here is a stand-in that refuses every
 * call, and each method must reach its own model only, so a crossed
 * `@InjectModel` fails here.
 */
const HEX = '6c12aa000000000000000005';
const MEMBER = '6c12bb000000000000000005';
const NONE: MyCashbackUsersCriteria = {
  search: '',
  status: '',
  bannedFilter: '',
};

/** A model stand-in that refuses every call: the token was crossed. */
function crossed(model: string) {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key !== 'string' || key === 'then') return undefined;
        return () => {
          throw new Error(`the ${model} model was reached for ${key}`);
        };
      },
    },
  );
}

async function wired() {
  const store = new FakeMyCashbackUsersStore();
  store.insertAccounts([{ _id: new Types.ObjectId(HEX), buyerId: 'b-5' }]);
  store.insertMembers([
    {
      _id: new Types.ObjectId(MEMBER),
      id_firebase: 'synthetic-firebase-5',
      mycashback_linked_ids: [new Types.ObjectId(HEX)],
    },
  ]);
  const { accountModel, memberModel } = store.models();
  const moduleRef = await Test.createTestingModule({
    providers: [
      ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
      { provide: getModelToken(UserMyCashback.name), useValue: accountModel },
      { provide: getModelToken(User.name), useValue: memberModel },
      ...[Conversion.name, Withdraw.name, UserAdmin.name].map((model) => ({
        provide: getModelToken(model),
        useValue: crossed(model),
      })),
    ],
  }).compile();
  return { port: moduleRef.get(AdminMyCashbackUsersPort), store };
}

const declaredOf = (target: object) =>
  (
    (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, target) ?? []) as Array<{
      index: number;
      param: unknown;
    }>
  )
    .slice()
    .sort((a, b) => a.index - b.index);

describe("the admin MyCashback-users port's wiring (#6402 Part 12)", () => {
  it('lists the service and the port provider in AdminModule and in the recorded offer routes module', () => {
    for (const module of [AdminModule, AdminOfferRoutesRecordedModule]) {
      const providers = Reflect.getMetadata(
        MODULE_METADATA.PROVIDERS,
        module,
      ) as unknown[];
      expect(providers).toContain(AdminService);
      expect(providers).toContain(ADMIN_MYCASHBACK_USERS_PORT_PROVIDER);
    }
  });

  it("gives AdminService the port in the UserMyCashback model's place (index 10), once, of 37 arguments, and not as optional", () => {
    const params = Reflect.getMetadata(
      'design:paramtypes',
      AdminService,
    ) as unknown[];
    expect(params.indexOf(AdminMyCashbackUsersPort)).toBe(10);
    expect(params.length).toBe(37);
    expect(
      params.filter((param) => param === AdminMyCashbackUsersPort),
    ).toHaveLength(1);
    // Its neighbour keeps its place: the banners port at 12.
    expect(params.indexOf(AdminBannersPort)).toBe(11);
    const optional = (Reflect.getMetadata(
      OPTIONAL_DEPS_METADATA,
      AdminService,
    ) ?? []) as number[];
    expect(optional).not.toContain(10);
  });

  it('no longer injects the UserMyCashback model into AdminService, still injects the User model (5), and keeps Conversion at 9', () => {
    const declared = declaredOf(AdminService);
    expect(
      declared.find((d) => d.param === getModelToken(UserMyCashback.name)),
    ).toBeUndefined();
    expect(declared.find((d) => d.index === 10)).toBeUndefined();
    expect(
      declared.find((d) => d.param === getModelToken(User.name))?.index,
    ).toBe(5);
    expect(
      declared.find((d) => d.param === getModelToken(Conversion.name))?.index,
    ).toBe(9);
  });

  it('refuses to build AdminService in a module without the port provider, naming the port', async () => {
    await expect(
      Test.createTestingModule({ providers: [AdminService] })
        // Every other dependency gets a stand-in; the port none, so Nest
        // throws its own "can't resolve" error for it.
        .useMocker((token) =>
          token === AdminMyCashbackUsersPort ? undefined : {},
        )
        .compile(),
    ).rejects.toThrow(/AdminMyCashbackUsersPort/);
  });

  it("injects the adapter's two models by their own tokens, UserMyCashback then User, neither as optional", () => {
    expect(
      declaredOf(MongoAdminMyCashbackUsersAdapter).map((d) => d.param),
    ).toEqual([getModelToken(UserMyCashback.name), getModelToken(User.name)]);
    expect(
      Reflect.getMetadata(
        OPTIONAL_DEPS_METADATA,
        MongoAdminMyCashbackUsersAdapter,
      ),
    ).toBeUndefined();
  });

  it('provides the port by its MongoDB adapter', async () => {
    const { port } = await wired();
    expect(port).toBeInstanceOf(MongoAdminMyCashbackUsersAdapter);
  });

  const reaches: Array<
    [
      string,
      (port: AdminMyCashbackUsersPort) => Promise<unknown>,
      FakeModelName,
      string,
    ]
  > = [
    ['findMemberById', (p) => p.findMemberById(MEMBER), 'User', 'findById'],
    [
      'findMyCashbackUserById',
      (p) => p.findMyCashbackUserById(HEX),
      'UserMyCashback',
      'findById',
    ],
    [
      'findLinkOwnerMarket',
      (p) => p.findLinkOwnerMarket(HEX),
      'User',
      'findOne',
    ],
    [
      'listMyCashbackUsersByBalance',
      (p) => p.listMyCashbackUsersByBalance(NONE, { skip: 0, limit: 1 }),
      'UserMyCashback',
      'aggregate',
    ],
    [
      'listMyCashbackUsers',
      (p) => p.listMyCashbackUsers(NONE, 'name', { skip: 0, limit: 1 }),
      'UserMyCashback',
      'find',
    ],
    [
      'countMyCashbackUsers',
      (p) => p.countMyCashbackUsers(NONE),
      'UserMyCashback',
      'countDocuments',
    ],
    [
      'countMyCashbackUsersWithin',
      (p) => p.countMyCashbackUsersWithin(NONE, 5_000),
      'UserMyCashback',
      'countDocuments',
    ],
    [
      'listLinkedMyCashbackIds',
      (p) => p.listLinkedMyCashbackIds(),
      'User',
      'distinct',
    ],
    [
      'findMembersLinkingAny',
      (p) => p.findMembersLinkingAny([HEX]),
      'User',
      'find',
    ],
    [
      'listMatchedMyCashbackUserIds',
      (p) =>
        p.listMatchedMyCashbackUserIds(
          { ...NONE, search: 'b-5' },
          { limit: 100, maxTimeMS: 5_000 },
        ),
      'UserMyCashback',
      'find',
    ],
  ];
  it.each(reaches)(
    '%s reaches only the %s model',
    async (_name, call, model, method) => {
      const { port, store } = await wired();
      await call(port);
      expect(store.calls.map((entry) => [entry.model, entry.method])).toEqual([
        [model, method],
      ]);
    },
  );

  it('switches AdminMyCashbackUsersPort on DATA_STORE and fails closed without POSTGRES_POOL', async () => {
    const originalDataStore = process.env.DATA_STORE;
    const originalPostgresUrl = process.env.POSTGRES_URL;
    try {
      expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toEqual(
        expect.arrayContaining([DataAccessModule]),
      );
      const fakePool = {
        query: jest.fn(),
        connect: jest.fn(),
        end: jest.fn(),
      } as unknown as Pool;
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/gogocash_test?sslmode=require';

      const pgRef = await Test.createTestingModule({
        providers: [
          { provide: POSTGRES_POOL, useValue: fakePool },
          ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
        ],
      }).compile();
      expect(pgRef.get(AdminMyCashbackUsersPort)).toBeInstanceOf(
        PostgresAdminMyCashbackUsersAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            { provide: POSTGRES_POOL, useValue: null },
            ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (originalDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = originalDataStore;
      if (originalPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = originalPostgresUrl;
    }
  });
});
