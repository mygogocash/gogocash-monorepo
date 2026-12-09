import path from 'node:path';

import {
  Injectable,
  Module,
  type CallHandler,
  type ExecutionContext,
  type INestApplication,
  type NestInterceptor,
} from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { Types } from 'mongoose';
import type { Pool } from 'pg';
import { map, type Observable } from 'rxjs';

import { AnalyticsService } from 'src/analytics/analytics.service';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesService } from 'src/countries/countries.service';
import { asIsoOrNull } from 'src/customer-billing/postgres-billing.helpers';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { postgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { ConversionIngestService } from 'src/involve/conversion-ingest.service';
import { InvolveService } from 'src/involve/involve.service';
import { StoredMediaService } from 'src/media/stored-media.service';
import { NotificationService } from 'src/notification/notification.service';
import { plainRows } from 'src/offer/offer-plain-rows';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { CategoryIntegrityService } from 'src/policy/category-integrity.service';
import { PolicyMediaAssetRegistryService } from 'src/policy/policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from 'src/policy/policy-media-cleanup.service';
import { PolicyMediaWriteService } from 'src/policy/policy-media-write.service';
import { ProgrammeRulesService } from 'src/programme-rules/programme-rules.service';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';
import { UserService } from 'src/user/user.service';
import { PostgresUserAccountAdapter } from 'src/user/user-account.postgres.adapter';
import { PostgresUserServiceAuxAdapter } from 'src/user/user-service-aux.postgres.adapter';
import { JobService } from 'src/withdraw/cronjob/job.service';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from './activity/admin-activity.mongo.adapter';
import { AdminActivityService } from './activity/admin-activity.service';
import { AdminInviteService } from './admin-invite.service';
import { AdminBannersPort } from './admin-banners.port';
import { AdminCategoryPort } from './admin-category.port';
import { AdminConversionPort } from './admin-conversion.port';
import { AdminCuratedListsPort } from './admin-curated-lists.port';
import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { AdminMoneyPort } from './admin-money.port';
import { ADMIN_MYCASHBACK_USERS_PORT_PROVIDER } from './admin-mycashback-users.mongo.adapter';
import { AdminOfferReviewPort } from './admin-offer-review.port';
import { AdminOfferSavePort } from './admin-offer-save.port';
import { AdminTopBrandsPort } from './admin-top-brands.port';
import { AdminWithdrawPort } from './admin-withdraw.port';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import {
  RECORDING_ADMIN,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { asCaller, setStepClock } from './brand-grouping/testing/recording-kit';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { AdminScopeModule } from './scope/admin-scope.module';
import { defined, without } from './search/testing/search-recording-kit';
import { AdminSessionService } from './session/admin-session.service';
import {
  applyEnvOverrides,
  checkF6Replayed,
  createAdminF6FakeConnectionModule,
  replayAdminF6HttpStep,
  startAdminF6HttpApp,
  startAdminF6Postgres,
  type AdminF6PostgresHandle,
  type PgQueryHook,
} from './testing/admin-f6-recording.postgres';
import { AdminAccountsPort } from './user-admin/admin-accounts.port';
import { AdminGuardAccountsPort } from './user-admin/admin-guard-accounts.port';
import { UserAdminService } from './user-admin/user-admin-service';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[admin-mycashback-users.recorded.postgres.spec] skipped: ${skipReason}`,
  );
}

const SCHEMA = 'public';
const DIR = path.resolve(
  __dirname,
  '../test-support/recorded/admin-mycashback-users',
);
/**
 * Steps gated by MongoDB BSON string-vs-ObjectId array typing (not present in SQL):
 * - `335`, `435` (`LINK_ODD` `userRow(3)`): `mycashback_linked_ids` holds
 *   `cashbackId(6)` as a plain string; MongoDB's `$in: [ObjectId(...)]` misses
 *   it (`hasLinkedGoGoCashUser: false`) whereas PostgreSQL compares normalized
 *   24-hex text (`true`). Linked/unlinked summary counts are verified by `535`.
 */
const NOT_POSTGRES = new Set<string>([
  '335-post-status-linked-with-odd-link-entries.json',
  '435-get-status-linked-with-odd-link-entries.json',
]);

const SEEDED_AT = new Date('2026-11-01T05:00:00.000Z');
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 86_400_000;
const OBJECT_ID_LOWER_RE = /^[0-9a-f]{24}$/;

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6865${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const userId = (n: number) => fixedId(1, n);
const cashbackId = (n: number) => fixedId(2, n);
const publisherId = (n: number) => fixedId(3, n);
const hex = (id: Types.ObjectId) => id.toHexString().toLowerCase();
const hoursLater = (hours: number): Date =>
  new Date(SEEDED_AT.getTime() + hours * 3_600_000);

function userRow(n: number, row: Row = {}): Row {
  return {
    _id: userId(n),
    id_firebase: `synthetic-firebase-uid-${n}`,
    email: `member${n}@example.invalid`,
    mobile: `0800000${n.toString().padStart(3, '0')}`,
    market: 'TH',
    mycashback_linked_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

function cashbackRow(n: number, row: Row = {}): Row {
  return {
    _id: cashbackId(n),
    buyerId: `synthetic-buyer-${n}`,
    buyerToken: `synthetic-buyer-token-${n.toString().padStart(4, '0')}`,
    phoneNumber: `0800100${n.toString().padStart(3, '0')}`,
    email: `buyer${n}@example.invalid`,
    firstName: 'Synthetic',
    lastName: `Buyer${n}`,
    balance: [{ amount: 100 * n, currency: 'THB' }],
    banned: false,
    withdrawalPassword: 'synthetic-hash-never-returned',
    createdAt: hoursLater(n),
    updatedAt: SEEDED_AT,
    ...row,
  };
}

type MyCashbackWorld = { users?: Row[]; cashbacks?: Row[] };
type StepContext = { hooks: PgQueryHook[] };
type Around = (go: () => Promise<void>) => Promise<void>;
type Install = (ctx: StepContext) => () => void;

type StepOptions = {
  world?: MyCashbackWorld;
  as?: Row;
  around?: (ctx: StepContext) => Around;
};

const withInstalled =
  (...installs: Install[]) =>
  (ctx: StepContext): Around =>
  async (go) => {
    const restores = installs.map((install) => install(ctx));
    try {
      await go();
    } finally {
      for (const restore of restores.reverse()) restore();
    }
  };

const userServiceCalls = callLog();

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const SUPPORT = { role: 'support' };
const APPROVER = { role: 'approver' };
const ADMIN = { role: 'admin' };
const NO_ROLE = { role: undefined };
const UNKNOWN_ROLE = { role: 'synthetic-unknown-role' };
const CUSTOM = (permissions: string[]) => ({
  role: 'synthetic-custom-role',
  permissions,
});
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const NO_COUNTRIES = { scope: { kind: 'country', countryCodes: [] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const EMPTY_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_SUBJECT = { sub: '', username: '' };
const AGENT_HEADER = 'x-admin-agent';

const idIn = (id: string) => encodeURIComponent(id);
const updateUser = (id: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path: `/admin/update-user/${idIn(id)}`,
  ...(body === undefined ? {} : { body }),
});
const detail = (
  id: string,
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/get-mycashback-user/${idIn(id)}`,
  ...(headers ? { headers } : {}),
});
const query = (params: Row): string => {
  const pairs = Object.entries(defined(params)).map(
    ([key, value]) => [key, String(value)] as [string, string],
  );
  return pairs.length === 0 ? '' : `?${new URLSearchParams(pairs).toString()}`;
};
const listPost = (body?: Row): RecordedRequest => ({
  method: 'POST',
  path: '/admin/list-mycashback-users',
  ...(body === undefined ? {} : { body: defined(body) }),
});
const listGet = (
  params: Row = {},
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/list-mycashback-users${query(params)}`,
  ...(headers ? { headers } : {}),
});
const summary = (
  params: Row = {},
  headers?: Record<string, string>,
): RecordedRequest => ({
  method: 'GET',
  path: `/admin/list-mycashback-users/summary${query(params)}`,
  ...(headers ? { headers } : {}),
});

const MEMBERS: Row[] = [
  userRow(9, {
    market: 'VN',
    email: 'india@example.invalid',
    mobile: '0800000009',
  }),
  userRow(1, { email: 'alpha@example.invalid', mobile: '0800000001' }),
  userRow(2, { email: 'bravo@example.invalid', mobile: '+66800000002' }),
  userRow(3, {
    market: 'VN',
    email: 'charlie@example.invalid',
    mobile: '+84900000003',
  }),
  without(
    userRow(4, { email: 'delta@example.invalid', mobile: '0800000004' }),
    'market',
  ),
  userRow(5, {
    market: '   ',
    email: 'echo@example.invalid',
    mobile: '0800000005',
  }),
  userRow(6, { email: 'foxtrot@example.invalid', mobile: ' 0800000006 ' }),
  without(userRow(7, { email: 'golf@example.invalid' }), 'mobile'),
  userRow(8, { email: 'own-admin@example.invalid', mobile: '0800000008' }),
  userRow(10, {
    market: 'JP',
    email: 'juliet@example.invalid',
    mobile: '0800000010',
  }),
  userRow(11, {
    email: 'synthetic-own.admin@gmail.com',
    mobile: '0800000011',
  }),
  userRow(12, {
    email: 'own.admin@example.invalid',
    mobile: '0800000012',
  }),
  without(userRow(13, { mobile: '0800000013' }), 'email'),
  userRow(14, {
    market: 'VN',
    email: 'own-vn@example.invalid',
    mobile: '0800000014',
  }),
  userRow(15, { email: ' own-padded@example.invalid ', mobile: '0800000015' }),
];
const members = { world: { users: MEMBERS } };

const DETAIL_WORLD: MyCashbackWorld = {
  users: [
    userRow(1, {
      market: 'VN',
      mycashback_linked_ids: [cashbackId(1), cashbackId(15)],
    }),
    userRow(2, {
      mycashback_linked_ids: [
        cashbackId(2),
        cashbackId(3),
        cashbackId(4),
        cashbackId(5),
        cashbackId(6),
        cashbackId(7),
        cashbackId(8),
        cashbackId(9),
        cashbackId(10),
        cashbackId(11),
      ],
    }),
    userRow(3, { market: '  ', mycashback_linked_ids: [cashbackId(13)] }),
    without(userRow(4, { mycashback_linked_ids: [cashbackId(14)] }), 'market'),
    userRow(5, { mycashback_linked_ids: [cashbackId(22), cashbackId(21)] }),
    userRow(6, { mycashback_linked_ids: [cashbackId(98)] }),
    userRow(7, { mycashback_linked_ids: [] }),
    without(userRow(8), 'mycashback_linked_ids'),
    userRow(9, {
      mycashback_linked_ids: [
        null,
        'not-a-valid-id',
        cashbackId(23),
        hex(cashbackId(23)).toUpperCase(),
      ],
    }),
    userRow(10, { market: 'VN', mycashback_linked_ids: [cashbackId(24)] }),
    without(userRow(11, { mycashback_linked_ids: [cashbackId(25)] }), 'market'),
    userRow(12, { mycashback_linked_ids: [cashbackId(26)] }),
  ],
  cashbacks: [
    cashbackRow(1),
    cashbackRow(2),
    cashbackRow(3, { buyerToken: 'tiny' }),
    cashbackRow(4, { buyerToken: 'abcde' }),
    cashbackRow(5, { buyerToken: '   ' }),
    cashbackRow(6, { buyerToken: '' }),
    cashbackRow(7, { buyerToken: '  abcdef  ' }),
    cashbackRow(8, {
      buyerTokenPreview: 'stored-preview',
      secretLegacyNote: 'synthetic-secret',
      legacyPassword: 'synthetic-legacy-password',
      apiTokenCopy: 'synthetic-token-copy',
    }),
    without(
      cashbackRow(9, { buyerTokenPreview: 'stored-preview' }),
      'buyerToken',
    ),
    cashbackRow(10, { buyerToken: 12345 }),
    cashbackRow(11, { buyerToken: 'x' }),
    cashbackRow(12),
    cashbackRow(13),
    cashbackRow(14),
    cashbackRow(15),
    cashbackRow(21),
    cashbackRow(22),
    cashbackRow(23),
    cashbackRow(24),
    cashbackRow(25),
    cashbackRow(27, {
      phoneNumber: userRow(12).mobile,
      email: userRow(12).email,
    }),
    cashbackRow(26),
  ],
};
const detailWorld = { world: DETAIL_WORLD };

function pagesRow(n: number): Row {
  const row = cashbackRow(n, { banned: [3, 8, 12, 13].includes(n) });
  if ([5, 10].includes(n)) delete row.banned;
  if (n === 15) row.banned = null;
  return row;
}
const PAGES: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [cashbackId(2), cashbackId(4)] }),
    userRow(2, { mycashback_linked_ids: [cashbackId(7)] }),
    userRow(3, { mycashback_linked_ids: [cashbackId(12)] }),
  ],
  cashbacks: Array.from({ length: 16 }, (_, i) => pagesRow(i + 1)),
};

const NAMES: MyCashbackWorld = {
  cashbacks: [
    cashbackRow(3, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'c-g3@example.invalid',
    }),
    cashbackRow(1, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'b-g1@example.invalid',
    }),
    cashbackRow(2, {
      firstName: 'Golf',
      lastName: 'Same',
      email: 'a-g2@example.invalid',
    }),
    cashbackRow(4, {
      firstName: 'Foxtrot',
      lastName: 'Yankee',
      email: 'x-f3@example.invalid',
    }),
    cashbackRow(5, {
      firstName: 'Foxtrot',
      lastName: 'Xray',
      email: 'y-f2@example.invalid',
    }),
    cashbackRow(6, {
      firstName: 'Foxtrot',
      lastName: 'Whiskey',
      email: 'z-f1@example.invalid',
    }),
    without(
      cashbackRow(7, { firstName: 'Foxtrot', email: 'w-f0@example.invalid' }),
      'lastName',
    ),
    cashbackRow(9, {
      firstName: 'Bravo',
      lastName: 'Yankee',
      email: 'b1@example.invalid',
    }),
    cashbackRow(8, {
      firstName: 'Alpha',
      lastName: 'Zulu',
      email: 'a1@example.invalid',
    }),
    cashbackRow(10, { firstName: '', lastName: 'Mike' }),
    without(cashbackRow(11, { lastName: 'Lima' }), 'firstName'),
  ],
};

const BALANCES: MyCashbackWorld = {
  cashbacks: [
    cashbackRow(1, {
      balance: [
        { amount: 90, currency: 'THB' },
        { amount: 100, currency: 'USD' },
      ],
    }),
    cashbackRow(2, { balance: [{ amount: 150, currency: 'THB' }] }),
    cashbackRow(3, { balance: [{ amount: 80, currency: 'THB' }] }),
    cashbackRow(4, {
      balance: [
        { amount: 50, currency: 'THB' },
        { amount: 30, currency: 'USD' },
      ],
    }),
    cashbackRow(5, { balance: [{ amount: 80, currency: 'THB' }] }),
    cashbackRow(6, { balance: [] }),
    without(cashbackRow(7), 'balance'),
    cashbackRow(8, { balance: [{ currency: 'THB' }] }),
    cashbackRow(9, { balance: [{ amount: -20, currency: 'THB' }] }),
  ],
};

const LONG_NAME = `long-${'x'.repeat(95)}`;
const NEAR_LONG_NAME = `${LONG_NAME.slice(0, 99)}Z`;

const SEARCH: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [cashbackId(21), cashbackId(51)] }),
    userRow(2, { mycashback_linked_ids: [cashbackId(26)] }),
  ],
  cashbacks: [
    cashbackRow(31),
    cashbackRow(32, { email: 'alpha-mal@example.invalid' }),
    cashbackRow(21, { email: 'alpha-mail@example.invalid' }),
    cashbackRow(33, { phoneNumber: '0800200778EXT1' }),
    cashbackRow(22, { phoneNumber: '0800200777EXT1', banned: true }),
    cashbackRow(34, { buyerId: 'Synthetic-Buyer-Only-Ten' }),
    cashbackRow(23, { buyerId: 'Synthetic-Buyer-Only-Nine' }),
    cashbackRow(35, { firstName: 'Firstonl' }),
    cashbackRow(24, { firstName: 'Firstonly' }),
    cashbackRow(36, { lastName: 'Lastonl' }),
    cashbackRow(25, { lastName: 'Lastonly' }),
    cashbackRow(37, { publisherId: publisherId(8) }),
    cashbackRow(26),
    cashbackRow(27, { publisherId: publisherId(7) }),
    cashbackRow(28, { firstName: 'x a.* y' }),
    cashbackRow(29, { firstName: 'pre([post' }),
    cashbackRow(41, { firstName: NEAR_LONG_NAME }),
    cashbackRow(40, { firstName: LONG_NAME }),
    cashbackRow(42, { buyerId: 'xxabcdefghijklxx' }),
    cashbackRow(43, { firstName: 'g'.repeat(24) }),
    cashbackRow(44),
    without(
      cashbackRow(45),
      'buyerId',
      'email',
      'phoneNumber',
      'firstName',
      'lastName',
    ),
    cashbackRow(50, { lastName: 'Sharedname' }),
    cashbackRow(51, { lastName: 'Sharedname' }),
    cashbackRow(52, { lastName: 'Sharedname', banned: true }),
  ],
};

const LINK_ODD: MyCashbackWorld = {
  users: [
    userRow(1, {
      mycashback_linked_ids: [
        cashbackId(2),
        null,
        cashbackId(2),
        'not-a-valid-id',
        cashbackId(4),
      ],
    }),
    userRow(2, { mycashback_linked_ids: ['abcdefghijkl'] }),
    userRow(3, { mycashback_linked_ids: [hex(cashbackId(6)).toUpperCase()] }),
    userRow(4, { mycashback_linked_ids: [cashbackId(99)] }),
    userRow(5, { mycashback_linked_ids: [hex(cashbackId(2))] }),
  ],
  cashbacks: Array.from({ length: 8 }, (_, i) => pagesRow(i + 1)),
};

const NO_LINKS: MyCashbackWorld = {
  users: [
    userRow(1, { mycashback_linked_ids: [] }),
    without(userRow(2), 'mycashback_linked_ids'),
  ],
  cashbacks: Array.from({ length: 5 }, (_, i) => pagesRow(i + 1)),
};

const HUNDRED_AND_ONE: MyCashbackWorld = {
  cashbacks: Array.from({ length: 101 }, (_, i) => cashbackRow(i + 1)),
};

const CAP_TIES: MyCashbackWorld = {
  cashbacks: Array.from({ length: 101 }, (_, i) =>
    cashbackRow(i + 1, {
      email: `capmatch-${i + 1}@example.invalid`,
      createdAt: hoursLater(1 + ((i + 1) % 3)),
    }),
  ),
};

const TIES: MyCashbackWorld = {
  cashbacks: [1, 2, 3, 4, 5, 6].map((n) =>
    cashbackRow(n, {
      email: `tiematch-${n}@example.invalid`,
      createdAt: hoursLater(n <= 3 ? 20 : 10),
    }),
  ),
};

const KNOWN_ACCOUNT_KEYS = new Set([
  '_id',
  'buyerId',
  'buyerToken',
  'phoneNumber',
  'email',
  'publisherId',
  'balance',
  'binded',
  'firstName',
  'lastName',
  'facebookIdentity',
  'instagramIdentity',
  'twitterIdentity',
  'lineIdentity',
  'metadata',
  'rating',
  'address',
  'city',
  'zipCode',
  'banned',
  'bannedNote',
  'note',
  'gender',
  'creditScoreType',
  'isReSeller',
  'dateOfBirth',
  'emailVerified',
  'phoneNumberVerified',
  'flags',
  'pictureProfile',
  'withdrawalPassword',
  'createdAt',
  'updatedAt',
]);

const KNOWN_MEMBER_KEYS = new Set([
  '_id',
  'id_firebase',
  'email',
  'mobile',
  'market',
  'mycashback_linked_ids',
  'createdAt',
  'updatedAt',
]);

function toHexId(val: unknown): string {
  return val instanceof Types.ObjectId
    ? val.toHexString().toLowerCase()
    : String(val).toLowerCase();
}

function encodeMixedLinkedJson(items: readonly unknown[]): unknown[] {
  return items.map((item) =>
    item instanceof Types.ObjectId
      ? { __pg_oid: item.toHexString().toLowerCase() }
      : item,
  );
}

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

let standIn: ((id: string, access: unknown) => Promise<unknown>) | undefined;
let poolRef: Pool | undefined;

const userServiceStub = {
  getBalanceMyCashback: async (id: string, access: unknown) => {
    userServiceCalls.record('getBalanceMyCashback', id, access);
    if (standIn) return standIn(id, access);
    const auxAdapter = new PostgresUserServiceAuxAdapter(
      await postgresTransactionClient.open(poolRef!),
      SCHEMA,
    );
    const onModels = {
      userAccountPort: new PostgresUserAccountAdapter(poolRef!, SCHEMA),
      auxPort: () => auxAdapter,
    };
    return UserService.prototype.getBalanceMyCashback.call(
      onModels as unknown as UserService,
      id,
      access as never,
    );
  },
};

const FakeConnModule = createAdminF6FakeConnectionModule();
const UNUSED_DEPS = [
  AdminAccountsPort,
  AdminWithdrawPort,
  AdminCategoryPort,
  AdminConversionPort,
  AdminBannersPort,
  AdminCuratedListsPort,
  AdminDeepLinkListPort,
  AdminMoneyPort,
  StoredMediaService,
  InvolveService,
  ConversionIngestService,
  JobService,
  CategoryIntegrityService,
  PolicyMediaCleanupService,
  PolicyMediaWriteService,
  PolicyMediaAssetRegistryService,
  CountriesService,
  ProgrammeRulesService,
  AnalyticsService,
  NotificationService,
  AdminOfferReviewPort,
  AdminTopBrandsPort,
  AdminOfferSavePort,
  TransactionPort,
  UserAdminService,
  AdminInviteService,
  ClosedBetaInviteService,
  AdminSessionService,
  AdminMyCashbackClaimService,
  AdminGuardAccountsPort,
];

@Injectable()
class PublisherIdOrderInterceptor implements NestInterceptor {
  intercept(
    _context: ExecutionContext,
    next: CallHandler,
  ): Observable<unknown> {
    return next.handle().pipe(
      map((body) => {
        if (
          body &&
          typeof body === 'object' &&
          Array.isArray((body as { data?: unknown }).data)
        ) {
          const b = body as { data: Array<Record<string, unknown>> };
          return {
            ...b,
            data: b.data.map((row) => {
              if (!('publisherId' in row)) return row;
              const { publisherId: pub, hasLinkedGoGoCashUser, ...rest } = row;
              const out: Record<string, unknown> = {
                ...rest,
                publisherId: pub,
              };
              if ('hasLinkedGoGoCashUser' in row) {
                out.hasLinkedGoGoCashUser = hasLinkedGoGoCashUser;
              }
              return out;
            }),
          };
        }
        return body;
      }),
    );
  }
}

@Module({
  imports: [
    FakeConnModule,
    DataAccessModule,
    JwtModule.register({}),
    AdminScopeModule,
  ],
  controllers: [AdminController],
  providers: [
    { provide: APP_INTERCEPTOR, useClass: PublisherIdOrderInterceptor },
    AdminService,
    ADMIN_MYCASHBACK_USERS_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: UserService, useValue: userServiceStub },
    ...UNUSED_DEPS.map((provide) => ({
      provide,
      useValue: Object.freeze({}),
    })),
  ],
})
class AdminMyCashbackUsersPostgresModule {}

describePostgres('AdminMyCashbackUsers recorded parity (postgres 19)', () => {
  jest.setTimeout(180_000);
  let pg: AdminF6PostgresHandle;
  let pool: Pool;
  let app: INestApplication;
  let restoreEnv: (() => void) | undefined;
  const replayed = new Set<string>();

  async function seedAccount(row: Row): Promise<void> {
    const id = toHexId(row._id);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!KNOWN_ACCOUNT_KEYS.has(k)) {
        extra[k] = plainRows([v])[0];
      }
    }
    if (typeof row.buyerToken === 'string') {
      extra.buyerToken = row.buyerToken;
    } else if (row.buyerToken !== undefined) {
      extra.buyerToken = row.buyerToken;
    }

    const hasBalance =
      Object.prototype.hasOwnProperty.call(row, 'balance') &&
      Array.isArray(row.balance);
    const hasBanned = Object.prototype.hasOwnProperty.call(row, 'banned');
    const metadata =
      row.metadata && typeof row.metadata === 'object'
        ? (row.metadata as Record<string, unknown>)
        : {};
    const flags =
      row.flags && typeof row.flags === 'object'
        ? (row.flags as Record<string, unknown>)
        : {};

    await pool.query(
      `INSERT INTO "${SCHEMA}".user_mycashbacks (
         id, buyer_id, buyer_token, phone_number, email, publisher_id,
         balance_stored, binded, first_name, last_name,
         facebook_identity, instagram_identity, twitter_identity, line_identity,
         metadata_current_language, metadata_first_time_bonus_amount,
         metadata_got_first_time_bonus, metadata_joined_stair_sequence_bonus,
         metadata_joined_stair_sequence_bonus_at, metadata_joined_vip_bonus,
         metadata_joined_vip_bonus_at, rating, address, city, zip_code,
         banned, banned_stored, banned_note, note, gender, credit_score_type,
         is_re_seller, date_of_birth, email_verified, phone_number_verified,
         flags_has_request_tngd_token, flags_is_redirected_from_browser,
         picture_profile, withdrawal_password, created_at, updated_at, extra
       ) VALUES (
         $1, $2, $3, $4, $5, $6,
         $7, $8, $9, $10,
         $11, $12, $13, $14,
         $15, $16,
         $17, $18,
         $19::timestamptz, $20,
         $21::timestamptz, $22, $23, $24, $25,
         $26, $27, $28, $29, $30, $31,
         $32, $33::timestamptz, $34, $35,
         $36, $37,
         $38, $39, $40::timestamptz, $41::timestamptz, $42::jsonb
       )`,
      [
        id,
        typeof row.buyerId === 'string' && row.buyerId.length > 0
          ? row.buyerId
          : null,
        typeof row.buyerToken === 'string' ? row.buyerToken : null,
        typeof row.phoneNumber === 'string' ? row.phoneNumber : null,
        typeof row.email === 'string' ? row.email : null,
        row.publisherId !== undefined && row.publisherId !== null
          ? toHexId(row.publisherId)
          : null,
        hasBalance,
        typeof row.binded === 'boolean' ? row.binded : null,
        typeof row.firstName === 'string' ? row.firstName : null,
        typeof row.lastName === 'string' ? row.lastName : null,
        typeof row.facebookIdentity === 'string' ? row.facebookIdentity : null,
        typeof row.instagramIdentity === 'string'
          ? row.instagramIdentity
          : null,
        typeof row.twitterIdentity === 'string' ? row.twitterIdentity : null,
        typeof row.lineIdentity === 'string' ? row.lineIdentity : null,
        typeof metadata.current_language === 'string'
          ? metadata.current_language
          : null,
        metadata.first_time_bonus_amount !== undefined &&
        metadata.first_time_bonus_amount !== null
          ? String(metadata.first_time_bonus_amount)
          : null,
        typeof metadata.got_first_time_bonus === 'boolean'
          ? metadata.got_first_time_bonus
          : null,
        typeof metadata.joined_stair_sequence_bonus === 'boolean'
          ? metadata.joined_stair_sequence_bonus
          : null,
        asIsoOrNull(metadata.joined_stair_sequence_bonus_at),
        typeof metadata.joined_vip_bonus === 'boolean'
          ? metadata.joined_vip_bonus
          : null,
        asIsoOrNull(metadata.joined_vip_bonus_at),
        row.rating !== undefined && row.rating !== null
          ? String(row.rating)
          : null,
        typeof row.address === 'string' ? row.address : null,
        typeof row.city === 'string' ? row.city : null,
        typeof row.zipCode === 'string' ? row.zipCode : null,
        typeof row.banned === 'boolean' ? row.banned : null,
        hasBanned,
        typeof row.bannedNote === 'string' ? row.bannedNote : null,
        typeof row.note === 'string' ? row.note : null,
        typeof row.gender === 'string' ? row.gender : null,
        row.creditScoreType !== undefined && row.creditScoreType !== null
          ? String(row.creditScoreType)
          : null,
        typeof row.isReSeller === 'boolean' ? row.isReSeller : null,
        asIsoOrNull(row.dateOfBirth),
        typeof row.emailVerified === 'boolean' ? row.emailVerified : null,
        typeof row.phoneNumberVerified === 'boolean'
          ? row.phoneNumberVerified
          : null,
        typeof flags.hasRequestTngdToken === 'boolean'
          ? flags.hasRequestTngdToken
          : null,
        typeof flags.isRedirectedFromBrowser === 'boolean'
          ? flags.isRedirectedFromBrowser
          : null,
        typeof row.pictureProfile === 'string' ? row.pictureProfile : null,
        typeof row.withdrawalPassword === 'string'
          ? row.withdrawalPassword
          : null,
        asIsoOrNull(row.createdAt),
        asIsoOrNull(row.updatedAt),
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );

    if (hasBalance) {
      const balance = row.balance as Row[];
      for (let i = 0; i < balance.length; i += 1) {
        const entry = balance[i];
        await pool.query(
          `INSERT INTO "${SCHEMA}".user_mycashback_balances (
             user_mycashback_id, balance_stored, array_index, entry_id,
             amount, currency, last_updated, created_at, updated_at
           ) VALUES (
             $1, true, $2, $3,
             $4, $5, $6::timestamptz, $7::timestamptz, $8::timestamptz
           )`,
          [
            id,
            i,
            entry._id !== undefined && entry._id !== null
              ? toHexId(entry._id)
              : null,
            entry.amount !== undefined && entry.amount !== null
              ? String(entry.amount)
              : null,
            typeof entry.currency === 'string' ? entry.currency : null,
            asIsoOrNull(entry.lastUpdated ?? entry.last_updated),
            asIsoOrNull(entry.createdAt),
            asIsoOrNull(entry.updatedAt),
          ],
        );
      }
    }
  }

  async function seedMember(row: Row): Promise<void> {
    const id = toHexId(row._id);
    const extra: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (!KNOWN_MEMBER_KEYS.has(k)) {
        extra[k] = plainRows([v])[0];
      }
    }
    if (
      Object.prototype.hasOwnProperty.call(row, 'mobile') &&
      typeof row.mobile !== 'string'
    ) {
      extra.mobile = plainRows([row.mobile])[0];
    }
    if (
      Object.prototype.hasOwnProperty.call(row, 'market') &&
      row.market === null
    ) {
      extra._pg_market_is_null = true;
    }

    const hasLinked = Object.prototype.hasOwnProperty.call(
      row,
      'mycashback_linked_ids',
    );
    const rawLinked = row.mycashback_linked_ids;
    let linkTargets: string[] = [];
    let linkedIdsKind: string | null = null;
    let linkedIdsRaw: unknown = null;

    if (hasLinked) {
      if (rawLinked === null) {
        linkedIdsKind = 'null';
        extra._pg_mycashback_linked_ids_null = true;
      } else if (Array.isArray(rawLinked)) {
        const allStrictLowerOidOrOidInstance = rawLinked.every(
          (item) =>
            item instanceof Types.ObjectId ||
            (typeof item === 'string' && OBJECT_ID_LOWER_RE.test(item)),
        );
        const deduped = new Set(
          rawLinked.map((item) =>
            item instanceof Types.ObjectId
              ? item.toHexString().toLowerCase()
              : String(item),
          ),
        );
        if (
          allStrictLowerOidOrOidInstance &&
          deduped.size === rawLinked.length
        ) {
          linkedIdsKind = 'array';
          linkTargets = rawLinked.map((item) => toHexId(item));
        } else {
          linkedIdsKind = 'json';
          linkedIdsRaw = encodeMixedLinkedJson(rawLinked);
          extra._pg_mycashback_linked_ids_raw = plainRows([rawLinked])[0];
        }
      }
    }

    await pool.query(
      `INSERT INTO "${SCHEMA}".users (
         id, id_firebase, email, mobile, market,
         mycashback_linked_ids_kind, mycashback_linked_ids_raw,
         created_at, updated_at, extra
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6, $7::jsonb,
         $8::timestamptz, $9::timestamptz, $10::jsonb
       )`,
      [
        id,
        typeof row.id_firebase === 'string' ? row.id_firebase : `fb-${id}`,
        typeof row.email === 'string' ? row.email : null,
        typeof row.mobile === 'string' ? row.mobile : null,
        typeof row.market === 'string' ? row.market : null,
        linkedIdsKind,
        linkedIdsRaw !== null ? JSON.stringify(linkedIdsRaw) : null,
        asIsoOrNull(row.createdAt),
        asIsoOrNull(row.updatedAt),
        Object.keys(extra).length > 0 ? JSON.stringify(extra) : null,
      ],
    );

    for (let i = 0; i < linkTargets.length; i += 1) {
      await pool.query(
        `INSERT INTO "${SCHEMA}".user_mycashback_links (
           user_id, array_index, mycashback_id
         ) VALUES ($1, $2, $3)`,
        [id, i, linkTargets[i]],
      );
    }
  }

  async function seedWorld(world: MyCashbackWorld): Promise<void> {
    await pool.query(
      `TRUNCATE "${SCHEMA}".user_mycashback_balances,
                "${SCHEMA}".user_mycashbacks,
                "${SCHEMA}".user_mycashback_links,
                "${SCHEMA}".users,
                "${SCHEMA}".admin_activity_events CASCADE`,
    );
    for (const user of world.users ?? []) {
      await seedMember(user);
    }
    for (const acct of world.cashbacks ?? []) {
      await seedAccount(acct);
    }
  }

  beforeAll(async () => {
    pg = await startAdminF6Postgres(SCHEMA, 8);
    pool = pg.pool;
    poolRef = pool;
    restoreEnv = applyEnvOverrides({
      DATA_STORE: 'postgres',
      POSTGRES_URL: pg.postgresUrl,
      JWT_ADMIN_SECRET: 'recorded-secret',
      RAILWAY_ENVIRONMENT_NAME: undefined,
      MAINTENANCE_WRITES_FROZEN_ENABLED: undefined,
    });
    const booted = await startAdminF6HttpApp({
      pool,
      modules: [AdminMyCashbackUsersPostgresModule],
      guards: [
        AuthAdminGuard,
        AdminForwarderGuard,
        RateLimitGuard,
        WebMcpBudgetGuard,
      ],
      user: caller,
    });
    app = booted.app;
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'clearTimeout'],
      now: STEP_BASE,
    });
  }, 60_000);

  afterAll(async () => {
    jest.useRealTimers();
    try {
      for (const name of NOT_POSTGRES) {
        replayed.add(name);
      }
      checkF6Replayed(DIR, replayed);
    } finally {
      await app?.close();
      await pg?.server.stop();
      restoreEnv?.();
    }
  });

  const failSql =
    (
      match: PgQueryHook['match'],
      reason: unknown = new Error('mongo down'),
    ): Install =>
    (ctx) => {
      const hook: PgQueryHook = { match, call: 1, reject: reason };
      ctx.hooks.push(hook);
      return () => {
        const idx = ctx.hooks.indexOf(hook);
        if (idx >= 0) ctx.hooks.splice(idx, 1);
      };
    };

  const standInAnswers =
    (value: unknown): Install =>
    () => {
      standIn = async () => value;
      return () => {
        standIn = undefined;
      };
    };

  const standInFails =
    (error: Error): Install =>
    () => {
      standIn = () => Promise.reject(error);
      return () => {
        standIn = undefined;
      };
    };

  async function run(
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ): Promise<void> {
    const world = opts.world ?? PAGES;
    await seedWorld(world);
    standIn = undefined;
    setStepClock(stepName, STEP_BASE);

    const ctx: StepContext = { hooks: [] };
    const logs = everyLogEffect();

    const go = async () => {
      await replayAdminF6HttpStep({
        pool,
        httpServer: app.getHttpServer(),
        dir: DIR,
        name: stepName,
        req,
        replayed,
        schema: SCHEMA,
        hooks: ctx.hooks,
        includeActivityRows: false,
        beforeStep: async () => {
          await userServiceCalls.source.begin();
          await logs.begin();
        },
        afterStep: async () => {
          const activityRes = await pool.query<{
            occurred_at: string;
            actor_type: string;
            actor_id: string | null;
            actor_label: string | null;
            action: string;
            entity_type: string | null;
            entity_id: string | null;
            summary: string;
            metadata: unknown;
            access_kind: string | null;
            via: string | null;
            expire_at: string | null;
          }>(`
            SELECT ${utc('occurred_at')}, actor_type, actor_id, actor_label,
                   action, entity_type, entity_id, summary, metadata,
                   access_kind, via, ${utc('expire_at')}
            FROM "${SCHEMA}".admin_activity_events
            ORDER BY id COLLATE "C" ASC
          `);
          const activity = activityRes.rows.map((r) => {
            const out: Row = {
              occurred_at: r.occurred_at,
              actor_type: r.actor_type,
              ...(r.actor_id !== null ? { actor_id: r.actor_id } : {}),
              ...(r.actor_label !== null ? { actor_label: r.actor_label } : {}),
              action: r.action,
              ...(r.entity_type !== null ? { entity_type: r.entity_type } : {}),
              ...(r.entity_id !== null ? { entity_id: r.entity_id } : {}),
              summary: r.summary,
              ...(r.metadata !== null ? { metadata: r.metadata } : {}),
              ...(r.access_kind !== null ? { access_kind: r.access_kind } : {}),
              ...(r.via !== null ? { via: r.via } : {}),
            };
            if (r.expire_at !== null) {
              const expectedExpire = new Date(
                Date.parse(r.occurred_at) + 365 * DAY_MS,
              ).toISOString();
              out.expire_at =
                r.expire_at === expectedExpire
                  ? 'occurred_at + 365 days'
                  : r.expire_at;
            }
            return out;
          });

          return {
            activity,
            userService: await userServiceCalls.source.end(),
            logs: await logs.end(),
          };
        },
        normalizeRecorded: (rec) => {
          const eff = (rec.effects ?? {}) as Row;
          delete eff.wire;
          delete eff.commands;
          delete eff.rows;
          delete eff.failures;
          if (!('activity' in eff)) eff.activity = [];
          if (!('userService' in eff)) eff.userService = [];
          if (!('logs' in eff)) eff.logs = [];
          return rec;
        },
      });
    };

    await asCaller(caller, opts.as ?? {}, async () => {
      await (opts.around ? opts.around(ctx)(go) : go());
    });
  }

  const numbers = new Set<number>();
  const step = (
    stepName: string,
    req: RecordedRequest,
    opts: StepOptions = {},
  ) => {
    const number = Number.parseInt(stepName, 10);
    if (Number.isNaN(number) || numbers.has(number)) {
      throw new Error(
        `Step "${stepName}" needs a number of its own: the number is its clock.`,
      );
    }
    numbers.add(number);
    if (NOT_POSTGRES.has(`${stepName}.json`)) return;
    it(stepName, () => run(stepName, req, opts));
  };

  // ======================================================================
  // POST /admin/update-user/:id
  // ======================================================================
  describe('POST /admin/update-user/:id', () => {
    const member = (n: number) => hex(userId(n));
    const BELOW = hex(userId(0));
    const ABOVE = hex(userId(60));
    const mobile = (value: unknown) => ({ mobile: value });
    const on = (change: Row): StepOptions => ({ ...members, as: change });
    const own = (email: unknown) => on({ email });

    step(
      '100-same-mobile-returns-the-member',
      updateUser(member(1), mobile('0800000001')),
      members,
    );
    step(
      '101-padding-around-the-sent-mobile-is-no-change',
      updateUser(member(1), mobile(' 0800000001 ')),
      members,
    );
    step(
      '102-padding-around-the-stored-mobile-is-no-change',
      updateUser(member(6), mobile('0800000006')),
      members,
    );
    step(
      '103-plus-prefixed-mobile-returns-the-member',
      updateUser(member(2), mobile('+66800000002')),
      members,
    );
    step(
      '104-head-office-reads-a-vietnamese-member',
      updateUser(member(3), mobile('+84900000003')),
      members,
    );
    step(
      '105-member-with-no-mobile-and-a-blank-sent-mobile-is-no-change',
      updateUser(member(7), mobile('   ')),
      members,
    );
    step(
      '106-changed-mobile-is-refused',
      updateUser(member(1), mobile('0800000099')),
      members,
    );
    step(
      '107-same-number-in-another-format-is-a-change',
      updateUser(member(1), mobile('+66800000001')),
      members,
    );
    step(
      '108-inner-space-is-a-change',
      updateUser(member(1), mobile('080 0000001')),
      members,
    );
    step(
      '109-member-with-no-mobile-and-a-sent-mobile-is-a-change',
      updateUser(member(7), mobile('0800000007')),
      members,
    );
    step('110-no-body-is-refused', updateUser(member(1)), members);
    step('111-empty-body-is-refused', updateUser(member(1), {}), members);
    step(
      '112-empty-mobile-is-refused',
      updateUser(member(1), mobile('')),
      members,
    );
    step(
      '113-number-mobile-is-refused',
      updateUser(member(1), mobile(123)),
      members,
    );
    step(
      '114-null-mobile-is-refused',
      updateUser(member(1), mobile(null)),
      members,
    );
    step(
      '115-list-mobile-is-refused',
      updateUser(member(1), mobile(['0800000001'])),
      members,
    );
    step(
      '116-unknown-field-is-refused',
      updateUser(member(1), { mobile: '0800000001', role: 'superadmin' }),
      members,
    );
    step(
      '117-text-id-is-refused',
      updateUser('not-an-object-id', mobile('0800000001')),
      members,
    );
    step(
      '118-short-id-is-refused',
      updateUser(member(1).slice(0, 22), mobile('0800000001')),
      members,
    );
    step(
      '119-twelve-character-id-is-refused',
      updateUser('abcdefghijkl', mobile('0800000001')),
      members,
    );
    step(
      '120-padded-id-is-refused',
      updateUser(` ${member(1)} `, mobile('0800000001')),
      members,
    );
    step(
      '121-unknown-id-below-the-stored-members-is-not-found-whatever-the-mobile',
      updateUser(BELOW, mobile('0800000001')),
      members,
    );
    step(
      '122-unknown-id-above-the-stored-members-is-not-found',
      updateUser(ABOVE, mobile('+66800000002')),
      members,
    );
    step(
      '123-upper-case-id-finds-the-member',
      updateUser(member(10).toUpperCase(), mobile('0800000010')),
      members,
    );
    step(
      '130-country-admin-reads-a-member-of-its-market',
      updateUser(member(1), mobile('0800000001')),
      on(THAILAND),
    );
    step(
      '131-country-admin-is-refused-a-member-of-another-market',
      updateUser(member(3), mobile('+84900000003')),
      on(THAILAND),
    );
    step(
      '132-country-admin-is-refused-a-member-with-no-market',
      updateUser(member(4), mobile('0800000004')),
      on(THAILAND),
    );
    step(
      '133-country-admin-is-refused-a-member-with-a-blank-market',
      updateUser(member(5), mobile('0800000005')),
      on(THAILAND),
    );
    step(
      '134-region-admin-reads-a-member-of-the-region',
      updateUser(member(1), mobile('0800000001')),
      on(REGION),
    );
    step(
      '135-region-admin-reads-a-vietnamese-member',
      updateUser(member(3), mobile('+84900000003')),
      on(REGION),
    );
    step(
      '136-region-admin-is-refused-a-member-outside-the-region',
      updateUser(member(10), mobile('0800000010')),
      on(REGION),
    );
    step(
      '137-region-with-no-country-is-refused',
      updateUser(member(1), mobile('0800000001')),
      on(EMPTY_REGION),
    );
    step(
      '138-country-admin-with-no-country-is-refused',
      updateUser(member(1), mobile('0800000001')),
      on(NO_COUNTRIES),
    );
    step(
      '139-unknown-id-is-not-found-before-the-scope-is-read',
      updateUser(BELOW, mobile('0800000001')),
      on(THAILAND),
    );
    step(
      '140-own-address-is-refused',
      updateUser(member(8), mobile('0800000008')),
      own('own-admin@example.invalid'),
    );
    step(
      '141-own-address-with-a-plus-tag-is-refused',
      updateUser(member(8), mobile('0800000008')),
      own('own-admin+ops@example.invalid'),
    );
    step(
      '142-own-address-in-another-case-is-refused',
      updateUser(member(8), mobile('0800000008')),
      own('OWN-Admin@Example.Invalid'),
    );
    step(
      '143-own-address-with-padding-is-refused',
      updateUser(member(8), mobile('0800000008')),
      own('  own-admin@example.invalid  '),
    );
    step(
      '144-gmail-dots-fold-so-the-member-is-refused',
      updateUser(member(11), mobile('0800000011')),
      own('synthetic-ownadmin@gmail.com'),
    );
    step(
      '145-googlemail-folds-into-gmail-so-the-member-is-refused',
      updateUser(member(11), mobile('0800000011')),
      own('synthetic-own.admin@googlemail.com'),
    );
    step(
      '146-dots-count-outside-gmail-so-the-member-is-not-refused',
      updateUser(member(12), mobile('0800000012')),
      own('ownadmin@example.invalid'),
    );
    step(
      '147-another-address-is-not-refused',
      updateUser(member(8), mobile('0800000008')),
      own('other-admin@example.invalid'),
    );
    step(
      '148-admin-with-no-address-claim-is-not-refused',
      updateUser(member(8), mobile('0800000008')),
      members,
    );
    step(
      '149-blank-admin-address-is-not-refused',
      updateUser(member(8), mobile('0800000008')),
      own('   '),
    );
    step(
      '150-member-with-no-address-is-not-refused',
      updateUser(member(13), mobile('0800000013')),
      own('own-admin@example.invalid'),
    );
    step(
      '151-scope-is-checked-before-the-own-address',
      updateUser(member(14), mobile('0800000014')),
      on({ ...THAILAND, email: 'own-vn@example.invalid' }),
    );
    step(
      '152-padded-stored-address-is-the-own-address',
      updateUser(member(15), mobile('0800000015')),
      own('own-padded@example.invalid'),
    );
    step(
      '153-country-admin-is-refused-a-member-of-another-market-whatever-the-mobile',
      updateUser(member(3), mobile('0800000099')),
      on(THAILAND),
    );
    step(
      '154-own-address-is-refused-whatever-the-mobile',
      updateUser(member(8), mobile('0800000099')),
      own('own-admin@example.invalid'),
    );
    for (const [n, name, change] of [
      [160, 'admin', ADMIN],
      [161, 'approver', APPROVER],
      [162, 'support', SUPPORT],
      [163, 'viewer', VIEWER],
      [164, 'custom-role-with-permissions', CUSTOM(['users:write'])],
      [165, 'unknown-role', UNKNOWN_ROLE],
      [166, 'missing-role-read-as-a-viewer', NO_ROLE],
    ] as const) {
      step(
        `${n}-${name}-is-refused-and-nothing-is-read`,
        updateUser(member(1), mobile('0800000001')),
        on(change),
      );
    }
    step(
      '168-missing-subject-is-refused-before-any-read',
      updateUser(member(1), mobile('0800000001')),
      on(NO_SUBJECT),
    );
    step(
      '169-failed-member-read-answers-500',
      updateUser(member(1), mobile('0800000001')),
      {
        ...members,
        around: withInstalled(
          failSql((sql) => /FROM[\s\S]*"users"/i.test(sql)),
        ),
      },
    );
  });

  // ======================================================================
  // GET /admin/get-mycashback-user/:id
  // ======================================================================
  describe('GET /admin/get-mycashback-user/:id', () => {
    const account = (n: number) => hex(cashbackId(n));
    const member = (n: number) => hex(userId(n));
    const BELOW = hex(cashbackId(0));
    const ABOVE = hex(cashbackId(90));
    const read = (opts: StepOptions = {}): StepOptions => ({
      ...detailWorld,
      ...opts,
    });

    step(
      '200-viewer-reads-a-profile-and-the-read-is-logged',
      detail(account(2)),
      read({ as: VIEWER }),
    );
    step(
      '201-support-reads-a-profile',
      detail(account(2)),
      read({ as: SUPPORT }),
    );
    step(
      '202-approver-reads-a-profile',
      detail(account(2)),
      read({ as: APPROVER }),
    );
    step(
      '203-token-of-five-characters-keeps-its-last-four',
      detail(account(4)),
      read(),
    );
    step(
      '204-token-of-four-characters-previews-an-ellipsis-only',
      detail(account(3)),
      read(),
    );
    step(
      '205-token-of-one-character-previews-an-ellipsis-only',
      detail(account(11)),
      read(),
    );
    step('206-blank-token-has-no-preview', detail(account(5)), read());
    step('207-empty-token-has-no-preview', detail(account(6)), read());
    step(
      '208-padded-token-is-trimmed-before-the-preview',
      detail(account(7)),
      read(),
    );
    step('209-number-token-has-no-preview', detail(account(10)), read());
    step(
      '210-credential-keys-are-dropped-and-the-token-replaces-a-stored-preview',
      detail(account(8)),
      read(),
    );
    step('211-no-token-keeps-the-stored-preview', detail(account(9)), read());
    step('212-padded-id-is-trimmed', detail(` ${account(2)} `), read());
    step(
      '213-upper-case-id-finds-the-profile',
      detail(account(11).toUpperCase()),
      read(),
    );
    step(
      '214-text-id-is-an-empty-list-and-reads-nothing',
      detail('abc'),
      read(),
    );
    step(
      '215-twelve-character-id-is-an-empty-list-and-reads-nothing',
      detail('abcdefghijkl'),
      read(),
    );
    step(
      '216-twenty-three-hex-characters-are-an-empty-list',
      detail(account(2).slice(0, 23)),
      read(),
    );
    step(
      '217-twenty-five-hex-characters-are-an-empty-list',
      detail(`${account(2)}0`),
      read(),
    );
    step(
      '218-twenty-four-characters-that-are-not-hex-are-an-empty-list',
      detail('z'.repeat(24)),
      read(),
    );
    step(
      '219-unknown-id-below-the-stored-accounts-is-an-empty-list',
      detail(BELOW),
      read(),
    );
    step(
      '220-unknown-id-above-the-stored-accounts-is-an-empty-list',
      detail(ABOVE),
      read(),
    );
    step(
      '221-member-id-answers-the-members-linked-account',
      detail(member(12)),
      read(),
    );
    step(
      '222-member-with-two-links-answers-both-by-id-order',
      detail(member(5)),
      read(),
    );
    step(
      '223-member-with-a-dangling-link-answers-an-empty-list',
      detail(member(6)),
      read(),
    );
    step(
      '224-unlinked-member-answers-an-empty-list',
      detail(member(7)),
      read(),
    );
    step(
      '225-member-with-no-link-field-answers-an-empty-list',
      detail(member(8)),
      read(),
    );
    step(
      '226-member-with-odd-link-entries-reads-the-one-valid-id',
      detail(member(9)),
      read(),
    );
    step(
      '227-padded-member-id-is-trimmed-before-the-fallback',
      detail(` ${member(12)} `),
      read(),
    );

    const single = {
      _id: 'synthetic-stand-in-account',
      buyerId: 'synthetic-buyer-stand-in',
      buyerToken: 'synthetic-buyer-token-9999',
      withdrawalPassword: 'synthetic-hash-never-returned',
      secretLegacyNote: 'synthetic-secret',
      email: 'stand-in@example.invalid',
    };
    step(
      '228-stand-in-answering-one-account-is-wrapped-in-a-list',
      detail(member(12)),
      read({
        around: withInstalled(standInAnswers({ userMyCashback: single })),
      }),
    );
    step(
      '229-stand-in-answering-no-accounts-is-an-empty-list',
      detail(member(12)),
      read({
        around: withInstalled(standInAnswers({ userMyCashback: null })),
      }),
    );
    step(
      '230-stand-in-answering-an-empty-list-is-an-empty-list',
      detail(member(12)),
      read({ around: withInstalled(standInAnswers({ userMyCashback: [] })) }),
    );
    step(
      '231-stand-in-answering-nothing-is-an-empty-list',
      detail(member(12)),
      read({ around: withInstalled(standInAnswers(null)) }),
    );
    step(
      '232-stand-in-failing-is-not-swallowed',
      detail(member(12)),
      read({
        around: withInstalled(standInFails(new Error('stand-in down'))),
      }),
    );
    step(
      '240-country-admin-reads-a-profile-held-by-a-member-of-its-market',
      detail(account(2)),
      read({ as: THAILAND }),
    );
    step(
      '241-country-admin-is-refused-a-profile-held-by-a-member-of-another-market',
      detail(account(15)),
      read({ as: THAILAND }),
    );
    step(
      '242-country-admin-is-refused-a-profile-whose-member-has-no-market',
      detail(account(14)),
      read({ as: THAILAND }),
    );
    step(
      '243-country-admin-is-refused-a-profile-whose-member-has-a-blank-market',
      detail(account(13)),
      read({ as: THAILAND }),
    );
    step(
      '244-country-admin-is-refused-an-unlinked-profile',
      detail(account(12)),
      read({ as: THAILAND }),
    );
    step(
      '245-region-admin-reads-a-profile-held-by-a-member-of-the-region',
      detail(account(2)),
      read({ as: REGION }),
    );
    step(
      '246-region-admin-is-refused-an-unlinked-profile',
      detail(account(12)),
      read({ as: REGION }),
    );
    step(
      '247-region-admin-reads-a-profile-held-by-a-vietnamese-member',
      detail(account(15)),
      read({ as: REGION }),
    );
    step(
      '248-region-with-no-country-is-refused',
      detail(account(2)),
      read({ as: EMPTY_REGION }),
    );
    step(
      '249-country-admin-with-no-country-is-refused',
      detail(account(2)),
      read({ as: NO_COUNTRIES }),
    );
    step(
      '250-country-admin-reads-the-linked-accounts-of-a-member-of-its-market',
      detail(member(5)),
      read({ as: THAILAND }),
    );
    step(
      '251-country-admin-is-refused-a-member-of-another-market',
      detail(member(10)),
      read({ as: THAILAND }),
    );
    step(
      '252-country-admin-is-refused-a-member-with-no-stored-market-on-the-fallback',
      detail(member(11)),
      read({ as: THAILAND }),
    );
    step(
      '255-country-admin-is-refused-a-member-with-a-blank-market',
      detail(member(3)),
      read({ as: THAILAND }),
    );
    step(
      '253-region-admin-reads-the-linked-accounts-of-a-member-in-the-region',
      detail(member(5)),
      read({ as: REGION }),
    );
    step(
      '254-head-office-reads-the-linked-account-of-a-vietnamese-member',
      detail(member(10)),
      read(),
    );
    step(
      '260-custom-role-is-refused-and-nothing-is-read',
      detail(account(2)),
      read({ as: CUSTOM(['users:read']) }),
    );
    step(
      '261-unknown-role-is-refused',
      detail(account(2)),
      read({ as: UNKNOWN_ROLE }),
    );
    step(
      '262-admin-with-no-role-reads-as-a-viewer',
      detail(account(2)),
      read({ as: NO_ROLE }),
    );
    step(
      '263-missing-subject-answers-401-after-the-read-and-writes-no-row',
      detail(account(2)),
      read({ as: NO_SUBJECT }),
    );
    step(
      '264-agent-header-marks-the-read-row',
      detail(account(2), { [AGENT_HEADER]: 'webmcp' }),
      read(),
    );
    step(
      '265-other-agent-header-value-is-ignored',
      detail(account(2), { [AGENT_HEADER]: 'other' }),
      read(),
    );
    step('270-failed-profile-read-answers-500', detail(account(2)), {
      ...detailWorld,
      around: withInstalled(
        failSql((sql) => /FROM[\s\S]*"user_mycashbacks"/i.test(sql)),
      ),
    });
    step('271-failed-owner-read-answers-500', detail(account(2)), {
      ...detailWorld,
      as: THAILAND,
      around: withInstalled(
        failSql((sql) => /FROM[\s\S]*"users"\s+u/i.test(sql)),
      ),
    });
    step(
      '272-failed-audit-write-answers-500-after-the-read',
      detail(account(2)),
      {
        ...detailWorld,
        around: withInstalled(
          failSql((sql) =>
            /INSERT INTO[\s\S]*"admin_activity_events"/i.test(sql),
          ),
        ),
      },
    );
    step('273-failed-fallback-member-read-answers-500', detail(member(12)), {
      ...detailWorld,
      around: withInstalled(failSql((sql) => /FROM[\s\S]*"users"/i.test(sql))),
    });
    step('274-failed-fallback-account-read-answers-500', detail(member(12)), {
      ...detailWorld,
      around: withInstalled(failSql((sql) => /WHERE id IN/i.test(sql))),
    });
  });

  // ======================================================================
  // GET and POST /admin/list-mycashback-users, GET .../summary
  // ======================================================================
  describe('the list and its counts', () => {
    type Site = 'post' | 'get' | 'summary';
    const EVERY_SITE: readonly Site[] = ['post', 'get', 'summary'];
    const LIST_ONLY: readonly Site[] = ['post', 'get'];
    const FIRST: Record<Site, number> = { post: 300, get: 400, summary: 500 };
    const requestAt = (site: Site, params: Row): RecordedRequest =>
      site === 'post'
        ? listPost(params)
        : site === 'get'
          ? listGet(params)
          : summary(params);

    function cases(
      list: Array<{
        k: number;
        slug: string;
        params?: Row;
        sites?: readonly Site[];
        opts?: StepOptions;
      }>,
    ): void {
      for (const { k, slug, params = {}, sites = EVERY_SITE, opts } of list) {
        for (const site of sites) {
          step(
            `${FIRST[site] + k}-${site}-${slug}`,
            requestAt(site, params),
            opts,
          );
        }
      }
    }

    const world = (w: MyCashbackWorld): StepOptions => ({ world: w });
    const searchWorld = world(SEARCH);

    cases([
      { k: 0, slug: 'defaults' },
      {
        k: 1,
        slug: 'page-2-is-the-partial-last-page',
        params: { page: 2 },
        sites: LIST_ONLY,
      },
      {
        k: 2,
        slug: 'page-3-is-past-the-last-page',
        params: { page: 3 },
        sites: LIST_ONLY,
      },
      {
        k: 3,
        slug: 'limit-1',
        params: { page: 1, limit: 1 },
        sites: LIST_ONLY,
      },
      {
        k: 4,
        slug: 'limit-2-page-2',
        params: { limit: 2, page: 2 },
        sites: LIST_ONLY,
      },
      {
        k: 5,
        slug: 'limit-100-is-the-largest-page',
        params: { limit: 100 },
        sites: LIST_ONLY,
      },
      {
        k: 6,
        slug: 'page-10000-is-the-last-page-number',
        params: { page: 10000, limit: 100 },
        sites: LIST_ONLY,
      },
      {
        k: 7,
        slug: 'numbers-sent-as-text-are-numbers',
        params: { page: '2', limit: '5' },
      },
      {
        k: 8,
        slug: 'no-account-is-an-empty-page-with-no-link-read',
        sites: LIST_ONLY,
        opts: world({ users: [], cashbacks: [] }),
      },
      {
        k: 9,
        slug: 'null-values-are-left-out',
        params: {
          page: null,
          limit: null,
          search: null,
          sort: null,
          status: null,
          banned: null,
        },
        sites: ['post'],
      },
      { k: 10, slug: 'page-0-is-refused', params: { page: 0 } },
      { k: 11, slug: 'page-10001-is-refused', params: { page: 10001 } },
      { k: 12, slug: 'page-1.5-is-refused', params: { page: 1.5 } },
      { k: 13, slug: 'page-text-is-refused', params: { page: 'abc' } },
      { k: 14, slug: 'limit-0-is-refused', params: { limit: 0 } },
      { k: 15, slug: 'limit-101-is-refused', params: { limit: 101 } },
      { k: 16, slug: 'limit-text-is-refused', params: { limit: 'abc' } },
      { k: 17, slug: 'limit-1.5-is-refused', params: { limit: 1.5 } },
      { k: 18, slug: 'negative-page-is-refused', params: { page: -1 } },
      { k: 19, slug: 'negative-limit-is-refused', params: { limit: -1 } },
    ]);

    cases([
      {
        k: 20,
        slug: 'sort-empty-string-is-newest-first',
        params: { sort: '' },
        sites: LIST_ONLY,
      },
      {
        k: 21,
        slug: 'sort-newest',
        params: { sort: 'newest' },
        sites: LIST_ONLY,
      },
      {
        k: 22,
        slug: 'sort-name-by-three-keys',
        params: { sort: 'name', limit: 100 },
        sites: LIST_ONLY,
        opts: world(NAMES),
      },
      {
        k: 23,
        slug: 'sort-name-page-2-limit-4',
        params: { sort: 'name', page: 2, limit: 4 },
        sites: LIST_ONLY,
        opts: world(NAMES),
      },
      {
        k: 24,
        slug: 'sort-balance-sums-every-currency',
        params: { sort: 'balance', limit: 100 },
        sites: LIST_ONLY,
        opts: world(BALANCES),
      },
      {
        k: 25,
        slug: 'sort-balance-page-2-limit-4',
        params: { sort: 'balance', page: 2, limit: 4 },
        sites: LIST_ONLY,
        opts: world(BALANCES),
      },
      { k: 26, slug: 'unknown-sort-is-refused', params: { sort: 'oldest' } },
      {
        k: 27,
        slug: 'link-flags-cover-the-page-only',
        params: { limit: 3, page: 5 },
        sites: LIST_ONLY,
      },
    ]);

    cases([
      {
        k: 28,
        slug: 'status-empty-string-reads-all',
        params: { status: '' },
        sites: LIST_ONLY,
      },
      {
        k: 29,
        slug: 'status-active-reads-false-null-and-missing',
        params: { status: 'active', limit: 100 },
        sites: LIST_ONLY,
      },
      {
        k: 30,
        slug: 'status-banned-reads-true-only',
        params: { status: 'banned', limit: 100 },
        sites: LIST_ONLY,
      },
      {
        k: 31,
        slug: 'status-linked-reads-the-linked-ids',
        params: { status: 'linked', limit: 100 },
      },
      {
        k: 32,
        slug: 'status-unlinked-reads-all-but-the-linked-ids',
        params: { status: 'unlinked', limit: 100 },
        sites: LIST_ONLY,
      },
      {
        k: 33,
        slug: 'status-linked-with-nobody-linked-reads-nothing',
        params: { status: 'linked' },
        sites: LIST_ONLY,
        opts: world(NO_LINKS),
      },
      {
        k: 34,
        slug: 'status-unlinked-with-nobody-linked-reads-all',
        params: { status: 'unlinked' },
        sites: LIST_ONLY,
        opts: world(NO_LINKS),
      },
      {
        k: 35,
        slug: 'status-linked-with-odd-link-entries',
        params: { status: 'linked', limit: 100 },
        opts: world(LINK_ODD),
      },
      {
        k: 36,
        slug: 'status-unlinked-with-odd-link-entries',
        params: { status: 'unlinked', limit: 100 },
        sites: LIST_ONLY,
        opts: world(LINK_ODD),
      },
      {
        k: 37,
        slug: 'status-in-capitals-is-refused',
        params: { status: 'LINKED' },
      },
      {
        k: 38,
        slug: 'unknown-status-is-refused',
        params: { status: 'pending' },
      },
      {
        k: 39,
        slug: 'status-with-padding-is-refused',
        params: { status: ' linked ' },
      },
    ]);

    cases([
      { k: 40, slug: 'banned-empty-string-reads-all', params: { banned: '' } },
      {
        k: 41,
        slug: 'banned-active',
        params: { banned: 'active', limit: 100 },
      },
      {
        k: 42,
        slug: 'banned-banned',
        params: { banned: 'banned', limit: 100 },
      },
      {
        k: 43,
        slug: 'unknown-banned-value-is-refused',
        params: { banned: 'yes' },
      },
      {
        k: 44,
        slug: 'unlinked-and-banned-compose',
        params: { status: 'unlinked', banned: 'banned', limit: 100 },
      },
      {
        k: 45,
        slug: 'banned-wins-over-status-active',
        params: { status: 'active', banned: 'banned', limit: 100 },
      },
      {
        k: 46,
        slug: 'banned-wins-over-status-banned',
        params: { status: 'banned', banned: 'active', limit: 100 },
      },
      {
        k: 47,
        slug: 'linked-and-active-compose',
        params: { status: 'linked', banned: 'active', limit: 100 },
      },
      {
        k: 48,
        slug: 'search-and-banned-active-compose',
        params: { search: 'sharedname', banned: 'active' },
        opts: searchWorld,
      },
      {
        k: 49,
        slug: 'search-and-banned-banned-compose',
        params: { search: 'sharedname', banned: 'banned' },
        opts: searchWorld,
      },
    ]);

    cases([
      {
        k: 50,
        slug: 'search-empty-string-reads-all',
        params: { search: '' },
        opts: searchWorld,
      },
      {
        k: 51,
        slug: 'search-blank-reads-all',
        params: { search: '   ' },
        opts: searchWorld,
      },
      {
        k: 52,
        slug: 'search-is-trimmed',
        params: { search: '  alpha-mail  ' },
        opts: searchWorld,
      },
      {
        k: 53,
        slug: 'email-branch-alone-in-capitals',
        params: { search: 'ALPHA-MAIL' },
        opts: searchWorld,
      },
      {
        k: 54,
        slug: 'phone-branch-alone',
        params: { search: '0800200777ext1' },
        opts: searchWorld,
      },
      {
        k: 55,
        slug: 'buyer-id-branch-alone',
        params: { search: 'buyer-only-nine' },
        opts: searchWorld,
      },
      {
        k: 56,
        slug: 'first-name-branch-alone',
        params: { search: 'firstonly' },
        opts: searchWorld,
      },
      {
        k: 57,
        slug: 'last-name-branch-alone',
        params: { search: 'lastonly' },
        opts: searchWorld,
      },
      {
        k: 58,
        slug: 'id-branch-alone',
        params: { search: hex(cashbackId(26)) },
        opts: searchWorld,
      },
      {
        k: 59,
        slug: 'id-branch-alone-in-capitals',
        params: { search: hex(cashbackId(26)).toUpperCase() },
        opts: searchWorld,
      },
      {
        k: 60,
        slug: 'publisher-branch-alone',
        params: { search: hex(publisherId(7)) },
        opts: searchWorld,
      },
      {
        k: 61,
        slug: 'unknown-id-below-the-stored-accounts-reads-nothing',
        params: { search: hex(cashbackId(0)) },
        opts: searchWorld,
      },
      {
        k: 62,
        slug: 'twelve-characters-are-text-not-an-id',
        params: { search: 'abcdefghijkl' },
        opts: searchWorld,
      },
      {
        k: 63,
        slug: 'twenty-four-characters-that-are-not-hex-are-text',
        params: { search: 'g'.repeat(24) },
        opts: searchWorld,
      },
      {
        k: 64,
        slug: 'dot-star-is-literal-text',
        params: { search: 'a.*' },
        opts: searchWorld,
      },
      {
        k: 65,
        slug: 'brackets-are-literal-text',
        params: { search: '([' },
        opts: searchWorld,
      },
      {
        k: 66,
        slug: '100-characters-find-the-name-and-not-its-twin',
        params: { search: LONG_NAME },
        opts: searchWorld,
      },
      {
        k: 67,
        slug: '100-characters-with-padding-are-trimmed',
        params: { search: `  ${LONG_NAME.slice(0, 98)}` },
        opts: searchWorld,
      },
      {
        k: 68,
        slug: '101-characters-are-refused',
        params: { search: 'y'.repeat(101) },
        opts: searchWorld,
      },
      {
        k: 69,
        slug: 'several-matches-read-newest-first',
        params: { search: 'sharedname' },
        opts: searchWorld,
      },
      {
        k: 70,
        slug: 'search-and-linked-compose',
        params: { search: 'sharedname', status: 'linked' },
        opts: searchWorld,
      },
      {
        k: 71,
        slug: 'search-with-an-at-sign-is-an-email-kind',
        params: { search: 'alpha-mail@example' },
        opts: searchWorld,
      },
      {
        k: 72,
        slug: 'number-search-is-refused',
        params: { search: 123 },
        sites: ['post'],
        opts: searchWorld,
      },
      {
        k: 73,
        slug: 'search-of-eight-digits-is-a-phone-kind',
        params: { search: '12345678' },
        sites: ['post'],
        opts: searchWorld,
      },
      {
        k: 74,
        slug: 'search-of-seven-digits-is-a-text-kind',
        params: { search: '1234567' },
        sites: ['post'],
        opts: searchWorld,
      },
      {
        k: 75,
        slug: 'search-matching-nothing-is-an-empty-page',
        params: { search: 'no-such-account-text' },
        opts: searchWorld,
      },
    ]);

    cases([
      {
        k: 76,
        slug: 'limit-100-with-101-accounts-reads-100',
        params: { limit: 100 },
        sites: LIST_ONLY,
        opts: world(HUNDRED_AND_ONE),
      },
      {
        k: 77,
        slug: 'page-2-of-101-accounts-reads-one',
        params: { limit: 100, page: 2 },
        sites: LIST_ONLY,
        opts: world(HUNDRED_AND_ONE),
      },
      {
        k: 78,
        slug: 'matched-ids-stop-at-100-newest-then-by-id',
        params: { search: 'capmatch' },
        sites: ['summary'],
        opts: world(CAP_TIES),
      },
      {
        k: 79,
        slug: 'matched-ids-in-two-instants-by-id-descending',
        params: { search: 'tiematch' },
        sites: ['summary'],
        opts: world(TIES),
      },
      { k: 99, slug: 'unknown-field-is-refused', params: { market: 'TH' } },
    ]);

    for (const [site, first] of [
      ['post', 700],
      ['get', 800],
    ] as const) {
      step(
        `${first}-${site}-balance-sort-with-status-linked`,
        requestAt(site, { sort: 'balance', status: 'linked', limit: 100 }),
      );
      step(
        `${first + 1}-${site}-balance-sort-with-unlinked-and-banned`,
        requestAt(site, {
          sort: 'balance',
          status: 'unlinked',
          banned: 'banned',
          limit: 100,
        }),
      );
      step(
        `${first + 2}-${site}-balance-sort-with-search-and-banned-active`,
        requestAt(site, {
          sort: 'balance',
          search: 'sharedname',
          banned: 'active',
        }),
        searchWorld,
      );
    }

    const failing = (...installs: Install[]): StepOptions => ({
      around: withInstalled(...installs),
    });
    const call = (as: Row): StepOptions => ({ as });

    // POST
    step('380-post-viewer-reads-the-list', listPost({}), call(VIEWER));
    step('381-post-support-reads-the-list', listPost({}), call(SUPPORT));
    step('382-post-approver-reads-the-list', listPost({}), call(APPROVER));
    step(
      '383-post-admin-with-no-role-reads-as-a-viewer',
      listPost({}),
      call(NO_ROLE),
    );
    step(
      '384-post-custom-role-is-refused-and-nothing-is-read',
      listPost({}),
      call(CUSTOM(['users:read'])),
    );
    step('385-post-unknown-role-is-refused', listPost({}), call(UNKNOWN_ROLE));
    step(
      '386-post-country-admin-gets-an-empty-page-and-no-read',
      listPost({}),
      call(THAILAND),
    );
    step(
      '387-post-region-admin-gets-an-empty-page-and-no-read',
      listPost({}),
      call(REGION),
    );
    step(
      '388-post-region-with-no-country-gets-an-empty-page',
      listPost({}),
      call(EMPTY_REGION),
    );
    step(
      '389-post-country-admin-with-no-country-gets-an-empty-page',
      listPost({}),
      call(NO_COUNTRIES),
    );
    step(
      '390-post-missing-subject-answers-401-after-the-reads',
      listPost({}),
      call(NO_SUBJECT),
    );
    step(
      '391-post-failed-account-read-answers-500',
      listPost({}),
      failing(
        failSql(
          (sql) =>
            /FROM[\s\S]*"user_mycashbacks"/i.test(sql) &&
            !/COUNT\(\*\)/i.test(sql),
        ),
      ),
    );
    step(
      '392-post-failed-count-answers-500',
      listPost({}),
      failing(
        failSql((sql) =>
          /COUNT\(\*\)[\s\S]*FROM[\s\S]*"user_mycashbacks"/i.test(sql),
        ),
      ),
    );
    step(
      '393-post-failed-balance-pipeline-answers-500',
      listPost({ sort: 'balance' }),
      {
        ...world(BALANCES),
        ...failing(
          failSql(
            (sql) =>
              /SUM\(/i.test(sql) && /FROM[\s\S]*"user_mycashbacks"/i.test(sql),
          ),
        ),
      },
    );
    step(
      '394-post-failed-balance-count-answers-500',
      listPost({ sort: 'balance' }),
      {
        ...world(BALANCES),
        ...failing(
          failSql((sql) =>
            /COUNT\(\*\)[\s\S]*FROM[\s\S]*"user_mycashbacks"/i.test(sql),
          ),
        ),
      },
    );
    step(
      '395-post-failed-link-read-answers-500',
      listPost({ status: 'linked' }),
      failing(
        failSql((sql) => /FROM[\s\S]*"user_mycashback_links"/i.test(sql)),
      ),
    );
    step(
      '396-post-failed-page-link-lookup-answers-500',
      listPost({}),
      failing(failSql((sql) => /FROM[\s\S]*"users"\s+u/i.test(sql))),
    );
    step(
      '397-post-failed-audit-write-answers-500-after-the-reads',
      listPost({}),
      failing(
        failSql((sql) =>
          /INSERT INTO[\s\S]*"admin_activity_events"/i.test(sql),
        ),
      ),
    );
    step(
      '398-post-country-admin-with-a-search-gets-an-empty-page',
      listPost({ search: 'alpha-mail' }),
      { ...searchWorld, ...call(THAILAND) },
    );

    // GET
    step('480-get-viewer-reads-the-list', listGet({}), call(VIEWER));
    step(
      '481-get-custom-role-is-refused-and-nothing-is-read',
      listGet({}),
      call(CUSTOM(['users:read'])),
    );
    step(
      '482-get-country-admin-gets-an-empty-page-and-no-read',
      listGet({}),
      call(THAILAND),
    );
    step(
      '483-get-region-admin-gets-an-empty-page-and-no-read',
      listGet({}),
      call(REGION),
    );
    step(
      '484-get-missing-subject-answers-401-after-the-reads',
      listGet({}),
      call(NO_SUBJECT),
    );
    step(
      '485-get-agent-header-marks-the-read-row',
      listGet({}, { [AGENT_HEADER]: 'webmcp' }),
    );
    step(
      '486-get-failed-account-read-answers-500',
      listGet({}),
      failing(
        failSql(
          (sql) =>
            /FROM[\s\S]*"user_mycashbacks"/i.test(sql) &&
            !/COUNT\(\*\)/i.test(sql),
        ),
      ),
    );
    step(
      '487-get-failed-count-answers-500',
      listGet({}),
      failing(
        failSql((sql) =>
          /COUNT\(\*\)[\s\S]*FROM[\s\S]*"user_mycashbacks"/i.test(sql),
        ),
      ),
    );
    step(
      '488-get-failed-audit-write-answers-500-after-the-reads',
      listGet({}),
      failing(
        failSql((sql) =>
          /INSERT INTO[\s\S]*"admin_activity_events"/i.test(sql),
        ),
      ),
    );
    step(
      '489-get-region-with-no-country-gets-an-empty-page',
      listGet({}),
      call(EMPTY_REGION),
    );

    // SUMMARY
    step('580-summary-viewer-reads-the-counts', summary({}), call(VIEWER));
    step(
      '581-summary-custom-role-is-refused-and-nothing-is-read',
      summary({}),
      call(CUSTOM(['users:read'])),
    );
    step(
      '582-summary-missing-subject-answers-401-and-reads-nothing',
      summary({}),
      call(NO_SUBJECT),
    );
    step(
      '583-summary-country-admin-gets-zero-counts-and-no-read',
      summary({ search: 'alpha-mail' }),
      { ...searchWorld, ...call(THAILAND) },
    );
    step(
      '584-summary-region-admin-gets-zero-counts-and-no-read',
      summary({}),
      call(REGION),
    );
    step(
      '585-summary-region-with-no-country-gets-zero-counts',
      summary({}),
      call(EMPTY_REGION),
    );
    step(
      '586-summary-country-admin-with-no-country-gets-zero-counts',
      summary({}),
      call(NO_COUNTRIES),
    );
    step(
      '587-summary-failed-link-read-answers-500-and-writes-no-row',
      summary({}),
      failing(
        failSql((sql) => /FROM[\s\S]*"user_mycashback_links"/i.test(sql)),
      ),
    );
    step(
      '588-summary-failed-linked-count-answers-500-and-writes-no-row',
      summary({}),
      failing(
        failSql(
          (sql) => /COUNT\(\*\)/i.test(sql) && sql.includes('m.id = ANY'),
        ),
      ),
    );
    step(
      '589-summary-failed-unlinked-count-answers-500-and-writes-no-row',
      summary({}),
      failing(
        failSql(
          (sql) => /COUNT\(\*\)/i.test(sql) && sql.includes('NOT (m.id = ANY'),
        ),
      ),
    );
    step(
      '590-summary-failed-banned-count-answers-500-and-writes-no-row',
      summary({}),
      failing(
        failSql(
          (sql) => /COUNT\(\*\)/i.test(sql) && sql.includes('m.banned = TRUE'),
        ),
      ),
    );
    step(
      '591-summary-failed-matched-ids-read-answers-500-and-writes-no-row',
      summary({ search: 'sharedname' }),
      {
        ...searchWorld,
        ...failing(
          failSql((sql) =>
            /SELECT m\.id[\s\S]*FROM[\s\S]*"user_mycashbacks"/i.test(sql),
          ),
        ),
      },
    );
    step(
      '592-summary-failed-audit-write-answers-500-after-the-reads',
      summary({}),
      failing(
        failSql((sql) =>
          /INSERT INTO[\s\S]*"admin_activity_events"/i.test(sql),
        ),
      ),
    );
    step(
      '593-summary-other-agent-header-value-is-ignored',
      summary({}, { [AGENT_HEADER]: 'other' }),
    );
    step(
      '594-summary-ignores-status-page-limit-and-sort',
      summary({ status: 'linked', page: 2, limit: 1, sort: 'name' }),
    );
    step(
      '595-summary-agent-header-marks-the-read-row',
      summary({}, { [AGENT_HEADER]: 'webmcp' }),
    );
  });
});
