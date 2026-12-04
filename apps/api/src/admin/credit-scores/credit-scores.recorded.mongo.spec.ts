import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import mongoose, { type Connection } from 'mongoose';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from 'src/admin/activity/admin-activity.mongo.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from 'src/admin/activity/schemas/admin-activity-event.schema';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminScopeModule } from 'src/admin/scope/admin-scope.module';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { FirebaseAuthGuard } from 'src/auth/firebase-auth.guard';
import { RevenueCatConfigurationModule } from 'src/customer-billing/revenuecat-configuration.module';
import { TermsAcceptanceGuard } from 'src/legal-documents/terms-acceptance.guard';
import { everyLogEffect } from 'src/offer/testing/every-log-effect';
import { useAdminSlice } from 'src/test-support/admin-slice';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import {
  RECORDING_ADMIN,
  RecordedAnswerInterceptor,
  asCaller,
  beforeRun,
  both,
  commandLog,
  failWhenRun,
  failing,
  fixedId,
  idAt,
  pinObjectIds,
  refusingWrites,
  replaceRows,
  rowChanges,
  setStepClock,
  type Around,
  type Row,
} from '../membership/testing/recording-kit';
import { CreditScoresController } from './credit-scores.controller';
import { CREDIT_SCORES_PORT_PROVIDER } from './credit-scores.mongo.adapter';
import { CreditScoresService } from './credit-scores.service';
import {
  CreditScoreAudit,
  CreditScoreAuditSchema,
} from './schemas/credit-score-audit.schema';
import {
  CreditScoreConfig,
  CreditScoreConfigSchema,
} from './schemas/credit-score-config.schema';
import { UserRatingController } from './user-rating.controller';

/**
 * #6402 Part 20: what the nine credit score routes answer, recorded on today's
 * code before any call moves behind the data-access layer: the eight
 * `admin/credit-scores` routes (`GET /`, `GET summary`, `GET config`, `PUT
 * config`, `GET :userId`, `GET :userId/audit`, `GET :userId/history`, `PUT
 * :userId/override`) and the member's own `GET /user/rating`, whose
 * controller lives in this folder and whose `getOrRefreshCustomerRating`
 * writes the score back. `CreditScoresController` is listed in `AdminModule`
 * and `UserRatingController` in `RatingModule`; neither has a module of its
 * own here, so a small module wires exactly the two controllers, the service,
 * the real `AdminScopeModule`, the real `RevenueCatConfigurationModule` (the
 * GoGoPass rating boost reads the RevenueCat tier and products from the
 * environment) and the User, CreditScoreConfig, CreditScoreAudit, Conversion,
 * Membership and `AdminActivityEvent` models.
 *
 * Only the guards are replaced (`AuthAdminGuard`, the rate limit, and the
 * customer's `FirebaseAuthGuard` and `TermsAcceptanceGuard`, which put
 * `req.user` on the request), so the real `RolesGuard` runs and the role gate
 * is recorded. The rate limit is a stand-in that lets every call in: no step
 * here can answer 429.
 *
 * KEPT, per step: the request; the status, headers and body (byte for byte);
 * the driver commands on the member, config, audit, conversion, membership and
 * access-log collections as the driver sent them, each with its transaction
 * (none of these routes opens one), its `maxTimeMS`; every row change in those
 * collections (read through a second connection that does not monitor
 * commands); the new rows in `admin_activity_events`; and every log line.
 *
 * Seeds: every collection a step may change is emptied and filled again before
 * the step; ids are fixed (`20...`); the clock is 12:00 on 15 Nov 2026 in
 * Bangkok plus the step's own number in minutes. Everything is synthetic.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

@Module({
  imports: [
    AdminScopeModule,
    RevenueCatConfigurationModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: CreditScoreConfig.name, schema: CreditScoreConfigSchema },
      { name: CreditScoreAudit.name, schema: CreditScoreAuditSchema },
      { name: Conversion.name, schema: ConversionSchema },
      { name: Membership.name, schema: MembershipSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
  ],
  controllers: [CreditScoresController, UserRatingController],
  providers: [
    CreditScoresService,
    CREDIT_SCORES_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    RolesGuard,
    { provide: APP_INTERCEPTOR, useClass: RecordedAnswerInterceptor },
  ],
})
class CreditScoresRecordedModule {}

const ROUTE = '/admin/credit-scores';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');
const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const at = (iso: string) => new Date(iso);

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const put = (path: string, body: unknown): RecordedRequest => ({
  method: 'PUT',
  path,
  body,
});

// ---------------------------------------------------------------------------
// The synthetic world
// ---------------------------------------------------------------------------

const memberId = (n: number) => fixedId(1, n);
const tierRowId = (n: number) => fixedId(2, n);
const membershipId = (n: number) => fixedId(3, n);
const configId = (n: number) => fixedId(7, n);
const auditId = (n: number) => fixedId(8, n);
const conversionId = (n: number) => fixedId(9, n);
const hex = (id: { toHexString(): string }) => id.toHexString();

/** The tier and products RevenueCat maps, for the GoGoPass rating boost. */
const GOGOPASS_TIER = tierRowId(3);
const RECORDED_ENV = {
  REVENUECAT_GOGOPASS_TIER_ID: hex(GOGOPASS_TIER),
  REVENUECAT_GOGOPASS_PRODUCT_IDS:
    'gogopass_annual_thb_v2,gogopass_monthly_thb_v2',
};

const WORDS = [
  '',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
];

/**
 * A member. `score` and `tier` undefined leave the key out; `market`
 * undefined leaves the market out (a member with no market).
 */
function member(
  n: number,
  market: string | undefined,
  score: number | undefined,
  tier: string | null | undefined,
  row: Row = {},
): Row {
  const out: Row = {
    _id: memberId(n),
    id_firebase: `synthetic-firebase-${n}`,
    email: `member.${n}@example.invalid`,
    username: `synthetic_${WORDS[n] ?? n}`,
    ...(market === undefined ? {} : { market }),
    ...(score === undefined ? {} : { credit_score: score }),
    ...(tier === undefined ? {} : { credit_tier: tier }),
    createdAt: at('2026-08-15T05:00:00.000Z'),
    updatedAt: SEEDED,
    ...row,
  };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

const TIERS = [
  ['Bronze', 0, 200, '#101010'],
  ['Silver', 201, 500, '#202020'],
  ['Gold', 501, 800, '#303030'],
  ['Platinum', 801, 1000, '#404040'],
] as const;

/** The stored singleton: bands as the app ships them, other weights. */
function storedConfig(row: Row = {}): Row {
  const out: Row = {
    _id: configId(1),
    tiers: TIERS.map(([name, min, max, color], i) => ({
      name,
      min_score: min,
      max_score: max,
      color,
      benefits: [`Synthetic benefit ${i}`],
      benefit_keys: [`synthetic_key_${i}`],
    })),
    weights: {
      conversion_count: 0.4,
      total_spend: 0.3,
      referral_count: 0.2,
      account_age_days: 0.1,
    },
    max_score: 1000,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...row,
  };
  // A key left out is not the key stored as null.
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) delete out[key];
  }
  return out;
}

function auditRow(
  n: number,
  user: number,
  from: [number, string],
  to: [number, string],
  when: string,
  row: Row = {},
): Row {
  return {
    _id: auditId(n),
    user_id: memberId(user),
    previous_score: from[0],
    previous_tier: from[1],
    new_score: to[0],
    new_tier: to[1],
    change_type: 'calculated',
    reason: 'auto_recompute_on_read',
    admin_id: null,
    admin_label: null,
    admin_role: null,
    score_breakdown: {},
    createdAt: at(when),
    updatedAt: at(when),
    ...row,
  };
}

function conversion(n: number, user: number, sale: number, when: string): Row {
  return {
    _id: conversionId(n),
    user_id: memberId(user),
    sale_amount: sale,
    createdAt: at(when),
    updatedAt: at(when),
  };
}

type World = {
  users: Row[];
  configs: Row[];
  audits: Row[];
  conversions: Row[];
  memberships: Row[];
};

/**
 * Member 1 is Thai with a Gold score, three conversions this and last month,
 * two members who joined through it and three audit rows; member 2 is Thai, Silver, with one
 * conversion, one member who joined through it and one audit row; 3 has no market; 4 is in
 * Singapore; 5 is in Vietnam with no score at all; 6 is Thai, `none`; 7 is
 * Thai with a null tier. No config is stored: the shipped bands and equal
 * weights answer.
 */
function baseWorld(): World {
  return {
    users: [
      member(1, 'TH', 650, 'Gold', {
        createdAt: at('2026-02-01T05:00:00.000Z'),
      }),
      member(2, 'TH', 420, 'Silver'),
      member(3, undefined, 120, 'Bronze', {
        createdAt: at('2026-10-01T05:00:00.000Z'),
      }),
      member(4, 'SG', 900, 'Platinum'),
      member(5, 'VN', undefined, undefined),
      member(6, 'TH', 0, 'none'),
      member(7, 'TH', 50, null),
      member(8, 'TH', 10, 'Bronze', { referred_by: hex(memberId(1)) }),
      member(9, 'TH', 11, 'Bronze', { referred_by: hex(memberId(1)) }),
      member(10, 'TH', 12, 'Bronze', { referred_by: hex(memberId(2)) }),
    ],
    configs: [],
    audits: [
      auditRow(1, 1, [0, 'none'], [300, 'Silver'], '2026-08-20T05:00:00.000Z'),
      auditRow(
        2,
        1,
        [300, 'Silver'],
        [550, 'Gold'],
        '2026-09-10T05:00:00.000Z',
      ),
      auditRow(3, 1, [550, 'Gold'], [650, 'Gold'], '2026-10-05T05:00:00.000Z', {
        change_type: 'manual_override',
        reason: 'Synthetic reason',
        admin_id: 'synthetic-admin',
        admin_label: 'synthetic@example.invalid',
        admin_role: 'superadmin',
      }),
      auditRow(
        4,
        2,
        [100, 'Bronze'],
        [420, 'Silver'],
        '2026-10-10T05:00:00.000Z',
      ),
    ],
    conversions: [
      conversion(1, 1, 1000, '2026-11-05T05:00:00.000Z'),
      conversion(2, 1, 2500, '2026-10-20T05:00:00.000Z'),
      conversion(3, 1, 500, '2026-11-10T05:00:00.000Z'),
      conversion(4, 2, 700, '2026-11-03T05:00:00.000Z'),
    ],
    memberships: [],
  };
}

const caller: Row = structuredClone(RECORDING_ADMIN);
const THAILAND = { scope: { kind: 'country', countryCodes: ['TH'] } };
const SINGAPORE = { scope: { kind: 'country', countryCodes: ['SG'] } };
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const NO_COUNTRY = { scope: { kind: 'country', countryCodes: [] } };

describeLocalMongo(
  'admin credit scores, recorded responses (#6402 Part 20)',
  () => {
    jest.setTimeout(240_000);
    let side: Connection;
    const sideConnection = (): Connection => side;
    const collectionOf = (model: string) =>
      connection().model(model).collection.collectionName;
    const collections = () => [
      collectionOf(User.name),
      collectionOf(CreditScoreConfig.name),
      collectionOf(CreditScoreAudit.name),
      collectionOf(Conversion.name),
      collectionOf(Membership.name),
      collectionOf(AdminActivityEvent.name),
    ];
    const recordedCollections = () =>
      collections().filter((name) => name !== 'admin_activity_events');

    const { replay, connection } = useAdminSlice(
      'admin-credit-scores',
      baseMongoUri!,
      {
        module: CreditScoresRecordedModule,
        guards: [
          AuthAdminGuard,
          RateLimitGuard,
          FirebaseAuthGuard,
          TermsAcceptanceGuard,
        ],
        user: caller,
        env: RECORDED_ENV,
        mongo: { monitorCommands: true },
        effects: {
          commands: commandLog(() => connection(), collections, {
            // The harness reads the whole audit collection to know the rows a
            // step added. These routes only ever insert there.
            skip: (row) =>
              row.collection === 'admin_activity_events' &&
              (row.op === 'getMore' ||
                (row.op === 'find' &&
                  JSON.stringify(row.filter) === '{}' &&
                  JSON.stringify(row.sort) === '[["$natural",1]]')),
          }),
          rows: rowChanges(sideConnection, recordedCollections, {
            // The first config save upserts: the server mints that row's id.
            omitInsertedId: () => [collectionOf(CreditScoreConfig.name)],
          }),
          logs: everyLogEffect(),
        },
      },
    );

    const userModel = () => connection().model(User.name);
    const configModel = () => connection().model(CreditScoreConfig.name);
    const auditModel = () => connection().model(CreditScoreAudit.name);
    const conversionModel = () => connection().model(Conversion.name);
    const membershipModel = () => connection().model(Membership.name);

    async function world(
      edit: ((w: World) => World) | undefined,
      name: string,
    ): Promise<void> {
      const w = edit ? edit(baseWorld()) : baseWorld();
      await replaceRows(side, collectionOf(User.name), w.users);
      await replaceRows(side, collectionOf(CreditScoreConfig.name), w.configs);
      await replaceRows(side, collectionOf(CreditScoreAudit.name), w.audits);
      await replaceRows(side, collectionOf(Conversion.name), w.conversions);
      await replaceRows(side, collectionOf(Membership.name), w.memberships);
      await replaceRows(side, collectionOf(AdminActivityEvent.name), []);
      pinObjectIds();
      setStepClock(name, STEP_BASE);
    }

    beforeAll(async () => {
      side = await mongoose
        .createConnection(
          localMongoDatabaseUri(baseMongoUri!, connection().db.databaseName),
          {
            autoIndex: false,
            autoCreate: false,
            serverSelectionTimeoutMS: 10_000,
          },
        )
        .asPromise();
      await Promise.all(
        Object.values(connection().models).map((model) =>
          model.createIndexes(),
        ),
      );
      pinObjectIds();
    });

    afterAll(async () => {
      await side?.close();
    });

    type StepOptions = {
      edit?: (w: World) => World;
      as?: Row;
      around?: Around;
    };

    async function runStep(
      name: string,
      req: RecordedRequest,
      opts: StepOptions = {},
    ): Promise<void> {
      await world(opts.edit, name);
      await asCaller(caller, opts.as ?? {}, async () => {
        const go = () => replay(name, req);
        await (opts.around ? opts.around(go) : go());
      });
    }

    const step = (name: string, req: RecordedRequest, opts: StepOptions = {}) =>
      it(name, () => runStep(name, req, opts));

    const only = (rows: Partial<World>) => (w: World) => ({ ...w, ...rows });
    const addRows = (rows: Partial<World>) => (w: World) => ({
      users: [...w.users, ...(rows.users ?? [])],
      configs: [...w.configs, ...(rows.configs ?? [])],
      audits: [...w.audits, ...(rows.audits ?? [])],
      conversions: [...w.conversions, ...(rows.conversions ?? [])],
      memberships: [...w.memberships, ...(rows.memberships ?? [])],
    });
    const stored = (row: Row = {}) => only({ configs: [storedConfig(row)] });
    /** The member with the new row put in place of the seeded one. */
    const withMember = (row: Row) => (w: World) => ({
      ...w,
      users: w.users.map((u) =>
        hex(u._id as ReturnType<typeof memberId>) ===
        hex(row._id as ReturnType<typeof memberId>)
          ? row
          : u,
      ),
    });
    const uid = (n: number) => hex(memberId(n));

    // -----------------------------------------------------------------------
    // Gates
    // -----------------------------------------------------------------------

    describe('gates', () => {
      step('001-viewer-reads-the-list', get(ROUTE), { as: { role: 'viewer' } });
      step('011-a-custom-role-id-is-refused-the-list', get(ROUTE), {
        as: { role: 'synthetic_custom_role' },
      });
      step('002-viewer-reads-the-counts', get(`${ROUTE}/summary`), {
        as: { role: 'viewer' },
      });
      step('003-viewer-reads-the-config', get(`${ROUTE}/config`), {
        as: { role: 'viewer' },
      });
      step('004-viewer-reads-one-members-score', get(`${ROUTE}/${uid(1)}`), {
        as: { role: 'viewer' },
      });
      step(
        '005-support-saving-the-config-is-refused-before-its-body-is-read',
        put(`${ROUTE}/config`, { max_score: 'x' }),
        { as: { role: 'support' } },
      );
      step(
        '006-approver-saving-the-config-is-refused-before-its-body-is-read',
        put(`${ROUTE}/config`, { max_score: 'x' }),
        { as: { role: 'approver' } },
      );
      step(
        '007-support-overriding-a-score-is-refused-before-its-body-is-read',
        put(`${ROUTE}/${uid(1)}/override`, { newScore: 'x' }),
        { as: { role: 'support' } },
      );
      step(
        '008-viewer-overriding-a-score-is-refused-before-its-body-is-read',
        put(`${ROUTE}/${uid(1)}/override`, { newScore: 'x' }),
        { as: { role: 'viewer' } },
      );
      step(
        '009-saving-the-config-with-no-admin-identity-is-refused-before-any-read',
        put(`${ROUTE}/config`, { max_score: 1000 }),
        { as: { sub: undefined } },
      );
      step(
        '010-overriding-a-score-with-no-admin-identity-is-refused-before-any-write',
        put(`${ROUTE}/${uid(1)}/override`, { newScore: 100, reason: 'Test' }),
        { as: { sub: undefined } },
      );
    });

    // -----------------------------------------------------------------------
    // GET / (the list)
    // -----------------------------------------------------------------------

    describe('list', () => {
      const list = (query = '') => get(`${ROUTE}${query}`);
      step('101-list-every-member-highest-score-first', list());
      step('102-list-with-no-member-answers-an-empty-page', list(), {
        edit: only({ users: [] }),
      });
      step('103-list-page-2-of-limit-3', list('?page=2&limit=3'));
      step(
        '104-list-limit-1-keeps-one-row-and-counts-them-all',
        list('?limit=1'),
      );
      step('105-list-limit-over-100-reads-as-100', list('?limit=500'));
      step('106-list-limit-0-reads-as-the-default-20', list('?limit=0'));
      step('107-list-page-0-reads-as-page-1', list('?page=0'));
      step('108-list-a-negative-limit-reads-as-1', list('?limit=-5'));
      step(
        '109-list-a-limit-that-is-not-a-number-is-refused',
        list('?limit=abc'),
      );
      step(
        '110-list-a-page-that-is-not-a-number-is-refused',
        list('?page=abc'),
      );
      step('111-list-search-matches-an-email-only', list('?search=member.1'));
      step(
        '112-list-search-matches-a-username-only',
        list('?search=synthetic_two'),
      );
      step('113-list-search-ignores-case', list('?search=SYNTHETIC_TWO'));
      step(
        '114-list-search-trims-the-text',
        list('?search=%20%20member.3%20%20'),
      );
      step(
        '115-list-search-with-no-match-is-empty',
        list('?search=nothing-matches'),
      );
      step('116-list-one-tier', list('?tier=Gold'));
      step(
        '117-list-a-tier-name-is-matched-exactly-case-and-all',
        list('?tier=gold'),
      );
      step('118-list-a-tier-name-is-trimmed', list('?tier=%20Silver%20'));
      step(
        '119-list-tier-none-finds-a-stored-none-a-null-and-a-missing-tier',
        list('?tier=none'),
      );
      step(
        '120-list-a-min-score-includes-the-score-itself',
        list('?minScore=420'),
      );
      step(
        '121-list-a-max-score-includes-the-score-itself',
        list('?maxScore=120'),
      );
      step(
        '122-list-a-min-and-a-max-score-bound-both-ends',
        list('?minScore=120&maxScore=650'),
      );
      step(
        '123-list-a-min-score-skips-the-score-just-below',
        list('?minScore=421'),
      );
      step(
        '124-list-a-max-score-skips-the-score-just-above',
        list('?maxScore=649'),
      );
      step(
        '125-list-a-min-score-that-is-no-number-is-refused',
        list('?minScore=abc'),
      );
      step(
        '126-list-a-max-score-with-a-fraction-reads-as-a-number',
        list('?maxScore=119.5'),
      );
      step(
        '127-list-search-tier-and-scores-together',
        list('?search=member&tier=Gold&minScore=100&maxScore=700'),
      );
      step(
        '128-list-thailand-team-sees-its-members-and-those-with-no-market',
        list(),
        {
          as: THAILAND,
        },
      );
      step('129-list-singapore-team-sees-only-its-member', list(), {
        as: SINGAPORE,
      });
      step('130-list-region-sees-the-members-of-its-countries', list(), {
        as: REGION,
      });
      step(
        '131-list-region-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        {
          as: NO_REGION,
        },
      );
      step(
        '132-list-country-team-with-no-country-lists-nothing-and-reads-nothing',
        list(),
        {
          as: NO_COUNTRY,
        },
      );
      step(
        '133-list-thailand-team-search-keeps-the-market-and-the-text',
        list('?search=synthetic_'),
        { as: THAILAND },
      );
      step('134-list-thailand-team-with-a-tier', list('?tier=none'), {
        as: THAILAND,
      });
      step(
        '135-list-singapore-team-search-for-a-member-with-no-market-is-empty',
        list('?search=synthetic_three'),
        { as: SINGAPORE },
      );
      step(
        '136-list-with-no-admin-identity-reads-and-then-fails-to-write-the-access-log',
        list(),
        {
          as: { sub: undefined },
        },
      );
      step('137-list-the-member-read-fails-answers-500', list(), {
        around: failing(() => failWhenRun(userModel(), 'find', [1])),
      });
      step('138-list-the-count-fails-answers-500', list(), {
        around: failing(() => failWhenRun(userModel(), 'countDocuments', [1])),
      });
      step(
        '139-list-the-store-refuses-the-access-log-row-and-the-read-fails',
        list(),
        {
          around: refusingWrites(
            sideConnection,
            () => collectionOf(AdminActivityEvent.name),
            { action: { $ne: 'credit_score.list_viewed' } },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET summary
    // -----------------------------------------------------------------------

    describe('summary', () => {
      const summary = (query = '') => get(`${ROUTE}/summary${query}`);
      const hundredOne = (w: World): World => ({
        ...w,
        users: [
          ...w.users,
          ...Array.from({ length: 100 }, (_, i) =>
            member(100 + i, 'TH', 10, 'Bronze'),
          ),
        ],
      });
      step('201-summary-counts-the-members-per-stored-tier', summary());
      step('202-summary-with-no-member-answers-no-counts', summary(), {
        edit: only({ users: [] }),
      });
      step(
        '203-summary-leaves-the-tier-filter-to-the-frames',
        summary('?tier=Gold'),
      );
      step(
        '204-summary-search-narrows-the-counts',
        summary('?search=synthetic_t'),
      );
      step(
        '205-summary-min-score-narrows-the-counts',
        summary('?minScore=420'),
      );
      step(
        '206-summary-max-score-narrows-the-counts',
        summary('?maxScore=120'),
      );
      step(
        '207-summary-min-and-max-score-narrow-the-counts',
        summary('?minScore=120&maxScore=650'),
      );
      step(
        '208-summary-a-max-score-that-is-no-number-is-refused',
        summary('?maxScore=abc'),
      );
      step('209-summary-thailand-team-counts-its-members-only', summary(), {
        as: THAILAND,
      });
      step('210-summary-singapore-team-counts-only-its-member', summary(), {
        as: SINGAPORE,
      });
      step(
        '211-summary-region-with-no-country-counts-nothing-and-reads-nothing',
        summary(),
        {
          as: NO_REGION,
        },
      );
      step(
        '212-summary-country-team-with-no-country-counts-nothing-and-reads-nothing',
        summary(),
        {
          as: NO_COUNTRY,
        },
      );
      step(
        '213-summary-a-tier-name-that-is-a-prototype-key-counts-as-a-key',
        summary(),
        {
          edit: addRows({ users: [member(11, 'TH', 10, 'constructor')] }),
        },
      );
      step(
        '214-summary-search-reads-the-matched-members-newest-first',
        summary('?search=member'),
      );
      step(
        '215-summary-search-reads-at-most-100-matched-members-and-leaves-out-the-oldest',
        summary('?search=member'),
        {
          edit: hundredOne,
        },
      );
      step(
        '216-summary-a-search-of-spaces-reads-no-matched-member',
        summary('?search=%20%20'),
      );
      step(
        '217-summary-search-with-the-market-keeps-both',
        summary('?search=synthetic_'),
        {
          as: THAILAND,
        },
      );
      step('218-summary-the-count-read-fails-answers-500', summary(), {
        around: failing(() => failWhenRun(userModel(), 'aggregate', [1])),
      });
      step(
        '219-summary-the-matched-member-read-fails-answers-500',
        summary('?search=member'),
        {
          around: failing(() => failWhenRun(userModel(), 'find', [1])),
        },
      );
      step(
        '220-summary-the-store-refuses-the-access-log-row-and-the-read-fails',
        summary(),
        {
          around: refusingWrites(
            sideConnection,
            () => collectionOf(AdminActivityEvent.name),
            { action: { $ne: 'credit_score.summary_viewed' } },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET config
    // -----------------------------------------------------------------------

    describe('config read', () => {
      const config = get(`${ROUTE}/config`);
      step(
        '301-config-with-none-stored-answers-the-shipped-default-and-writes-nothing',
        config,
      );
      step('302-config-answers-the-stored-bands-weights-and-ceiling', config, {
        edit: stored(),
      });
      step(
        '303-config-backfills-benefits-keys-and-ceiling-a-stored-row-lacks',
        config,
        {
          edit: only({
            configs: [
              storedConfig({
                max_score: undefined,
                tiers: [
                  {
                    name: 'Only',
                    min_score: 0,
                    max_score: 1000,
                    color: '#505050',
                  },
                ],
              }),
            ],
          }),
        },
      );
      step('304-config-read-fails-answers-500', config, {
        around: failing(() => failWhenRun(configModel(), 'findOne', [1])),
      });
    });

    // -----------------------------------------------------------------------
    // PUT config
    // -----------------------------------------------------------------------

    describe('config save', () => {
      const save = (body: Row) => put(`${ROUTE}/config`, body);
      const band = (name: string, min: number, max: number, row: Row = {}) => ({
        name,
        min_score: min,
        max_score: max,
        color: '#606060',
        ...row,
      });
      const bands = [
        band('Low', 0, 300),
        band('Mid', 301, 700),
        band('High', 701, 1000),
      ];
      const weights = {
        conversion_count: 0.4,
        total_spend: 0.3,
        referral_count: 0.2,
        account_age_days: 0.1,
      };
      const configs = () => collectionOf(CreditScoreConfig.name);
      const audit = () => collectionOf(AdminActivityEvent.name);

      step(
        '401-save-with-none-stored-creates-the-config-row',
        save({ tiers: bands, weights, max_score: 1000 }),
      );
      step(
        '402-save-over-a-stored-config-updates-it',
        save({ tiers: bands, weights, max_score: 1000 }),
        { edit: stored() },
      );
      step(
        '403-save-weights-only-merges-with-the-stored-weights',
        save({ weights: { conversion_count: 0.5, total_spend: 0.2 } }),
        { edit: stored() },
      );
      step(
        '404-save-weights-only-with-none-stored-merges-with-the-shipped-weights-and-is-refused',
        save({ weights: { conversion_count: 0.4, total_spend: 0.2 } }),
      );
      step(
        '405-save-weights-only-with-none-stored-creates-a-row-with-the-merged-weights-and-no-tiers',
        save({ weights: { conversion_count: 0.25 } }),
      );
      step(
        '406-save-only-a-ceiling-below-the-stored-top-band-is-refused',
        save({ max_score: 900 }),
        { edit: stored() },
      );
      step(
        '407-save-only-a-ceiling-equal-to-the-stored-top-band-is-saved',
        save({ max_score: 1000 }),
        { edit: stored() },
      );
      step(
        '408-save-only-a-ceiling-with-none-stored-checks-the-shipped-bands-and-creates-a-row-with-no-tiers',
        save({ max_score: 1000 }),
      );
      step(
        '409-save-tiers-and-a-new-ceiling-together',
        save({
          tiers: [band('Low', 0, 300), band('High', 301, 500)],
          max_score: 500,
        }),
        { edit: stored() },
      );
      step(
        '410-save-tiers-without-benefits-keeps-the-stored-benefits-and-keys-of-the-same-name',
        save({
          tiers: TIERS.map(([name, min, max]) => band(name, min, max)),
        }),
        { edit: stored() },
      );
      step(
        '411-save-a-tier-with-a-new-name-gets-empty-benefits-and-keys',
        save({ tiers: [band('Fresh', 0, 500), band('Gold', 501, 1000)] }),
        { edit: stored() },
      );
      step(
        '412-save-tiers-sent-out-of-order-are-stored-in-the-order-sent',
        save({ tiers: [bands[2], bands[0], bands[1]] }),
        { edit: stored() },
      );
      step(
        '413-save-tiers-with-their-own-benefits-and-keys',
        save({
          tiers: [
            band('Low', 0, 300, {
              benefits: ['Synthetic new'],
              benefit_keys: ['synthetic_new'],
            }),
            band('Mid', 301, 700, { benefits: [], benefit_keys: [] }),
            band('High', 701, 1000),
          ],
        }),
        { edit: stored() },
      );
      step('414-save-an-empty-tier-list-is-refused', save({ tiers: [] }), {
        edit: stored(),
      });
      step(
        '415-save-a-tier-with-a-blank-name-is-refused',
        save({ tiers: [band(' ', 0, 300), band('High', 301, 1000)] }),
        { edit: stored() },
      );
      step(
        '416-save-two-tiers-with-one-name-is-refused',
        save({ tiers: [band('Same', 0, 300), band('Same', 301, 1000)] }),
        { edit: stored() },
      );
      step(
        '417-save-a-tier-with-a-negative-minimum-is-refused',
        save({ tiers: [band('Low', -1, 300), band('High', 301, 1000)] }),
        { edit: stored() },
      );
      step(
        '418-save-a-tier-whose-maximum-is-below-its-minimum-is-refused',
        save({
          tiers: [
            band('Low', 0, 300),
            band('Odd', 500, 400),
            band('High', 301, 1000),
          ],
        }),
        { edit: stored() },
      );
      step(
        '419-save-bands-that-do-not-start-at-zero-are-refused',
        save({ tiers: [band('Low', 1, 300), band('High', 301, 1000)] }),
        { edit: stored() },
      );
      step(
        '420-save-bands-that-do-not-end-at-the-ceiling-are-refused',
        save({ tiers: [band('Low', 0, 300), band('High', 301, 999)] }),
        { edit: stored() },
      );
      step(
        '421-save-overlapping-bands-is-refused',
        save({ tiers: [band('Low', 0, 300), band('High', 300, 1000)] }),
        { edit: stored() },
      );
      step(
        '422-save-bands-with-a-gap-between-them-is-refused',
        save({ tiers: [band('Low', 0, 300), band('High', 302, 1000)] }),
        { edit: stored() },
      );
      step(
        '423-save-weights-written-as-percentages-are-refused',
        save({
          weights: {
            conversion_count: 40,
            total_spend: 30,
            referral_count: 20,
            account_age_days: 10,
          },
        }),
        { edit: stored() },
      );
      step(
        '424-save-a-negative-weight-is-refused',
        save({
          weights: {
            conversion_count: -0.1,
            total_spend: 0.4,
            referral_count: 0.4,
            account_age_days: 0.3,
          },
        }),
        { edit: stored() },
      );
      step(
        '425-save-a-null-weight-is-refused',
        save({ weights: { conversion_count: null } }),
        { edit: stored() },
      );
      step(
        '426-save-weights-that-do-not-sum-to-one-are-refused',
        save({
          weights: {
            conversion_count: 0.4,
            total_spend: 0.3,
            referral_count: 0.2,
            account_age_days: 0.2,
          },
        }),
        { edit: stored() },
      );
      step(
        '427-save-weights-that-sum-to-within-the-tolerance-are-saved',
        save({
          weights: {
            conversion_count: 0.25,
            total_spend: 0.25,
            referral_count: 0.25,
            account_age_days: 0.2495,
          },
        }),
        { edit: stored() },
      );
      step(
        '428-save-weights-just-outside-the-tolerance-are-refused',
        save({
          weights: {
            conversion_count: 0.25,
            total_spend: 0.25,
            referral_count: 0.25,
            account_age_days: 0.248,
          },
        }),
        { edit: stored() },
      );
      step(
        '429-save-a-tier-with-no-colour-is-refused',
        save({ tiers: [{ name: 'Low', min_score: 0, max_score: 1000 }] }),
        { edit: stored() },
      );
      step('430-save-a-ceiling-of-zero-is-refused', save({ max_score: 0 }), {
        edit: stored(),
      });
      step('431-save-an-unknown-field-is-refused', save({ colour: 'red' }), {
        edit: stored(),
      });
      step(
        '432-save-an-unknown-weight-is-refused',
        save({ weights: { luck: 0.1 } }),
        { edit: stored() },
      );
      step(
        '433-save-tiers-that-are-not-a-list-are-refused',
        save({ tiers: 'Gold' }),
        {
          edit: stored(),
        },
      );
      step(
        '434-save-a-country-team-is-refused-with-its-code',
        save({ max_score: 1000 }),
        { as: THAILAND, edit: stored() },
      );
      step(
        '435-save-a-region-lead-is-refused-with-its-code',
        save({ max_score: 1000 }),
        { as: REGION, edit: stored() },
      );
      step(
        '436-save-the-read-of-the-stored-config-fails-and-nothing-is-written',
        save({ max_score: 1000 }),
        {
          edit: stored(),
          around: failing(() => failWhenRun(configModel(), 'findOne', [1])),
        },
      );
      step(
        '437-save-the-store-refuses-the-write-answers-500',
        save({ max_score: 1000 }),
        {
          edit: stored(),
          around: refusingWrites(sideConnection, configs, {
            max_score: { $ne: 1000 },
          }),
        },
      );
      step(
        '438-save-the-store-refuses-the-audit-row-and-the-saved-config-stays-saved',
        save({ weights: { conversion_count: 0.5, total_spend: 0.2 } }),
        {
          edit: stored(),
          around: refusingWrites(sideConnection, audit, {
            action: { $ne: 'credit_score.config_updated' },
          }),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET :userId
    // -----------------------------------------------------------------------

    describe('one member', () => {
      const detail = (n: number | string) =>
        get(`${ROUTE}/${typeof n === 'number' ? uid(n) : n}`);
      const manyConversions = Array.from({ length: 101 }, (_, i) =>
        conversion(100 + i, 6, 10, '2026-11-02T05:00:00.000Z'),
      );
      const manyReferred = Array.from({ length: 51 }, (_, i) =>
        member(100 + i, 'TH', 1, 'Bronze', { referred_by: uid(6) }),
      );

      step(
        '501-detail-scores-conversions-spend-joined-members-and-age-of-one-member',
        detail(1),
      );
      step('502-detail-uses-the-stored-weights', detail(1), { edit: stored() });
      step('503-detail-a-member-with-nothing-scores-zero', detail(6));
      step(
        '504-detail-a-stored-weight-that-is-missing-falls-back-to-a-quarter',
        detail(1),
        { edit: stored({ weights: { conversion_count: 0.7 } }) },
      );
      step('505-detail-uses-the-stored-ceiling', detail(1), {
        edit: stored({ max_score: 500 }),
      });
      step('506-detail-a-conversion-count-over-100-scores-as-100', detail(6), {
        edit: addRows({ conversions: manyConversions }),
      });
      step('507-detail-spend-over-100000-scores-as-100000', detail(6), {
        edit: addRows({
          conversions: [conversion(100, 6, 150000, '2026-11-02T05:00:00.000Z')],
        }),
      });
      step(
        '508-detail-a-count-of-joined-members-over-50-scores-as-50',
        detail(6),
        {
          edit: addRows({ users: manyReferred }),
        },
      );
      step(
        '509-detail-an-account-older-than-365-days-scores-as-365',
        detail(6),
        {
          edit: withMember(
            member(6, 'TH', 0, 'none', {
              createdAt: at('2024-01-01T05:00:00.000Z'),
            }),
          ),
        },
      );
      step(
        '510-detail-an-account-with-no-created-at-scores-an-age-of-zero',
        detail(6),
        {
          edit: withMember(
            member(6, 'TH', 0, 'none', { createdAt: undefined }),
          ),
        },
      );
      step(
        '511-detail-a-member-with-no-stored-score-or-tier-shows-0-and-none',
        detail(5),
      );
      step('512-detail-an-unknown-member-answers-404', detail(uid(60)));
      step(
        '513-detail-with-a-bad-id-is-refused-before-any-read',
        detail('not-an-id'),
      );
      step('514-detail-thailand-team-reads-a-thai-member', detail(1), {
        as: THAILAND,
      });
      step(
        '515-detail-thailand-team-is-refused-a-member-with-no-market',
        detail(3),
        {
          as: THAILAND,
        },
      );
      step(
        '516-detail-thailand-team-is-refused-a-singapore-member',
        detail(4),
        {
          as: THAILAND,
        },
      );
      step('517-detail-singapore-team-reads-its-member', detail(4), {
        as: SINGAPORE,
      });
      step('518-detail-region-reads-a-member-of-its-countries', detail(5), {
        as: REGION,
      });
      step('519-detail-region-with-no-country-is-refused', detail(1), {
        as: NO_REGION,
      });
      step('520-detail-country-team-with-no-country-is-refused', detail(1), {
        as: NO_COUNTRY,
      });
      step(
        '521-detail-with-no-admin-identity-reads-and-then-fails-to-write-the-access-log',
        detail(1),
        { as: { sub: undefined } },
      );
      step('522-detail-the-member-read-fails-answers-500', detail(1), {
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      });
      step('523-detail-the-config-read-fails-answers-500', detail(1), {
        around: failing(() => failWhenRun(configModel(), 'findOne', [1])),
      });
      step('524-detail-the-conversion-count-fails-answers-500', detail(1), {
        around: failing(() =>
          failWhenRun(conversionModel(), 'countDocuments', [1]),
        ),
      });
      step('525-detail-the-spend-read-fails-answers-500', detail(1), {
        around: failing(() => failWhenRun(conversionModel(), 'aggregate', [1])),
      });
      step(
        '526-detail-the-count-of-joined-members-fails-answers-500',
        detail(1),
        {
          around: failing(() =>
            failWhenRun(userModel(), 'countDocuments', [1]),
          ),
        },
      );
      step(
        '527-detail-the-member-read-of-the-score-fails-answers-500',
        detail(1),
        {
          around: failing(() => failWhenRun(userModel(), 'findById', [2])),
        },
      );
      step(
        '528-detail-the-store-refuses-the-access-log-row-and-the-read-fails',
        detail(1),
        {
          around: refusingWrites(
            sideConnection,
            () => collectionOf(AdminActivityEvent.name),
            {
              action: { $ne: 'credit_score.detail_viewed' },
            },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET :userId/audit
    // -----------------------------------------------------------------------

    describe('one member audit', () => {
      const audit = (n: number | string) =>
        get(`${ROUTE}/${typeof n === 'number' ? uid(n) : n}/audit`);
      step('601-audit-lists-one-members-changes-newest-first', audit(1));
      step('602-audit-of-a-member-with-no-change-is-an-empty-list', audit(6));
      step('603-audit-an-unknown-member-answers-404', audit(uid(60)));
      step(
        '604-audit-with-a-bad-id-is-refused-before-any-read',
        audit('not-an-id'),
      );
      step('605-audit-thailand-team-reads-a-thai-member', audit(2), {
        as: THAILAND,
      });
      step(
        '606-audit-thailand-team-is-refused-a-member-with-no-market',
        audit(3),
        {
          as: THAILAND,
        },
      );
      step('607-audit-thailand-team-is-refused-a-singapore-member', audit(4), {
        as: THAILAND,
      });
      step('608-audit-region-with-no-country-is-refused', audit(1), {
        as: NO_REGION,
      });
      step('609-audit-the-member-read-fails-answers-500', audit(1), {
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      });
      step('610-audit-the-audit-read-fails-answers-500', audit(1), {
        around: failing(() => failWhenRun(auditModel(), 'find', [1])),
      });
      step(
        '611-audit-the-store-refuses-the-access-log-row-and-the-read-fails',
        audit(1),
        {
          around: refusingWrites(
            sideConnection,
            () => collectionOf(AdminActivityEvent.name),
            {
              action: { $ne: 'credit_score.audit_viewed' },
            },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET :userId/history
    // -----------------------------------------------------------------------

    describe('one member history', () => {
      const history = (n: number | string, query = '') =>
        get(`${ROUTE}/${typeof n === 'number' ? uid(n) : n}/history${query}`);
      // Member 11 has one audit row exactly at the start of September in
      // Bangkok, member 12 one row 1 ms before it.
      const BKK_SEPTEMBER = '2026-08-31T17:00:00.000Z';
      const onTheLine = addRows({
        users: [
          member(11, 'TH', 111, 'Silver', {
            createdAt: at('2026-08-01T05:00:00.000Z'),
          }),
        ],
        audits: [
          auditRow(20, 11, [10, 'Bronze'], [777, 'Gold'], BKK_SEPTEMBER),
        ],
      });
      const justBefore = addRows({
        users: [
          member(12, 'TH', 112, 'Silver', {
            createdAt: at('2026-08-01T05:00:00.000Z'),
          }),
        ],
        audits: [
          auditRow(
            21,
            12,
            [10, 'Bronze'],
            [666, 'Gold'],
            '2026-08-31T16:59:59.999Z',
          ),
        ],
      });
      // Two rows of one instant, the higher id written first.
      const sameInstant = addRows({
        users: [
          member(13, 'TH', 113, 'Silver', {
            createdAt: at('2026-08-01T05:00:00.000Z'),
          }),
        ],
        audits: [
          auditRow(
            32,
            13,
            [10, 'Bronze'],
            [100, 'Bronze'],
            '2026-09-10T05:00:00.000Z',
          ),
          auditRow(
            31,
            13,
            [10, 'Bronze'],
            [200, 'Silver'],
            '2026-09-10T05:00:00.000Z',
          ),
        ],
      });
      const sameInstantBefore = addRows({
        users: [
          member(13, 'TH', 113, 'Silver', {
            createdAt: at('2026-08-01T05:00:00.000Z'),
          }),
        ],
        audits: [
          auditRow(
            31,
            13,
            [10, 'Bronze'],
            [200, 'Silver'],
            '2026-08-20T05:00:00.000Z',
          ),
          auditRow(
            32,
            13,
            [10, 'Bronze'],
            [100, 'Bronze'],
            '2026-08-20T05:00:00.000Z',
          ),
        ],
      });
      const lateId = idAt(at('2026-07-10T05:00:00.000Z'), 14);
      const noCreatedAt = addRows({
        users: [
          {
            ...member(14, 'TH', 114, 'Silver', { createdAt: undefined }),
            _id: lateId,
          },
        ],
      });

      step(
        '701-history-default-range-runs-from-the-opening-month-to-this-one',
        history(1),
      );
      step(
        '702-history-from-and-to-start-the-range-from-the-row-before-it',
        history(1, '?from=2026-09&to=2026-10'),
      );
      step(
        '703-history-from-only-runs-to-this-month',
        history(1, '?from=2026-09'),
      );
      step(
        '704-history-to-only-starts-at-the-opening-month',
        history(1, '?to=2026-09'),
      );
      step(
        '705-history-a-from-before-the-account-opened-is-moved-up',
        history(1, '?from=2020-01'),
      );
      step(
        '706-history-a-to-after-this-month-is-moved-back',
        history(1, '?to=2030-01'),
      );
      step(
        '707-history-a-range-after-this-month-answers-no-points-and-reads-no-audit',
        history(1, '?from=2026-12&to=2027-01'),
      );
      step(
        '732-history-a-from-after-this-month-with-no-to-is-refused-as-out-of-order',
        history(1, '?from=2026-12'),
      );
      step(
        '708-history-a-range-before-the-opening-month-answers-no-points-and-reads-no-audit',
        history(1, '?from=2020-01&to=2026-01'),
      );
      step(
        '709-history-a-from-that-is-no-month-is-refused',
        history(1, '?from=abc'),
      );
      step(
        '710-history-a-to-that-is-no-month-is-refused',
        history(1, '?to=2026-13'),
      );
      step(
        '711-history-a-from-after-the-to-is-refused',
        history(1, '?from=2026-10&to=2026-09'),
      );
      step(
        '712-history-a-range-of-120-months-is-allowed',
        history(1, '?from=2016-12&to=2026-11'),
      );
      step(
        '713-history-a-range-of-121-months-is-refused',
        history(1, '?from=2016-11&to=2026-11'),
      );
      step(
        '714-history-a-repeated-from-is-refused-as-no-month',
        history(1, '?from=2026-09&from=2026-10'),
      );
      step('715-history-an-unknown-key-is-refused', history(1, '?colour=red'));
      step(
        '716-history-a-member-with-no-audit-row-shows-the-stored-score-and-tier',
        history(6),
      );
      step(
        '717-history-before-the-first-row-shows-the-first-rows-previous-score',
        history(2),
      );
      step(
        '718-history-a-row-at-the-start-of-the-range-is-in-the-range',
        history(11, '?from=2026-09&to=2026-09'),
        { edit: onTheLine },
      );
      step(
        '719-history-a-row-1-ms-before-the-range-is-the-row-before-it',
        history(12, '?from=2026-09&to=2026-09'),
        { edit: justBefore },
      );
      step(
        '720-history-two-rows-of-one-instant-are-read-in-id-order',
        history(13, '?from=2026-09&to=2026-09'),
        { edit: sameInstant },
      );
      step(
        '721-history-two-rows-before-the-range-of-one-instant-take-the-higher-id',
        history(13, '?from=2026-09&to=2026-09'),
        { edit: sameInstantBefore },
      );
      step(
        '722-history-an-account-with-no-created-at-opens-in-the-month-of-its-id',
        history(14),
        { edit: noCreatedAt },
      );
      step('723-history-an-unknown-member-answers-404', history(uid(60)));
      step(
        '724-history-with-a-bad-id-is-refused-before-any-read',
        history('not-an-id'),
      );
      step('725-history-thailand-team-reads-a-thai-member', history(1), {
        as: THAILAND,
      });
      step(
        '726-history-thailand-team-is-refused-a-member-with-no-market',
        history(3),
        { as: THAILAND },
      );
      step('727-history-region-with-no-country-is-refused', history(1), {
        as: NO_REGION,
      });
      step('728-history-the-member-read-fails-answers-500', history(1), {
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      });
      step(
        '729-history-the-read-before-the-range-fails-answers-500',
        history(1),
        {
          around: failing(() => failWhenRun(auditModel(), 'findOne', [1])),
        },
      );
      step('730-history-the-read-of-the-range-fails-answers-500', history(1), {
        around: failing(() => failWhenRun(auditModel(), 'find', [1])),
      });
      step(
        '731-history-the-store-refuses-the-access-log-row-and-the-read-fails',
        history(1),
        {
          around: refusingWrites(
            sideConnection,
            () => collectionOf(AdminActivityEvent.name),
            {
              action: { $ne: 'credit_score.history_viewed' },
            },
          ),
        },
      );
    });

    // -----------------------------------------------------------------------
    // PUT :userId/override
    // -----------------------------------------------------------------------

    describe('override', () => {
      const override = (n: number | string, body: Row) =>
        put(`${ROUTE}/${typeof n === 'number' ? uid(n) : n}/override`, body);
      const ok = { newScore: 650, reason: 'Synthetic reason' };
      const users = () => collectionOf(User.name);
      const audits = () => collectionOf(CreditScoreAudit.name);
      const activity = () => collectionOf(AdminActivityEvent.name);

      step(
        '801-override-raises-the-score-and-the-tier-and-writes-both-logs',
        override(2, ok),
      );
      for (const [score, tierName, n] of [
        [200, 'Bronze', 2],
        [201, 'Silver', 3],
        [800, 'Gold', 4],
        [801, 'Platinum', 5],
        [1000, 'Platinum', 6],
        [1001, 'none', 7],
      ] as const) {
        step(
          `80${n}-override-to-${score}-names-the-tier-${tierName.toLowerCase()}`,
          override(2, { newScore: score, reason: 'Synthetic reason' }),
        );
      }
      step(
        '808-override-a-member-with-no-stored-score-or-tier-starts-from-0-and-none',
        override(5, ok),
      );
      step(
        '809-override-to-the-score-the-member-already-has-still-writes-both-logs',
        override(1, { newScore: 650, reason: 'Synthetic reason' }),
      );
      step(
        '810-override-with-a-fraction-is-saved-as-given',
        override(2, { newScore: 450.5, reason: 'Synthetic reason' }),
      );
      step(
        '811-override-trims-the-reason',
        override(2, { newScore: 450, reason: '  Synthetic reason  ' }),
      );
      step(
        '812-override-names-the-tier-from-the-stored-bands',
        override(2, { newScore: 300, reason: 'Synthetic reason' }),
        {
          edit: stored(),
        },
      );
      step(
        '813-override-an-erased-member-is-refused-and-writes-nothing',
        override(2, ok),
        {
          edit: withMember(
            member(2, 'TH', 420, 'Silver', {
              anonymized_at: at('2026-11-02T05:00:00.000Z'),
            }),
          ),
        },
      );
      step(
        '814-override-a-member-erased-after-the-read-is-refused-and-no-score-or-log-row-is-written',
        override(2, ok),
        {
          around: (go) =>
            beforeRun(
              userModel(),
              'updateOne',
              () =>
                side
                  .collection(users())
                  .updateOne(
                    { _id: memberId(2) },
                    { $set: { anonymized_at: at('2026-11-15T05:00:00.000Z') } },
                  ),
              go,
            ),
        },
      );
      step('815-override-an-unknown-member-answers-404', override(uid(60), ok));
      step(
        '816-override-with-a-bad-id-is-refused-before-any-read',
        override('not-an-id', ok),
      );
      step(
        '817-override-with-a-blank-reason-is-refused',
        override(2, { newScore: 650, reason: '   ' }),
      );
      step(
        '818-override-with-no-reason-is-refused',
        override(2, { newScore: 650 }),
      );
      step(
        '819-override-with-a-negative-score-is-refused',
        override(2, { newScore: -1, reason: 'Synthetic reason' }),
      );
      step(
        '820-override-with-a-score-that-is-not-a-number-is-refused',
        override(2, { newScore: 'high', reason: 'Synthetic reason' }),
      );
      step(
        '821-override-with-an-unknown-field-is-refused',
        override(2, { ...ok, colour: 'red' }),
      );
      step('822-override-an-approver-is-allowed', override(2, ok), {
        as: { role: 'approver' },
      });
      step(
        '823-override-thailand-team-overrides-a-thai-member',
        override(2, ok),
        { as: THAILAND },
      );
      step(
        '824-override-thailand-team-is-refused-a-member-with-no-market',
        override(3, ok),
        { as: THAILAND },
      );
      step(
        '825-override-singapore-team-is-refused-a-thai-member',
        override(2, ok),
        { as: SINGAPORE },
      );
      step(
        '826-override-region-overrides-a-member-of-its-countries',
        override(5, ok),
        { as: REGION },
      );
      step('827-override-region-with-no-country-is-refused', override(2, ok), {
        as: NO_REGION,
      });
      step('828-override-the-member-read-fails-answers-500', override(2, ok), {
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      });
      step(
        '829-override-the-config-read-fails-and-nothing-is-written',
        override(2, ok),
        {
          around: failing(() => failWhenRun(configModel(), 'findOne', [1])),
        },
      );
      step(
        '830-override-the-store-refuses-the-score-write-and-nothing-is-written',
        override(2, { newScore: 777, reason: 'Synthetic reason' }),
        {
          around: refusingWrites(sideConnection, users, {
            credit_score: { $ne: 777 },
          }),
        },
      );
      step(
        '831-override-the-store-refuses-the-audit-row-after-the-score-was-written',
        override(2, ok),
        {
          around: refusingWrites(sideConnection, audits, {
            reason: { $ne: 'Synthetic reason' },
          }),
        },
      );
      step(
        '832-override-the-store-refuses-the-activity-row-after-both-were-written',
        override(2, ok),
        {
          around: refusingWrites(sideConnection, activity, {
            action: { $ne: 'credit_score.overridden' },
          }),
        },
      );
    });

    // -----------------------------------------------------------------------
    // GET /user/rating (the member's own rating; it writes the score back)
    // -----------------------------------------------------------------------

    describe('customer rating', () => {
      const RATING = get('/user/rating');
      /** The caller is the member: only `sub` is read from the request. */
      const rate = (
        n: number | string,
        name: string,
        opts: Omit<StepOptions, 'as'> = {},
      ) =>
        step(name, RATING, {
          ...opts,
          as: { sub: typeof n === 'number' ? uid(n) : n },
        });
      const users = () => collectionOf(User.name);
      const audits = () => collectionOf(CreditScoreAudit.name);

      // Member 5 as computed with no engagement: 92 days old, score 63, Bronze.
      const settled = withMember(member(5, 'VN', 63, 'Bronze'));
      // Member 1 with no manual override on record.
      const noOverride = (w: World): World => ({
        ...w,
        audits: w.audits.filter(
          (a) => hex(a._id as ReturnType<typeof auditId>) !== hex(auditId(3)),
        ),
      });
      const heldOverride = (
        n: number,
        score: number,
        when = '2026-10-05T05:00:00.000Z',
      ) =>
        auditRow(n, 1, [550, 'Gold'], [score, 'Gold'], when, {
          change_type: 'manual_override',
          reason: 'Synthetic reason',
          admin_id: 'synthetic-admin',
        });

      // A GoGoPass membership that qualifies at the frozen clock; a row that
      // differs from it in ONE clause alone is a decoy.
      const goGoPass = (row: Row = {}, user = 1): Row => ({
        _id: membershipId(user),
        user_id: memberId(user),
        tier_id: GOGOPASS_TIER,
        status: 'active',
        source: 'revenuecat',
        provider_entitlement_id: 'gogopass',
        provider_environment: 'production',
        provider_product_id: 'gogopass_monthly_thb_v2',
        start_date: at('2026-10-15T05:00:00.000Z'),
        end_date: at('2026-12-15T05:00:00.000Z'),
        last_verified_at: at('2026-11-15T04:00:00.000Z'),
        createdAt: SEEDED,
        updatedAt: SEEDED,
        ...row,
      });
      const boosted =
        (row: Row = {}, user = 1) =>
        (w: World): World => ({
          ...noOverride(w),
          memberships: [goGoPass(row, user)],
        });

      rate(5, '901-rating-computes-and-stores-a-score-for-a-member-with-none');
      rate(
        5,
        '902-rating-with-a-stored-score-and-tier-equal-to-the-computed-writes-nothing',
        {
          edit: settled,
        },
      );
      rate(1, '903-rating-lowers-a-stored-score-to-the-computed-one', {
        edit: noOverride,
      });
      rate(
        1,
        '904-rating-keeps-a-manual-override-that-still-holds-and-writes-nothing',
      );
      rate(
        1,
        '905-rating-keeps-the-stored-tier-name-of-a-held-override-even-when-the-bands-say-another',
        {
          edit: withMember(
            member(1, 'TH', 650, 'Platinum', {
              createdAt: at('2026-02-01T05:00:00.000Z'),
            }),
          ),
        },
      );
      rate(1, '906-rating-recomputes-when-the-override-no-longer-holds', {
        edit: withMember(
          member(1, 'TH', 700, 'Gold', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
          }),
        ),
      });
      rate(
        1,
        '907-rating-recomputes-when-the-latest-audit-row-is-no-override',
        {
          edit: addRows({
            audits: [
              auditRow(
                5,
                1,
                [650, 'Gold'],
                [650, 'Gold'],
                '2026-10-20T05:00:00.000Z',
              ),
            ],
          }),
        },
      );
      rate(
        1,
        '908-rating-reads-the-latest-audit-row-by-id-when-two-share-an-instant',
        {
          edit: (w) => ({
            ...noOverride(w),
            audits: [
              ...noOverride(w).audits,
              auditRow(
                40,
                1,
                [650, 'Gold'],
                [650, 'Gold'],
                '2026-10-25T05:00:00.000Z',
              ),
              heldOverride(41, 650, '2026-10-25T05:00:00.000Z'),
            ],
          }),
        },
      );
      rate(5, '909-rating-a-concurrent-write-wins-and-no-audit-row-is-added', {
        around: (go) =>
          beforeRun(
            userModel(),
            'updateOne',
            () =>
              side
                .collection(users())
                .updateOne(
                  { _id: memberId(5) },
                  { $set: { credit_score: 321, credit_tier: 'Silver' } },
                ),
            go,
          ),
      });
      rate(1, '910-rating-adds-the-gogopass-boost-for-an-active-member', {
        edit: boosted(),
      });
      rate(1, '911-rating-no-boost-for-a-cancelled-membership', {
        edit: boosted({ status: 'cancelled' }),
      });
      rate(1, '912-rating-no-boost-from-another-members-membership', {
        edit: (w) => ({ ...noOverride(w), memberships: [goGoPass({}, 2)] }),
      });
      rate(1, '913-rating-no-boost-for-a-membership-that-has-ended', {
        edit: boosted({ end_date: at('2026-11-15T04:59:00.000Z') }),
      });
      rate(
        1,
        '914-rating-no-boost-for-a-membership-not-verified-for-over-a-day',
        {
          edit: boosted({ last_verified_at: at('2026-11-14T04:00:00.000Z') }),
        },
      );
      rate(1, '915-rating-no-boost-for-another-entitlement', {
        edit: boosted({ provider_entitlement_id: 'synthetic_other' }),
      });
      rate(1, '916-rating-no-boost-for-a-sandbox-membership', {
        edit: boosted({ provider_environment: 'sandbox' }),
      });
      rate(1, '917-rating-no-boost-for-a-product-outside-the-list', {
        edit: boosted({ provider_product_id: 'synthetic_other_product' }),
      });
      rate(1, '918-rating-no-boost-for-a-membership-an-admin-gave', {
        edit: boosted({ source: 'admin' }),
      });
      rate(1, '919-rating-no-boost-for-a-membership-that-starts-later', {
        edit: boosted({ start_date: at('2026-11-16T05:00:00.000Z') }),
      });
      rate(1, '920-rating-no-boost-for-another-tier', {
        edit: boosted({ tier_id: tierRowId(9) }),
      });
      rate(
        1,
        '921-rating-no-boost-when-the-benefits-were-terminated-before-now',
        {
          edit: boosted({
            benefits_terminated_at: at('2026-11-14T05:00:00.000Z'),
          }),
        },
      );
      rate(1, '922-rating-no-boost-when-no-entitlement-period-covers-now', {
        edit: boosted({
          provider_entitlement_periods: [
            {
              start_date: at('2026-09-01T05:00:00.000Z'),
              end_date: at('2026-10-01T05:00:00.000Z'),
              tier_id: GOGOPASS_TIER,
              entitlement_id: 'gogopass',
              product_id: 'gogopass_monthly_thb_v2',
              environment: 'production',
            },
          ],
        }),
      });
      rate(1, '923-rating-boost-when-an-entitlement-period-covers-now', {
        edit: boosted({
          provider_entitlement_periods: [
            {
              start_date: at('2026-11-01T05:00:00.000Z'),
              end_date: at('2026-12-01T05:00:00.000Z'),
              tier_id: GOGOPASS_TIER,
              entitlement_id: 'gogopass',
              product_id: 'gogopass_monthly_thb_v2',
              environment: 'production',
            },
          ],
        }),
      });
      rate(1, '924-rating-shows-every-verification-flag-as-true', {
        edit: withMember(
          member(1, 'TH', 650, 'Gold', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
            email_verified: true,
            mobile: '+66000000001',
            birthdate: '2000-01-01',
          }),
        ),
      });
      rate(
        1,
        '925-rating-shows-a-blank-phone-and-a-missing-birthdate-as-false',
        {
          edit: withMember(
            member(1, 'TH', 650, 'Gold', {
              createdAt: at('2026-02-01T05:00:00.000Z'),
              email_verified: false,
              mobile: '   ',
              username: 'synthetic_one',
            }),
          ),
        },
      );
      rate(1, '926-rating-counts-this-months-conversions-and-spend-in-utc', {});
      rate(
        1,
        '927-rating-counts-the-first-instant-of-the-month-and-not-the-one-before',
        {
          edit: addRows({
            conversions: [
              conversion(10, 1, 7, '2026-11-01T00:00:00.000Z'),
              conversion(11, 1, 11, '2026-10-31T23:59:59.999Z'),
            ],
          }),
        },
      );
      rate(
        4,
        '928-rating-of-a-top-tier-member-has-no-next-tier-and-no-points-to-it',
        {
          edit: addRows({
            audits: [
              auditRow(
                6,
                4,
                [800, 'Gold'],
                [900, 'Platinum'],
                '2026-10-05T05:00:00.000Z',
                {
                  change_type: 'manual_override',
                  reason: 'Synthetic reason',
                  admin_id: 'synthetic-admin',
                },
              ),
            ],
          }),
        },
      );
      rate(1, '929-rating-of-a-tier-the-bands-do-not-name-has-no-next-tier', {
        edit: withMember(
          member(1, 'TH', 650, 'Mythic', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
          }),
        ),
      });
      rate(
        1,
        '930-rating-uses-the-stored-bands-and-answers-their-benefit-keys-only',
        {
          edit: stored(),
        },
      );
      rate(uid(60), '931-rating-of-an-unknown-member-answers-404');
      rate(
        '',
        '932-rating-with-no-member-in-the-session-is-refused-before-any-read',
      );
      rate(
        'not-an-id',
        '933-rating-with-a-bad-member-id-in-the-session-is-refused-before-any-read',
      );
      rate(5, '934-rating-the-member-read-fails-answers-500', {
        around: failing(() => failWhenRun(userModel(), 'findById', [1])),
      });
      rate(5, '935-rating-the-first-config-read-fails-answers-500', {
        around: failing(() => failWhenRun(configModel(), 'findOne', [1])),
      });
      rate(5, '936-rating-the-config-read-of-the-score-fails-answers-500', {
        around: failing(() => failWhenRun(configModel(), 'findOne', [2])),
      });
      rate(
        5,
        '937-rating-the-conversion-count-of-the-score-fails-answers-500',
        {
          around: failing(() =>
            failWhenRun(conversionModel(), 'countDocuments', [1]),
          ),
        },
      );
      rate(5, '938-rating-the-membership-read-fails-answers-500', {
        around: failing(() => failWhenRun(membershipModel(), 'findOne', [1])),
      });
      rate(5, '939-rating-the-latest-audit-read-fails-answers-500', {
        around: failing(() => failWhenRun(auditModel(), 'findOne', [1])),
      });
      rate(5, '940-rating-the-compare-and-set-write-fails-answers-500', {
        around: failing(() => failWhenRun(userModel(), 'updateOne', [1])),
      });
      rate(
        5,
        '941-rating-the-store-refuses-the-audit-row-after-the-score-was-written',
        {
          around: refusingWrites(sideConnection, audits, {
            change_type: { $ne: 'calculated' },
          }),
        },
      );
      rate(5, '942-rating-the-re-read-after-a-lost-write-fails-answers-500', {
        around: both(
          (go) =>
            beforeRun(
              userModel(),
              'updateOne',
              () =>
                side
                  .collection(users())
                  .updateOne(
                    { _id: memberId(5) },
                    { $set: { credit_score: 321, credit_tier: 'Silver' } },
                  ),
              go,
            ),
          failing(() => failWhenRun(userModel(), 'findById', [3])),
        ),
      });
      rate(5, '943-rating-the-monthly-conversion-count-fails-answers-500', {
        around: failing(() =>
          failWhenRun(conversionModel(), 'countDocuments', [2]),
        ),
      });
      rate(5, '944-rating-the-monthly-spend-read-fails-answers-500', {
        around: failing(() => failWhenRun(conversionModel(), 'aggregate', [2])),
      });
    });

    // -----------------------------------------------------------------------
    // Arms of the first steps: stored shapes a seed of the usual kind never
    // holds (a created-at that is a text, a number or junk; a member with no
    // email; a config row with no tiers or no weights; a weight left out).
    // -----------------------------------------------------------------------

    describe('stored shapes', () => {
      const get1 = (n: number | string, tail2 = '') =>
        get(`${ROUTE}/${typeof n === 'number' ? uid(n) : n}${tail2}`);
      const JULY_ID = (n: number) => idAt(at('2026-07-10T05:00:00.000Z'), n);
      /** A member whose id says July and whose created-at is `created`. */
      const opened = (n: number, created: unknown) =>
        addRows({
          users: [
            {
              ...member(n, 'TH', 100 + n, 'Silver', { createdAt: created }),
              _id: JULY_ID(n),
            },
          ],
        });
      const hexOf = (n: number) => hex(JULY_ID(n));

      step(
        '140-list-a-member-with-no-email-or-username-shows-empty-texts',
        get(ROUTE),
        {
          edit: addRows({
            users: [
              member(19, 'TH', 5, 'Bronze', {
                email: undefined,
                username: undefined,
              }),
            ],
          }),
        },
      );
      step(
        '305-config-a-stored-row-with-no-tiers-answers-an-empty-list',
        get(`${ROUTE}/config`),
        { edit: only({ configs: [storedConfig({ tiers: undefined })] }) },
      );
      step(
        '439-save-weights-over-a-stored-row-with-no-weights-takes-the-sent-weights',
        put(`${ROUTE}/config`, {
          weights: {
            conversion_count: 0.4,
            total_spend: 0.3,
            referral_count: 0.2,
            account_age_days: 0.1,
          },
        }),
        { edit: only({ configs: [storedConfig({ weights: undefined })] }) },
      );
      step(
        '440-save-a-partial-weight-over-a-stored-row-with-no-weights-is-refused',
        put(`${ROUTE}/config`, { weights: { conversion_count: 1 } }),
        { edit: only({ configs: [storedConfig({ weights: undefined })] }) },
      );
      step('529-detail-a-stored-config-with-no-weights-answers-500', get1(1), {
        edit: only({ configs: [storedConfig({ weights: undefined })] }),
      });
      step(
        '530-detail-stored-weights-without-a-conversion-weight-fall-back-to-a-quarter',
        get1(1),
        { edit: stored({ weights: { total_spend: 0.7 } }) },
      );
      step(
        '733-history-an-account-created-at-stored-as-text-opens-in-that-month',
        get1(hexOf(15), '/history'),
        { edit: opened(15, '2026-05-20T05:00:00.000Z') },
      );
      step(
        '734-history-an-account-created-at-stored-as-a-number-opens-in-that-month',
        get1(hexOf(16), '/history'),
        { edit: opened(16, Date.parse('2026-04-10T05:00:00.000Z')) },
      );
      step(
        '735-history-an-account-created-at-stored-as-a-text-that-is-no-date-opens-in-the-month-of-its-id',
        get1(hexOf(17), '/history'),
        { edit: opened(17, 'not a date') },
      );
      step(
        '736-history-an-account-created-at-stored-as-an-object-opens-in-the-month-of-its-id',
        get1(hexOf(18), '/history'),
        { edit: opened(18, { note: 'synthetic' }) },
      );
      step(
        '737-history-a-member-with-no-stored-score-or-tier-and-no-row-shows-0-and-none',
        get1(5, '/history'),
      );
      step(
        '945-rating-a-lost-write-whose-winner-erased-the-score-answers-0-and-none',
        get('/user/rating'),
        {
          as: { sub: uid(1) },
          // Member 1 with no manual override on record: the compare-and-set
          // names the stored 650 and Gold, so a winner that erased both fields
          // makes it miss.
          edit: (w) => ({
            ...w,
            audits: w.audits.filter(
              (a) =>
                hex(a._id as ReturnType<typeof auditId>) !== hex(auditId(3)),
            ),
          }),
          around: (go) =>
            beforeRun(
              userModel(),
              'updateOne',
              () =>
                side
                  .collection(collectionOf(User.name))
                  .updateOne(
                    { _id: memberId(1) },
                    { $unset: { credit_score: '', credit_tier: '' } },
                  ),
              go,
            ),
        },
      );
      step(
        '948-rating-with-a-session-that-has-no-subject-is-refused-before-any-read',
        get('/user/rating'),
        { as: { sub: undefined } },
      );
    });

    // -----------------------------------------------------------------------
    // Decoys that differ from the wanted row in ONE clause or branch alone.
    // -----------------------------------------------------------------------

    describe('one clause at a time', () => {
      const band = (name: string, min: number, max: number) => ({
        name,
        min_score: min,
        max_score: max,
        color: '#606060',
      });
      const noOverride = (w: World): World => ({
        ...w,
        audits: w.audits.filter(
          (a) => hex(a._id as ReturnType<typeof auditId>) !== hex(auditId(3)),
        ),
      });
      const rateAs = (
        n: number,
        name: string,
        opts: Omit<StepOptions, 'as'> = {},
      ) => step(name, get('/user/rating'), { ...opts, as: { sub: uid(n) } });
      const setOther =
        (n: number, change: Row): StepOptions['around'] =>
        (go) =>
          beforeRun(
            userModel(),
            'updateOne',
            () =>
              side
                .collection(collectionOf(User.name))
                .updateOne({ _id: memberId(n) }, { $set: change }),
            go,
          );
      // The search below holds a dot and a plus; the lookalike matches the
      // text only when they are read as a pattern.
      const lookalikes = addRows({
        users: [
          member(20, 'TH', 300, 'Silver', { username: 'syntheticXsix' }),
          member(21, 'TH', 700, 'Gold', { username: 'synthetic.six+' }),
        ],
      });
      const small = stored({
        max_score: 500,
        tiers: [
          { name: 'Low', min_score: 0, max_score: 250, color: '#606060' },
          { name: 'High', min_score: 251, max_score: 500, color: '#606060' },
        ],
      });

      step('141-list-a-negative-page-reads-as-page-1', get(`${ROUTE}?page=-5`));
      step(
        '222-summary-search-with-a-tier-reads-the-matched-members-of-every-tier',
        get(`${ROUTE}/summary?search=synthetic_t&tier=Gold`),
      );
      // Members 22 and 23 for the history decoys: the first has one audit row
      // at 03:00 on 1 Sep in Bangkok (20:00Z on 31 Aug); the second has a row
      // before the range and a first row in it whose "previous" disagrees.
      step(
        '738-history-a-row-in-the-first-hours-of-a-bangkok-month-belongs-to-that-month',
        get(`${ROUTE}/${uid(22)}/history?from=2026-08&to=2026-09`),
        {
          edit: addRows({
            users: [
              member(22, 'TH', 122, 'Silver', {
                createdAt: at('2026-07-01T05:00:00.000Z'),
              }),
            ],
            audits: [
              auditRow(
                50,
                22,
                [10, 'Bronze'],
                [777, 'Gold'],
                '2026-08-31T20:00:00.000Z',
              ),
            ],
          }),
        },
      );
      step(
        '739-history-from-this-month-starts-from-the-newest-row-before-it',
        get(`${ROUTE}/${uid(1)}/history?from=2026-11`),
      );
      step(
        '740-history-the-score-before-the-range-wins-over-the-previous-score-of-the-first-row',
        get(`${ROUTE}/${uid(23)}/history?from=2026-09&to=2026-10`),
        {
          edit: addRows({
            users: [
              member(23, 'TH', 123, 'Silver', {
                createdAt: at('2026-07-01T05:00:00.000Z'),
              }),
            ],
            audits: [
              auditRow(
                51,
                23,
                [10, 'Bronze'],
                [300, 'Silver'],
                '2026-08-10T05:00:00.000Z',
              ),
              auditRow(
                52,
                23,
                [400, 'Gold'],
                [500, 'Gold'],
                '2026-10-10T05:00:00.000Z',
              ),
              // Another member's row, newer than this member's row before the
              // range: it must not become the score the range opens on.
              auditRow(
                53,
                24,
                [10, 'Bronze'],
                [999, 'Platinum'],
                '2026-08-20T05:00:00.000Z',
              ),
            ],
          }),
        },
      );

      // A bound too large to read: the DTO lets the digits through, the
      // service's own check refuses the Infinity they make.
      const TOO_LARGE = '9'.repeat(400);
      step(
        '143-list-region-with-no-country-answers-the-empty-list-before-it-reads-the-filters',
        get(`${ROUTE}?minScore=${TOO_LARGE}`),
        { as: NO_REGION },
      );
      step(
        '144-list-a-min-score-too-large-to-read-is-refused',
        get(`${ROUTE}?minScore=${TOO_LARGE}`),
      );
      step(
        '145-list-a-max-score-too-large-to-read-is-refused',
        get(`${ROUTE}?maxScore=${TOO_LARGE}`),
      );
      step(
        '223-summary-region-with-no-country-answers-zero-counts-before-it-reads-the-filters-and-the-matched-members',
        get(`${ROUTE}/summary?search=member&minScore=${TOO_LARGE}`),
        { as: NO_REGION },
      );

      step(
        '142-list-search-reads-a-dot-and-a-plus-literally-and-skips-a-lookalike',
        get(`${ROUTE}?search=synthetic.six%2B`),
        { edit: lookalikes },
      );
      step(
        '221-summary-search-reads-a-dot-and-a-plus-literally-and-skips-a-lookalike',
        get(`${ROUTE}/summary?search=synthetic.six%2B`),
        { edit: lookalikes },
      );
      step(
        '306-config-answers-a-stored-ceiling-other-than-1000',
        get(`${ROUTE}/config`),
        { edit: small },
      );
      step(
        '441-save-tiers-only-under-a-stored-ceiling-of-500-is-checked-against-it',
        put(`${ROUTE}/config`, {
          tiers: [band('Low', 0, 250), band('High', 251, 500)],
        }),
        { edit: small },
      );
      step(
        '442-save-a-band-of-one-score-is-allowed',
        put(`${ROUTE}/config`, {
          tiers: [band('Zero', 0, 0), band('Rest', 1, 1000)],
        }),
        { edit: stored() },
      );
      step(
        '443-save-bands-that-end-above-the-ceiling-are-refused',
        put(`${ROUTE}/config`, {
          tiers: [band('Low', 0, 300), band('High', 301, 1001)],
        }),
        { edit: stored() },
      );
      step(
        '531-detail-an-account-created-in-the-future-scores-an-age-of-zero',
        get(`${ROUTE}/${uid(6)}`),
        {
          edit: withMember(
            member(6, 'TH', 0, 'none', {
              createdAt: at('2026-12-01T05:00:00.000Z'),
            }),
          ),
        },
      );
      rateAs(
        5,
        '949-rating-writes-when-only-the-stored-score-differs-from-the-computed',
        { edit: withMember(member(5, 'VN', 60, 'Bronze')) },
      );
      rateAs(
        5,
        '950-rating-writes-when-only-the-stored-tier-differs-from-the-computed',
        { edit: withMember(member(5, 'VN', 63, 'none')) },
      );
      rateAs(
        1,
        '951-rating-a-concurrent-change-of-the-score-alone-wins-and-adds-no-audit-row',
        { edit: noOverride, around: setOther(1, { credit_score: 321 }) },
      );
      rateAs(
        1,
        '952-rating-a-concurrent-change-of-the-tier-alone-wins-and-adds-no-audit-row',
        { edit: noOverride, around: setOther(1, { credit_tier: 'Silver' }) },
      );
      rateAs(
        5,
        '958-rating-the-next-tier-is-the-next-band-by-score-and-not-the-next-stored-one',
        {
          edit: (w) =>
            stored({
              tiers: [
                band('Platinum', 801, 1000),
                band('Gold', 501, 800),
                band('Silver', 201, 500),
                band('Bronze', 0, 200),
              ],
            })(withMember(member(5, 'VN', 25, 'Bronze'))(w)),
        },
      );
      rateAs(1, '953-rating-points-to-the-next-tier-never-go-below-zero', {
        edit: withMember(
          member(1, 'TH', 650, 'Silver', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
          }),
        ),
      });
      rateAs(
        1,
        '954-rating-a-birthdate-and-no-username-is-an-incomplete-profile',
        {
          edit: withMember(
            member(1, 'TH', 650, 'Gold', {
              createdAt: at('2026-02-01T05:00:00.000Z'),
              username: undefined,
              birthdate: '2000-01-01',
            }),
          ),
        },
      );
      rateAs(1, '955-rating-a-username-of-spaces-is-an-incomplete-profile', {
        edit: withMember(
          member(1, 'TH', 650, 'Gold', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
            username: '   ',
            birthdate: '2000-01-01',
          }),
        ),
      });
      rateAs(1, '956-rating-a-birthdate-of-spaces-is-an-incomplete-profile', {
        edit: withMember(
          member(1, 'TH', 650, 'Gold', {
            createdAt: at('2026-02-01T05:00:00.000Z'),
            birthdate: '   ',
          }),
        ),
      });
      rateAs(
        1,
        '957-rating-the-write-touches-only-this-member-not-another-with-the-same-score-and-tier',
        {
          edit: (w) => {
            const base = noOverride(w);
            return {
              ...base,
              users: [
                member(20, 'TH', 650, 'Gold', {
                  createdAt: at('2026-02-01T05:00:00.000Z'),
                }),
                ...base.users,
              ],
            };
          },
        },
      );
    });
  },
);
