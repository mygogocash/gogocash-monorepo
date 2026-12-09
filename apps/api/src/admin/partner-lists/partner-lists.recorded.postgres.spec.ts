import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { AdminActivityPort } from 'src/admin/activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from 'src/admin/activity/admin-activity.postgres.adapter';
import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import {
  checkEveryStepReplayed,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from 'src/admin/admin-f7-pg.kit';
import { AuthAdminGuard } from 'src/admin/jwt-auth-admin.guard';
import { RolesGuard } from 'src/admin/roles.guard';
import { AdminRoleService } from 'src/admin/roles/admin-role.service';
import { AdminRolesPort } from 'src/admin/roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from 'src/admin/roles/admin-roles.postgres.adapter';
import { AdminScopePort } from 'src/admin/scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from 'src/admin/scope/admin-scope.postgres.adapter';
import { AdminScopeService } from 'src/admin/scope/admin-scope.service';
import { AdminAccountsPort } from 'src/admin/user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from 'src/admin/user-admin/admin-accounts.postgres.adapter';
import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { TransactionPort } from 'src/data-access/transaction.port';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import {
  RECORDED_HQ_ADMIN,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { PartnerListsController } from './partner-lists.controller';
import { PartnerListsPort } from './partner-lists.port';
import { PostgresPartnerListsAdapter } from './partner-lists.postgres.adapter';
import { PartnerListsService } from './partner-lists.service';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const ROUTE = '/admin/partner-lists';
const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');

const at = (iso: string) => new Date(iso);
const GOOD_AT = at('2026-11-10T00:00:00.000Z');
const REFUSED_AT = at('2026-11-12T00:00:00.000Z');
const LATER_GOOD_AT = at('2026-11-13T00:00:00.000Z');
const STAMP = at('2026-11-12T00:00:00.000Z');

const row = (id: string, extra: Record<string, unknown>) => ({
  _id: id,
  createdAt: STAMP,
  updatedAt: STAMP,
  ...extra,
});

/** A partner that never had a refused list. */
const clean = (id: string, count: number) =>
  row(id, { last_good_count: count, last_good_at: GOOD_AT });

/** A refused list newer than the last good one. */
const refused = (
  id: string,
  good: number,
  count: number,
  why: 'short_list' | 'feed_incomplete',
) =>
  row(id, {
    last_good_count: good,
    last_good_at: GOOD_AT,
    last_refused_count: count,
    last_refused_at: REFUSED_AT,
    last_refused_why: why,
  });

/**
 * The whole collection for one step. `accesstrade` is never a partner of the
 * guard: its row must never show, never move.
 */
const decoy = refused('accesstrade', 7, 1, 'short_list');
const STATES: Record<string, Array<Record<string, unknown>>> = {
  none: [],
  // involve: a good list and no refusal. optimise: 300 of a good 500 is under
  // the 400 that may hide brands, so the short list waits to be accepted.
  short: [
    clean('involve', 1000),
    refused('optimise', 500, 300, 'short_list'),
    decoy,
  ],
  // involve: a list cut short at the page budget. optimise: an empty list.
  cut: [
    refused('involve', 1000, 700, 'feed_incomplete'),
    refused('optimise', 500, 0, 'short_list'),
    decoy,
  ],
  // involve: 450 of a good 500 is over the 400 minimum, so the current
  // baseline lets it through and nothing waits. optimise: a good run after
  // the refusal.
  settled: [
    refused('involve', 500, 450, 'short_list'),
    row('optimise', {
      last_good_count: 500,
      last_good_at: LATER_GOOD_AT,
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
  // Stored values the readers must not trust: a zero count, text for a date,
  // a negative refused count, a fractional previous count, an unknown reason.
  odd: [
    row('involve', {
      last_good_count: 0,
      last_good_at: 'not a date',
      last_refused_count: -1,
      last_refused_at: '2026-11-12T00:00:00.000Z',
      last_refused_why: 'short_list',
      accepted_count: 'x',
      accepted_previous_count: 2.5,
      accepted_at: '2026-11-13T00:00:00.000Z',
      accepted_by_label: 42,
    }),
    // A good count with no time, and a refusal reason the guard never writes.
    row('optimise', {
      last_good_count: 500,
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'other',
    }),
  ],
  // A short list and no last good list on record: nothing to compare with.
  first: [
    row('optimise', {
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
  // A short list whose good run is stored as text: the accept's guarded write
  // finds nothing to match.
  textual: [
    row('optimise', {
      last_good_count: 500,
      last_good_at: 'not a date',
      last_refused_count: 300,
      last_refused_at: REFUSED_AT,
      last_refused_why: 'short_list',
    }),
    decoy,
  ],
};

const caller: Record<string, unknown> = structuredClone(RECORDED_HQ_ADMIN);
const resetCaller = () => {
  for (const key of Object.keys(caller)) delete caller[key];
  Object.assign(caller, structuredClone(RECORDED_HQ_ADMIN));
};

const get = (path: string): RecordedRequest => ({ method: 'GET', path });
const post = (path: string, body?: unknown): RecordedRequest => ({
  method: 'POST',
  path,
  ...(body === undefined ? {} : { body }),
});
const preview = (source: string) =>
  post(`${ROUTE}/${source}/accept/preview`, {});
const accept = (source: string, over: Record<string, unknown> = {}) =>
  post(`${ROUTE}/${source}/accept`, {
    reason: ' Checked with the partner: the smaller list is real ',
    confirm: true,
    refused_at: REFUSED_AT.toISOString(),
    refused_count: 300,
    ...over,
  });

describePg('admin partner lists, recorded responses (postgres, #6424)', () => {
  jest.setTimeout(120_000);
  let ctx: AdminF7PgContext;
  let app: INestApplication;
  let adapter: PostgresPartnerListsAdapter;
  let activityAdapter: PostgresAdminActivityAdapter;
  const replayed = new Set<string>();
  const dir = path.join(
    __dirname,
    '../../test-support/recorded/admin-partner-lists',
  );
  const replay = (name: string, req: RecordedRequest) =>
    replayAdminF7Http(app, dir, name, req, replayed, {
      ignoreEtag: true,
      ignoreVersionKey: true,
    });

  let clockStep = 0;

  const toDateOrNull = (v: unknown): Date | null => {
    if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
    if (typeof v === 'string') {
      const d = new Date(v);
      return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
  };
  const toIntOrNull = (v: unknown): number | null =>
    typeof v === 'number' && Number.isSafeInteger(v) ? v : null;

  /** Replaces the whole collection, outside the step's own commands. */
  const stateOf = async (name: keyof typeof STATES) => {
    await truncateAdminF7Tables(ctx, [
      'partner_feed_baselines',
      'admin_activity_events',
    ]);
    const tbl = pgTable('partner_feed_baselines', ctx.schema);
    for (const doc of STATES[name]) {
      const raw: Record<string, unknown> = {};
      if (
        doc.last_good_at !== undefined &&
        toDateOrNull(doc.last_good_at) === null
      ) {
        raw.last_good_at = doc.last_good_at;
      }
      await ctx.db.execute(
        pgSql`INSERT INTO ${tbl} (
            id, last_good_count, last_good_at,
            last_refused_count, last_refused_at, last_refused_why,
            accepted_count, accepted_previous_count, accepted_refused_at,
            accepted_at, accepted_by_id, accepted_by_label, accepted_reason,
            raw_fields, created_at, updated_at
          ) VALUES (
            ${String(doc._id)},
            ${toIntOrNull(doc.last_good_count)},
            ${toDateOrNull(doc.last_good_at)},
            ${toIntOrNull(doc.last_refused_count)},
            ${toDateOrNull(doc.last_refused_at)},
            ${typeof doc.last_refused_why === 'string' ? doc.last_refused_why : null},
            ${toIntOrNull(doc.accepted_count)},
            ${toIntOrNull(doc.accepted_previous_count)},
            ${toDateOrNull(doc.accepted_refused_at)},
            ${toDateOrNull(doc.accepted_at)},
            ${typeof doc.accepted_by_id === 'string' ? doc.accepted_by_id : null},
            ${typeof doc.accepted_by_label === 'string' ? doc.accepted_by_label : null},
            ${typeof doc.accepted_reason === 'string' ? doc.accepted_reason : null},
            ${Object.keys(raw).length > 0 ? JSON.stringify(raw) : null}::jsonb,
            ${toDateOrNull(doc.createdAt) ?? STAMP},
            ${toDateOrNull(doc.updatedAt) ?? STAMP}
          )`,
      );
    }
  };

  beforeAll(async () => {
    jest.useFakeTimers({
      now: RECORDED_AT,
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
    ctx = await startAdminF7Pg('admin_partner_lists');
    adapter = new PostgresPartnerListsAdapter(ctx.pool, ctx.schema);
    activityAdapter = new PostgresAdminActivityAdapter(ctx.pool, ctx.schema);

    const moduleRef = await Test.createTestingModule({
      controllers: [PartnerListsController],
      providers: [
        PartnerListsService,
        { provide: PartnerListsPort, useValue: adapter },
        { provide: TransactionPort, useValue: ctx.tx },
        AdminActivityService,
        { provide: AdminActivityPort, useValue: activityAdapter },
        AdminScopeService,
        {
          provide: AdminScopePort,
          useValue: new PostgresAdminScopeAdapter(ctx.pool, ctx.schema),
        },
        AdminRoleService,
        {
          provide: AdminRolesPort,
          useValue: new PostgresAdminRolesAdapter(ctx.pool, ctx.schema),
        },
        CountriesService,
        {
          provide: CountriesPort,
          useValue: new PostgresCountriesAdapter(ctx.pool, ctx.schema),
        },
        {
          provide: AdminAccountsPort,
          useValue: new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema),
        },
        RolesGuard,
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue({
        canActivate: (context: {
          switchToHttp: () => {
            getRequest: () => { user?: unknown };
          };
        }) => {
          context.switchToHttp().getRequest().user = caller;
          return true;
        },
      })
      .overrideGuard(AdminForwarderGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(RateLimitGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(WebMcpBudgetGuard)
      .useValue({ canActivate: () => true })
      .compile();

    app = moduleRef.createNestApplication();
    installAdminF7AppGlobals(app);
    await app.init();
  });

  afterAll(async () => {
    jest.useRealTimers();
    try {
      checkEveryStepReplayed(replayed, dir);
    } finally {
      await app?.close();
      await ctx?.close();
    }
  });

  beforeEach(() => {
    clockStep += 1;
    jest.setSystemTime(new Date(RECORDED_AT.getTime() + clockStep * 60_000));
  });

  afterEach(() => {
    resetCaller();
  });

  /** One request against one seeded state. */
  const step = (
    name: string,
    state: keyof typeof STATES | null,
    req: RecordedRequest,
    as: Record<string, unknown> = {},
  ) =>
    it(name, async () => {
      if (state !== null) await stateOf(state);
      Object.assign(caller, as);
      await replay(name, req);
    });

  step('01-status-no-baselines', 'none', get(ROUTE));
  step('02-status-clean-and-short-list', 'short', get(ROUTE));
  step('03-status-cut-and-empty-lists', 'cut', get(ROUTE));
  step('04-status-settled-not-waiting', 'settled', get(ROUTE));
  step('05-status-odd-stored-values', 'odd', get(ROUTE));
  step('06-status-viewer-reads', 'short', get(ROUTE), { role: 'viewer' });

  step('07-preview-clean-partner', 'short', preview('involve'));
  step('08-preview-short-list-waiting', 'short', preview('optimise'));
  step('09-preview-feed-cut-short', 'cut', preview('involve'));
  step('10-preview-empty-list', 'cut', preview('optimise'));
  step('11-preview-settled-not-waiting', 'settled', preview('involve'));
  step('12-preview-unknown-partner', 'short', preview('accesstrade'));
  step('13-preview-country-admin-refused', 'short', preview('optimise'), {
    scope: { kind: 'country', countryCodes: ['TH'] },
  });
  step('14-preview-viewer-refused', 'short', preview('optimise'), {
    role: 'viewer',
  });

  step(
    '15-accept-reason-too-short',
    'short',
    accept('optimise', { reason: '123456789' }),
  );
  step(
    '16-accept-reason-too-long',
    'short',
    accept('optimise', { reason: 'x'.repeat(501) }),
  );
  step(
    '17-accept-confirm-false',
    'short',
    accept('optimise', { confirm: false }),
  );
  step(
    '18-accept-bad-refused-at',
    'short',
    accept('optimise', { refused_at: 'yesterday' }),
  );
  step(
    '19-accept-refused-count-zero',
    'short',
    accept('optimise', { refused_count: 0 }),
  );

  step('20-accept-short-list', 'short', accept('optimise'));
  step('21-accept-same-list-again', null, accept('optimise'));
  it('22-status-after-accept', () =>
    replay('22-status-after-accept', get(ROUTE)));
  step(
    '23-accept-count-changed',
    'short',
    accept('optimise', { refused_count: 299 }),
  );
  step(
    '24-accept-time-changed',
    'short',
    accept('optimise', { refused_at: LATER_GOOD_AT.toISOString() }),
  );
  step('25-accept-nothing-waiting', 'short', accept('involve'));
  step(
    '26-accept-feed-cut-short-blocked',
    'cut',
    accept('involve', { refused_count: 700 }),
  );
  step(
    '27-accept-empty-list-reads-changed',
    'cut',
    accept('optimise', { refused_count: 1 }),
  );
  step('28-accept-guarded-write-misses', 'textual', accept('optimise'));
  step('29-accept-country-admin-refused', 'short', accept('optimise'), {
    scope: { kind: 'country', countryCodes: ['TH'] },
  });
  step('30-accept-region-admin-refused', 'short', accept('optimise'), {
    scope: { kind: 'region', regionIds: ['sea'] },
  });
  step('31-accept-viewer-refused', 'short', accept('optimise'), {
    role: 'viewer',
  });

  it('32-status-read-fails', async () => {
    await stateOf('short');
    const spy = jest
      .spyOn(adapter, 'listBaselines')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('32-status-read-fails', get(ROUTE));
    } finally {
      spy.mockRestore();
    }
  });

  it('33-preview-read-fails', async () => {
    await stateOf('short');
    const spy = jest
      .spyOn(adapter, 'readBaseline')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('33-preview-read-fails', preview('optimise'));
    } finally {
      spy.mockRestore();
    }
  });

  it('34-accept-read-fails', async () => {
    await stateOf('short');
    const spy = jest
      .spyOn(adapter, 'readBaseline')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('34-accept-read-fails', accept('optimise'));
    } finally {
      spy.mockRestore();
    }
  });

  it('35-accept-audit-refused-rolls-back', async () => {
    await stateOf('short');
    const spy = jest
      .spyOn(activityAdapter, 'insertRequiredChange')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('35-accept-audit-refused-rolls-back', accept('optimise'));
    } finally {
      spy.mockRestore();
    }
  });

  it('36-accept-baseline-write-refused', async () => {
    await stateOf('short');
    const spy = jest
      .spyOn(adapter, 'acceptRefusedList')
      .mockRejectedValueOnce(new Error('mongo down'));
    try {
      await replay('36-accept-baseline-write-refused', accept('optimise'));
    } finally {
      spy.mockRestore();
    }
  });

  // The DTO accepts a week date as ISO 8601; the service cannot read it.
  step(
    '37-accept-week-date-refused-at',
    'short',
    accept('optimise', { refused_at: '2026-W46-4' }),
  );

  step('38-accept-list-with-no-previous', 'first', accept('optimise'));
  step(
    '39-accept-reason-not-text',
    'short',
    accept('optimise', { reason: 12345678901 }),
  );

  // The baseline keeps the admin's id cut at 128 characters and the label
  // at 320 (the audit row keeps both whole). A new step goes at the END of
  // the file: the clock is a step's place in it.
  step('40-accept-long-admin-name', 'short', accept('optimise'), {
    sub: 'S'.repeat(200),
    username: 'N'.repeat(400),
  });
});
