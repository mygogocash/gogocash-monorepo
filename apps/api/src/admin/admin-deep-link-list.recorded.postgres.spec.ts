import { type INestApplication } from '@nestjs/common';
import { Types } from 'mongoose';
import path from 'node:path';

import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminActivityPort } from './activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from './activity/admin-activity.postgres.adapter';
import { AdminDeepLinkListPort } from './admin-deep-link-list.port';
import { PostgresAdminDeepLinkListAdapter } from './admin-deep-link-list.postgres.adapter';
import { createAdminF7OfferRoutesApp } from './admin-f7-offer-routes.kit';
import {
  checkEveryStepReplayed,
  hexOf,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from './admin-f7-pg.kit';
import {
  RECORDING_ADMIN,
  pinObjectIds,
  type Row,
} from './brand-grouping/testing/recorded-effects';
import { asCaller, setStepClock } from './brand-grouping/testing/recording-kit';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const ROUTE = '/admin/get-deep-link-list';
const STEP_BASE = new Date('2026-11-15T05:00:00.000Z');

function fixedId(group: number, n: number): Types.ObjectId {
  return new Types.ObjectId(
    `6865${group.toString(16).padStart(2, '0')}${n.toString(16).padStart(18, '0')}`,
  );
}
const memberId = (n: number) => fixedId(1, n);
const linkId = (n: number) => fixedId(2, n);
const offerObjectId = (n: number) => fixedId(3, n);
const adminId = (n: number) => fixedId(4, n);

const SEEDED_AT = new Date('2026-10-01T05:00:00.000Z');
const on = (day: string) => new Date(`2026-${day}T03:00:00.000Z`);

function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

function member(n: number, row: Row = {}): Row {
  return {
    _id: memberId(n),
    email: `synthetic-${n}@example.invalid`,
    username: `synthetic-member-${n}`,
    id_firebase: `synthetic-firebase-${n}`,
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const MEMBERS: Row[] = [
  member(1, { market: 'TH' }),
  member(2, { market: 'VN' }),
  member(3),
  member(4, { market: null }),
  member(6, { market: 'PH' }),
  member(7, { market: 'LA' }),
  member(8, { market: 'SG' }),
  member(9, { market: 'th' }),
  member(10, { market: '' }),
  without(member(11, { market: 'TH' }), 'email'),
  member(12, { market: ' TH' }),
];

const offer = (n: number, row: Row): Row => ({ _id: offerObjectId(n), ...row });

const OFFERS: Row[] = [
  offer(1, {
    offer_id: 5001,
    source: 'optimise',
    offer_name: 'Synthetic Optimise 5001',
  }),
  offer(2, {
    offer_id: 5001,
    source: '',
    offer_name: 'Synthetic Blank Source 5001',
  }),
  offer(3, {
    offer_id: 5001,
    source: 'involve',
    offer_name: 'Synthetic Involve 5001',
    merchant_id: 9001,
    status: 'approved',
    countries_iso: ['TH'],
    currency: 'THB',
    commission_store: 4,
    legacy_note: 'a field the offer schema does not name',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
  }),
  offer(4, { offer_id: 5002, offer_name: 'Synthetic Legacy 5002' }),
  offer(5, {
    offer_id: 5004,
    source: 'involve',
    offer_name: 'Synthetic Involve 5004',
  }),
  offer(6, {
    offer_id: 5006,
    source: 'involve',
    offer_name: 'Synthetic Involve 5006 stored first',
  }),
  offer(7, {
    offer_id: 5006,
    offer_name: 'Synthetic Legacy 5006 stored second',
  }),
  offer(8, {
    offer_id: 5008,
    source: 'involve',
    offer_name: 'Synthetic Involve 5008',
  }),
  offer(9, {
    offer_id: 5008,
    source: 'accesstrade',
    offer_name: 'Synthetic AccessTrade 5008',
  }),
  offer(10, {
    offer_id: 5010,
    source: 'involve',
    offer_name: 'Synthetic Involve 5010',
  }),
  offer(11, {
    offer_id: 5012,
    source: 'involve_xtra_click',
    offer_name: 'Synthetic Xtra Click 5012',
  }),
  offer(12, {
    offer_id: 5014,
    source: null,
    offer_name: 'Synthetic Null Source 5014',
  }),
  offer(13, {
    source: 'involve',
    offer_name: 'Synthetic Offer With No Number',
  }),
  offer(14, {
    offer_id: 5016,
    source: 'optimise',
    offer_name: 'Synthetic Optimise 5016',
  }),
];

function link(n: number, created: string, updated: string, row: Row): Row {
  return {
    _id: linkId(n),
    ...row,
    merchant_id: 9000 + n,
    deeplink: `https://example.invalid/d/${n}`,
    createdAt: on(created),
    updatedAt: on(updated),
  };
}

const LINKS: Row[] = [
  link(3, '10-04', '10-30', {
    user_id: memberId(2),
    offer_id: 5002,
    source: 'involve',
  }),
  link(10, '10-12', '10-29', { user_id: memberId(11), source: 'involve' }),
  {
    _id: linkId(7),
    user_id: memberId(1),
    offer_id: 5001,
    merchant_id: 9007,
    deeplink: 'https://example.invalid/d/7',
    click_date: [on('11-03'), on('11-01')],
    source: 'involve',
    destination_url: 'https://shop.example.invalid/p/7',
    destination_hash: 'synthetic-destination-7',
    legacy_note: 'a field the link schema does not name',
    createdAt: on('10-11'),
    updatedAt: on('11-03'),
  },
  link(12, '10-02', '10-12', { user_id: memberId(3), offer_id: 5004 }),
  link(1, '10-15', '10-25', { user_id: memberId(4), offer_id: 5002 }),
  link(9, '10-08', '10-09', {
    user_id: memberId(1),
    offer_id: 5003,
    source: 'involve',
  }),
  link(5, '10-06', '10-07', {
    user_id: memberId(5),
    offer_id: 5001,
    source: 'involve',
  }),
  link(14, '10-01', '10-20', {
    user_id: memberId(6),
    offer_id: 5006,
    source: 'involve',
  }),
  link(2, '10-13', '10-28', {
    user_id: memberId(7),
    offer_id: 5008,
    source: 'accesstrade',
  }),
  link(11, '10-09', '10-11', {
    user_id: memberId(8),
    offer_id: 5010,
    source: 'optimise',
  }),
  link(6, '10-03', '10-27', {
    user_id: memberId(8),
    offer_id: 5012,
    source: 'involve_xtra_click',
  }),
  link(13, '10-16', '10-26', {
    user_id: memberId(9),
    offer_id: 5014,
    source: null,
  }),
  link(4, '10-07', '10-21', {
    user_id: memberId(10),
    offer_id: 5001,
    source: 'involve',
  }),
  link(8, '10-05', '10-19', {
    user_id: memberId(12),
    offer_id: 5016,
    source: 'optimise',
  }),
  link(15, '10-14', '10-24', {
    user_id: memberId(1).toHexString(),
    offer_id: 5001,
    source: 'involve',
  }),
  link(16, '10-10', '10-23', {
    user_id: memberId(1),
    offer_id: '5001',
    source: 'involve',
  }),
  link(17, '10-17', '10-22', { offer_id: 5001, source: 'involve' }),
];

function admin(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `synthetic-admin-${n}`,
    email: `synthetic-admin-${n}@example.invalid`,
    role: 'viewer',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}
const adminOf = (countryCodes: string[]) => ({
  scope: { kind: 'country', countryCodes },
});
const ADMINS_ROW_WITHOUT_SCOPE: Row[] = [admin(0, adminOf(['VN'])), admin(1)];
const ADMINS_AROUND_A_MISSING_ROW: Row[] = [
  admin(4, adminOf(['TH'])),
  admin(2, adminOf(['VN'])),
];

const MANY_LINKS: Row[] = Array.from({ length: 102 }, (_, i) => ({
  _id: linkId(1000 + i),
  user_id: memberId(1),
  offer_id: 6001,
  source: 'involve',
}));
const MANY_OFFERS: Row[] = [
  offer(20, {
    offer_id: 6001,
    source: 'involve',
    offer_name: 'Synthetic 6001',
  }),
];

const caller: Row = structuredClone(RECORDING_ADMIN);
const VIEWER = { role: 'viewer' };
const NO_ROLE = { role: undefined };
const CUSTOM = {
  role: 'synthetic-custom-role',
  permissions: ['tracking:view', 'members:view'],
};
const NO_SUBJECT = { sub: '', username: '' };
const countries = (...countryCodes: string[]) => ({
  scope: { kind: 'country', countryCodes },
});
const REGION = { scope: { kind: 'region', regionIds: ['sea'] } };
const NO_SUCH_REGION = { scope: { kind: 'region', regionIds: ['nowhere'] } };
const tokenWithNoScope = (n: number) => ({
  sub: adminId(n).toHexString(),
  username: `synthetic-admin-${n}@example.invalid`,
  role: 'viewer',
  scope: undefined,
});

const LIST: RecordedRequest = { method: 'GET', path: ROUTE };
const listWith = (query: string): RecordedRequest => ({
  method: 'GET',
  path: `${ROUTE}?${query}`,
});

type World = {
  links?: Row[];
  offers?: Row[];
  members?: Row[];
  admins?: Row[];
};

type StepOptions = {
  world?: World;
  as?: Row;
  around?: (go: () => Promise<void>) => Promise<void>;
};

describePg(
  'GET /admin/get-deep-link-list, recorded on real MongoDB (#6865)',
  () => {
    const dir = path.join(
      __dirname,
      '../test-support/recorded/admin-deep-link-list',
    );
    let ctx: AdminF7PgContext;
    let app: INestApplication;
    const replayed = new Set<string>();
    let failLinkRead = false;
    let failAuditAppend = false;

    beforeAll(async () => {
      ctx = await startAdminF7Pg('admin_deep_link_list');
      jest.useFakeTimers({
        now: SEEDED_AT,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });

      const realDeepLinkList = new PostgresAdminDeepLinkListAdapter(
        ctx.pool,
        ctx.schema,
      );
      const deepLinkList: AdminDeepLinkListPort = {
        async listDeepLinks(countrySet) {
          if (failLinkRead) throw new Error('mongo down');
          return realDeepLinkList.listDeepLinks(countrySet);
        },
      } as AdminDeepLinkListPort;

      const realAudit = new PostgresAdminActivityAdapter(ctx.pool, ctx.schema);
      const adminActivity = new Proxy(realAudit, {
        get(t, prop, receiver) {
          const v = Reflect.get(t, prop, receiver);
          if (
            (prop === 'append' || prop === 'insertRead') &&
            typeof v === 'function'
          ) {
            return async (...args: unknown[]) => {
              if (failAuditAppend) throw new Error('access log refused');
              return (v as (...a: unknown[]) => Promise<unknown>).apply(
                t,
                args,
              );
            };
          }
          return v;
        },
      }) as AdminActivityPort;

      app = await createAdminF7OfferRoutesApp(ctx, {
        deepLinkList,
        adminActivity,
        countries: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        getCaller: () => caller,
      });

      const regionsTbl = pgTable('admin_regions', ctx.schema);
      await ctx.db.execute(
        pgSql`INSERT INTO ${regionsTbl} (id, slug, label, country_codes)
              VALUES (${hexOf('686505000000000000000001')}, 'sea', 'SEA', ${['TH', 'VN', 'PH', 'LA']}::text[])
              ON CONFLICT (slug) DO UPDATE SET country_codes = EXCLUDED.country_codes`,
      );
    });

    afterAll(async () => {
      jest.useRealTimers();
      await app?.close();
      await ctx?.close();
      checkEveryStepReplayed(replayed, dir);
    });

    async function world(more: World, stepName: string): Promise<void> {
      await truncateAdminF7Tables(ctx, [
        'admin_activity_events',
        'deeplinks',
        'offers',
        'users',
        'user_admins',
      ]);
      const links = more.links ?? LINKS;
      if (links.length) {
        const tbl = pgTable('deeplinks', ctx.schema);
        for (let i = 0; i < links.length; i++) {
          const r = links[i];
          const hasUserId = 'user_id' in r;
          const userIdKind = !hasUserId
            ? null
            : typeof r.user_id === 'string'
              ? 'string'
              : 'objectid';
          const userIdVal =
            hasUserId && r.user_id !== null
              ? hexOf(r.user_id as Types.ObjectId | string)
              : null;
          const hasOfferId = 'offer_id' in r;
          const offerIdKind = !hasOfferId
            ? null
            : typeof r.offer_id === 'number'
              ? 'number'
              : typeof r.offer_id === 'string'
                ? 'string'
                : null;
          const hasSource = 'source' in r;
          const sourceKind = !hasSource
            ? null
            : r.source === null
              ? 'null'
              : 'string';
          const extra =
            'legacy_note' in r ? { legacy_note: r.legacy_note } : null;
          await ctx.db.execute(
            pgSql`INSERT INTO ${tbl} (
              id, user_id, user_id_kind, offer_id, offer_id_text, offer_id_kind,
              merchant_id, deeplink, click_date, click_date_kind,
              source, source_kind, destination_url, destination_url_kind,
              destination_hash, destination_hash_kind,
              extra, seq, created_at, updated_at
            ) VALUES (
              ${hexOf(r._id as Types.ObjectId | string)},
              ${userIdVal},
              ${userIdKind},
              ${typeof r.offer_id === 'number' ? r.offer_id : null},
              ${typeof r.offer_id === 'string' ? r.offer_id : null},
              ${offerIdKind},
              ${(r.merchant_id as number | undefined) ?? null},
              ${(r.deeplink as string | undefined) ?? null},
              ${(r.click_date as Date[] | undefined) ?? null}::timestamptz[],
              ${Array.isArray(r.click_date) ? 'array' : null},
              ${typeof r.source === 'string' ? r.source : null},
              ${sourceKind},
              ${(r.destination_url as string | undefined) ?? null},
              ${typeof r.destination_url === 'string' ? 'string' : null},
              ${(r.destination_hash as string | undefined) ?? null},
              ${typeof r.destination_hash === 'string' ? 'string' : null},
              ${extra ? JSON.stringify(extra) : null}::jsonb,
              ${i + 1},
              ${(r.createdAt as Date | undefined) ?? null},
              ${(r.updatedAt as Date | undefined) ?? null}
            )`,
          );
        }
      }

      const offers = more.offers ?? OFFERS;
      if (offers.length) {
        const tbl = pgTable('offers', ctx.schema);
        for (let i = 0; i < offers.length; i++) {
          const r = offers[i];
          const extraObj: Record<string, unknown> = {};
          if ('legacy_note' in r) extraObj.legacy_note = r.legacy_note;
          if ('source' in r && r.source === null)
            extraObj._pg_source_is_null = true;
          const extra = Object.keys(extraObj).length ? extraObj : null;
          await ctx.db.execute(
            pgSql`INSERT INTO ${tbl} (
              id, offer_id, merchant_id, source, offer_name, status,
              countries_iso, currency, commission_store, extra, seq,
              created_at, updated_at
            ) VALUES (
              ${hexOf(r._id as Types.ObjectId | string)},
              ${(r.offer_id as number | undefined) ?? null},
              ${(r.merchant_id as number | undefined) ?? null},
              ${(r.source as string | undefined) ?? null},
              ${(r.offer_name as string | undefined) ?? null},
              ${(r.status as string | undefined) ?? null},
              ${r.countries_iso ? JSON.stringify(r.countries_iso) : null}::jsonb,
              ${(r.currency as string | undefined) ?? null},
              ${r.commission_store !== undefined ? String(r.commission_store) : null}::numeric,
              ${extra ? JSON.stringify(extra) : null}::jsonb,
              ${i + 1},
              ${(r.createdAt as Date | undefined) ?? null},
              ${(r.updatedAt as Date | undefined) ?? null}
            )`,
          );
        }
      }

      const members = more.members ?? MEMBERS;
      if (members.length) {
        const tbl = pgTable('users', ctx.schema);
        for (const r of members) {
          await ctx.db.execute(
            pgSql`INSERT INTO ${tbl} (
              id, id_firebase, email, username, market, created_at, updated_at
            ) VALUES (
              ${hexOf(r._id as Types.ObjectId | string)},
              ${String(r.id_firebase)},
              ${(r.email as string | undefined) ?? null},
              ${(r.username as string | undefined) ?? null},
              ${(r.market as string | undefined) ?? null},
              ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
              ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
            )`,
          );
        }
      }

      const admins = more.admins ?? [];
      if (admins.length) {
        const tbl = pgTable('user_admins', ctx.schema);
        for (const r of admins) {
          const scope = r.scope as
            | { kind?: string; countryCodes?: string[]; regionIds?: string[] }
            | undefined;
          await ctx.db.execute(
            pgSql`INSERT INTO ${tbl} (
              id, username, email, role,
              scope_kind, scope_country_codes, scope_region_ids,
              created_at, updated_at
            ) VALUES (
              ${hexOf(r._id as Types.ObjectId | string)},
              ${String(r.username)},
              ${String(r.email)},
              ${String(r.role ?? 'viewer')},
              ${scope?.kind ?? null},
              ${scope?.countryCodes ?? null}::text[],
              ${scope?.regionIds ?? null}::text[],
              ${(r.createdAt as Date | undefined) ?? SEEDED_AT},
              ${(r.updatedAt as Date | undefined) ?? SEEDED_AT}
            )`,
          );
        }
      }

      pinObjectIds([6, 8, 6, 5, 2]);
      setStepClock(stepName, STEP_BASE);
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
      it(stepName, async () => {
        failLinkRead = false;
        failAuditAppend = false;
        await world(opts.world ?? {}, stepName);
        await asCaller(caller, opts.as ?? {}, async () => {
          const go = () =>
            replayAdminF7Http(app, dir, stepName, req, replayed, {
              ignoreEtag: true,
              ignoreVersionKey: true,
            });
          await (opts.around ? opts.around(go) : go());
        });
      });
    };

    const linkStoreDown = async (go: () => Promise<void>) => {
      failLinkRead = true;
      try {
        await go();
      } finally {
        failLinkRead = false;
      }
    };

    const accessLogRefused = async (go: () => Promise<void>) => {
      failAuditAppend = true;
      try {
        await go();
      } finally {
        failAuditAppend = false;
      }
    };

    describe('who may read', () => {
      step(
        '100-head-office-reads-every-link-whose-offer-and-member-join',
        LIST,
      );
      step('101-viewer-reads-the-same-list', LIST, { as: VIEWER });
      step('102-a-token-with-no-role-reads-as-a-viewer', LIST, { as: NO_ROLE });
      step('103-custom-role-is-refused-before-any-read', LIST, { as: CUSTOM });
      step(
        '104-caller-with-no-identity-reads-then-the-access-log-refuses',
        LIST,
        { as: NO_SUBJECT },
      );
    });

    describe('what the route reads from the request', () => {
      step(
        '110-paging-sort-search-and-market-parameters-are-ignored',
        listWith(
          `page=2&limit=1&skip=1&sort=-createdAt&search=synthetic-1&market=VN&userId=${memberId(1).toHexString()}`,
        ),
      );
      step(
        '111-invalid-parameter-values-are-ignored',
        listWith('page=abc&limit=-5&skip=x&sort[$gt]=&userId=not-an-id'),
      );
    });

    describe('what the joins keep', () => {
      step('200-no-links-answers-an-empty-list', LIST, {
        world: { links: [] },
      });
      step('201-links-with-no-offers-answer-an-empty-list', LIST, {
        world: { offers: [] },
      });
      step('202-links-and-offers-with-no-members-answer-an-empty-list', LIST, {
        world: { members: [] },
      });
      step('203-102-links-past-the-first-batch-are-all-answered', LIST, {
        world: { links: MANY_LINKS, offers: MANY_OFFERS },
      });
    });

    describe('the admin scope', () => {
      step('300-thai-country-team-sees-thai-and-no-market-members', LIST, {
        as: countries('TH'),
      });
      step('301-vietnamese-country-team-sees-only-vietnamese-members', LIST, {
        as: countries('VN'),
      });
      step(
        '302-team-for-vietnam-and-thailand-sees-both-and-no-market-members',
        LIST,
        { as: countries('VN', 'TH') },
      );
      step('303-region-sees-its-four-countries-and-no-market-members', LIST, {
        as: REGION,
      });
      step(
        '304-region-that-names-no-region-reads-nothing-and-sends-no-read',
        LIST,
        { as: NO_SUCH_REGION },
      );
      step(
        '305-country-team-with-no-countries-reads-nothing-and-sends-no-read',
        LIST,
        { as: countries() },
      );
      step('306-lower-case-country-code-reads-as-thailand', LIST, {
        as: countries('th'),
      });
      step(
        '307-team-with-no-countries-reads-nothing-while-the-link-store-is-down',
        LIST,
        { as: countries(), around: linkStoreDown },
      );
      step(
        '308-admin-whose-stored-row-has-no-scope-reads-as-head-office',
        LIST,
        {
          as: tokenWithNoScope(1),
          world: { admins: ADMINS_ROW_WITHOUT_SCOPE },
        },
      );
      step(
        '309-a-token-whose-admin-row-is-missing-reads-as-head-office',
        LIST,
        {
          as: tokenWithNoScope(3),
          world: { admins: ADMINS_AROUND_A_MISSING_ROW },
        },
      );
    });

    describe('store failures', () => {
      step('400-the-link-read-fails', LIST, { around: linkStoreDown });
      step('410-the-access-log-refuses-the-row-after-the-read', LIST, {
        around: accessLogRefused,
      });
    });
  },
);
