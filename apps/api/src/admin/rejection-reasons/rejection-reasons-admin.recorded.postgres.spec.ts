import path from 'node:path';

import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { type Types } from 'mongoose';

import { AdminForwarderGuard } from 'src/auth/admin-forwarder.guard';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { WebMcpBudgetGuard } from 'src/auth/webmcp-budget.guard';
import { CountriesPort } from 'src/countries/countries.port';
import { PostgresCountriesAdapter } from 'src/countries/countries.postgres.adapter';
import { CountriesService } from 'src/countries/countries.service';
import { pgSql, pgTable } from 'src/data-access/postgres/pg-sql';
import { RejectionReasonPort } from 'src/involve/rejection-reason.port';
import { PostgresRejectionReasonAdapter } from 'src/involve/rejection-reason.postgres.adapter';
import { RejectionReasonService } from 'src/involve/rejection-reason.service';
import { RejectionReasonNoteMap } from 'src/involve/schemas/rejection-reason-note-map.schema';
import { UnmappedRejectionNote } from 'src/involve/schemas/unmapped-rejection-note.schema';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import {
  checkEveryStepReplayed,
  hexOf,
  installAdminF7AppGlobals,
  replayAdminF7Http,
  startAdminF7Pg,
  truncateAdminF7Tables,
  type AdminF7PgContext,
} from '../admin-f7-pg.kit';
import { AdminActivityPort } from '../activity/admin-activity.port';
import { PostgresAdminActivityAdapter } from '../activity/admin-activity.postgres.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { setStepClock } from '../brand-grouping/testing/recording-kit';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleRecord } from '../roles/admin-role.schema';
import { AdminRoleService } from '../roles/admin-role.service';
import { AdminRolesPort } from '../roles/admin-roles.port';
import { PostgresAdminRolesAdapter } from '../roles/admin-roles.postgres.adapter';
import { BUILT_IN_ADMIN_ROLES } from '../roles/built-in-admin-roles';
import { RolesGuard } from '../roles.guard';
import { AdminRegion } from '../scope/admin-region.schema';
import { SEA_ADMIN_REGION } from '../scope/admin-geo-scope';
import { AdminScopePort } from '../scope/admin-scope.port';
import { PostgresAdminScopeAdapter } from '../scope/admin-scope.postgres.adapter';
import { AdminScopeService } from '../scope/admin-scope.service';
import {
  SEEDED_AT,
  fixedId,
  lowId,
  withInstalled,
  type Install,
} from '../testing/admin-identity-recording';
import { AdminAccountsPort } from '../user-admin/admin-accounts.port';
import { PostgresAdminAccountsAdapter } from '../user-admin/admin-accounts.postgres.adapter';
import { UserAdmin } from '../user-admin/schemas/user-admin.schema';
import { RejectionReasonsAdminController } from './rejection-reasons-admin.controller';

const skipReason = postgresTestSkipReason();
const describePg = skipReason ? describe.skip : describe;

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();
const hoursBefore = (hours: number) =>
  new Date(SEEDED_AT.getTime() + (240 - hours) * 3_600_000);

function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: 'not-a-password-hash',
    role: 'viewer',
    session_version: 0,
    scope: { kind: 'hq' },
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

/** A stored row with `keys` left out (not `undefined`: the driver stores null). */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

const ADMINS: Row[] = [
  // The twin of admin 2, stored first, with a country scope.
  adminRow(1, {
    username: 'Synthetic Admin 2',
    email: 'admin-2-twin@example.invalid',
    scope: { kind: 'country', countryCodes: ['TH'] },
  }),
  adminRow(2),
  adminRow(3, { scope: { kind: 'country', countryCodes: ['TH'] } }),
  adminRow(10, {
    email: 'label-by-id@example.invalid',
    username: 'Label By Id',
  }),
  adminRow(11, {
    email: 'label-by-email@example.invalid',
    username: 'Label By Email',
  }),
  adminRow(12, {
    email: 'label-by-username@example.invalid',
    username: 'label_by_username',
  }),
  without(adminRow(13, { username: 'no_email_saver' }), 'email'),
  adminRow(14, { email: '   ', username: '  ' }),
  adminRow(15, {
    email: 'unrelated@example.invalid',
    username: 'unrelated_admin',
  }),
];

function regionRow(n: number, row: Row): Row {
  return {
    _id: fixedId(4, n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const REGIONS: Row[] = [
  regionRow(1, {
    slug: SEA_ADMIN_REGION.slug,
    label: SEA_ADMIN_REGION.label,
    countryCodes: [...SEA_ADMIN_REGION.countryCodes],
  }),
  regionRow(2, {
    slug: 'north',
    label: 'Synthetic North',
    countryCodes: ['TH'],
  }),
];

function roleRow(n: number, row: Row): Row {
  return {
    _id: fixedId(5, n),
    description: '',
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const ROLES: Row[] = [
  ...BUILT_IN_ADMIN_ROLES.map((role, index) =>
    roleRow(index + 1, {
      roleId: role.id,
      label: role.label,
      description: role.description,
      system: true,
      permissions: [...role.permissions],
    }),
  ),
  roleRow(20, {
    roleId: 'ops_lead',
    label: 'Synthetic Ops Lead',
    system: false,
    permissions: ['conversion:manage'],
  }),
  roleRow(21, {
    roleId: 'ops_viewer',
    label: 'Synthetic Ops Viewer',
    system: false,
    permissions: ['brands:manage'],
  }),
  roleRow(22, {
    roleId: 'ops_shadow',
    label: 'Synthetic System Shadow',
    system: true,
    permissions: ['conversion:manage'],
  }),
];

function noteRow(n: number, row: Row): Row {
  return {
    _id: fixedId(6, n),
    sample_note: `Synthetic note ${n}`,
    source: 'involve',
    sightings: 1,
    first_seen_at: hoursBefore(48),
    last_seen_at: hoursBefore(12),
    open: true,
    example_conversion_ids: [],
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const NOTES: Row[] = [
  noteRow(1, {
    note_key: 'partner says fraud',
    sample_note: 'Partner says fraud.',
    last_seen_at: hoursBefore(2),
    sightings: 3,
    example_conversion_ids: [1001, 'not a number', 1002],
  }),
  noteRow(2, {
    note_key: 'shop could not find order',
    sample_note: 'Shop could not find order',
    last_seen_at: hoursBefore(1),
    sightings: 'n/a',
  }),
  without(
    noteRow(3, {
      note_key: 'old note',
      sample_note: 'Old note',
      last_seen_at: hoursBefore(30),
    }),
    'source',
    'example_conversion_ids',
  ),
  // Closed and seen last: never on the open list.
  noteRow(4, {
    note_key: 'closed recently',
    open: false,
    last_seen_at: hoursBefore(0),
  }),
  // The list rows the saved types came from.
  noteRow(5, {
    note_key: 'item not eligible',
    sample_note: 'Item not eligible.',
    open: false,
    sightings: 4,
    last_seen_at: hoursBefore(10),
  }),
  without(
    noteRow(6, {
      note_key: 'customer cancelled',
      sample_note: '   ',
      open: false,
      sightings: '7',
      last_seen_at: hoursBefore(11),
    }),
    'source',
  ),
  noteRow(7, {
    note_key: 'duplicate order',
    sample_note: 'Duplicate order',
    source: 'optimise',
    sightings: 2,
    last_seen_at: hoursBefore(20),
  }),
  noteRow(8, {
    note_key: 'order was returned',
    sample_note: 'Order was returned.',
    last_seen_at: hoursBefore(25),
  }),
];

function savedRow(n: number, row: Row): Row {
  return {
    _id: fixedId(7, n),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const SAVED: Row[] = [
  savedRow(1, {
    note_key: 'item not eligible',
    type: 'item_no_earn',
    mapped_by: hex(10),
    mapped_at: hoursBefore(1),
  }),
  savedRow(2, {
    note_key: 'customer cancelled',
    type: 'cancelled_or_returned',
    mapped_by: 'label-by-email@example.invalid',
    mapped_at: hoursBefore(3),
  }),
  savedRow(3, {
    note_key: 'duplicate order',
    type: 'repeat',
    mapped_by: 'label_by_username',
    mapped_at: hoursBefore(2),
  }),
  savedRow(4, {
    note_key: 'legacy type',
    type: 'not_a_type_any_more',
    mapped_by: hex(10),
    mapped_at: hoursBefore(0.5),
  }),
  savedRow(5, {
    note_key: 'spaced saver',
    type: 'shop_decided',
    mapped_by: ' label-by-email@example.invalid ',
    mapped_at: hoursBefore(4),
  }),
  savedRow(6, {
    note_key: 'saver with no email',
    type: 'another_link',
    mapped_by: 'no_email_saver',
    mapped_at: hoursBefore(5),
  }),
  savedRow(7, {
    note_key: 'saver with blank texts',
    type: 'shop_cant_find',
    mapped_by: hex(14),
    mapped_at: hoursBefore(6),
  }),
  savedRow(8, {
    note_key: 'saved at as text',
    type: 'repeat',
    mapped_by: 'unknown_saver',
    mapped_at: '2099-10-01T00:00:00.000Z',
  }),
  savedRow(9, {
    note_key: 'saver left blank',
    type: 'repeat',
    mapped_by: '',
    mapped_at: hoursBefore(7),
  }),
  without(
    savedRow(10, {
      note_key: 'saver never stored',
      type: 'repeat',
      mapped_at: hoursBefore(8),
    }),
    'mapped_by',
  ),
];

/** Admin 2, an approver at head office, unless a step says otherwise. */
const caller: Row = {
  sub: hex(2),
  typ: 'admin_access',
  session_channel: 'web',
  email: 'admin-2@example.invalid',
  username: 'Synthetic Admin 2',
  role: 'approver',
  session_version: 0,
  scope: { kind: 'hq' },
};

const COUNTRY_SCOPE = { kind: 'country', countryCodes: ['TH'] };

const list = (route: 'unmapped' | 'mapped', query = ''): RecordedRequest => ({
  method: 'GET',
  path: `/admin/rejection-reasons/${route}${query}`,
});

const map = (body: Row): RecordedRequest => ({
  method: 'POST',
  path: '/admin/rejection-reasons/map',
  body,
});

describePg(
  'the rejection-reason routes, recorded on real Postgres (#6424)',
  () => {
    jest.setTimeout(120_000);
    let ctx: AdminF7PgContext;
    let appInstance: INestApplication;
    let rejectionAdapter: PostgresRejectionReasonAdapter;
    let activityAdapter: PostgresAdminActivityAdapter;
    let scopeAdapter: PostgresAdminScopeAdapter;
    let accountsAdapter: PostgresAdminAccountsAdapter;
    const replayed = new Set<string>();
    const dir = path.join(
      __dirname,
      '../../test-support/recorded/admin-rejection-reasons',
    );
    const STEP_BASE = new Date('2099-11-15T05:00:00.000Z');
    let activeCaller: Row = { ...caller };

    const collectionOf = (model: string): string => {
      if (model === UserAdmin.name) return 'user_admins';
      if (model === UnmappedRejectionNote.name)
        return 'unmapped_rejection_notes';
      if (model === RejectionReasonNoteMap.name)
        return 'rejection_reason_note_maps';
      if (model === AdminRegion.name) return 'admin_regions';
      if (model === AdminRoleRecord.name) return 'admin_roles';
      return model;
    };

    const toDateOrNull = (v: unknown): Date | null => {
      if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
      if (typeof v === 'string') {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? null : d;
      }
      return null;
    };

    async function seedTables(worldData: Record<string, Row[]>): Promise<void> {
      await truncateAdminF7Tables(ctx, [
        'user_admins',
        'unmapped_rejection_notes',
        'rejection_reason_note_maps',
        'admin_regions',
        'admin_roles',
        'admin_activity_events',
      ]);

      const admins = worldData.user_admins ?? ADMINS;
      for (const r of admins) {
        const scope = (r.scope as
          | { kind?: string; countryCodes?: string[]; regionIds?: string[] }
          | undefined) ?? { kind: 'hq' };
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('user_admins', ctx.schema)} (
            id, username, password, email,
            session_version, session_version_stored_null,
            role, role_stored_null,
            scope_kind, scope_region_ids, scope_country_codes,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${(r.username as string | undefined) ?? null},
            ${String(r.password ?? 'not-a-password-hash')},
            ${(r.email as string | undefined) ?? null},
            ${Number(r.session_version ?? 0)},
            ${null},
            ${(r.role as string | undefined) ?? null},
            ${null},
            ${scope.kind ?? 'hq'},
            ${scope.regionIds ?? []}::text[],
            ${scope.countryCodes ?? []}::text[],
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }

      const regions = worldData.admin_regions ?? REGIONS;
      for (const r of regions) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('admin_regions', ctx.schema)} (
            id, slug, label, country_codes, created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.slug)},
            ${String(r.label)},
            ${(r.countryCodes as string[] | undefined) ?? []}::text[],
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }

      const roles = worldData.admin_roles ?? ROLES;
      for (const r of roles) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('admin_roles', ctx.schema)} (
            id, role_id, label, description, system, permissions,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.roleId)},
            ${String(r.label)},
            ${String(r.description ?? '')},
            ${Boolean(r.system)},
            ${(r.permissions as string[] | undefined) ?? []}::text[],
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }

      const notes = worldData.unmapped_rejection_notes ?? NOTES;
      for (const r of notes) {
        const sightingsNum =
          typeof r.sightings === 'number'
            ? r.sightings
            : typeof r.sightings === 'string' && /^\d+$/.test(r.sightings)
              ? Number(r.sightings)
              : 0;
        const exampleIds = Array.isArray(r.example_conversion_ids)
          ? r.example_conversion_ids
              .filter(
                (v): v is number =>
                  typeof v === 'number' && Number.isSafeInteger(v),
              )
              .map(String)
          : [];
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('unmapped_rejection_notes', ctx.schema)} (
            id, note_key, sample_note, source, sightings,
            first_seen_at, last_seen_at, open, example_conversion_ids,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.note_key)},
            ${(r.sample_note as string | undefined) ?? ''},
            ${(r.source as string | undefined) ?? 'involve'},
            ${sightingsNum},
            ${toDateOrNull(r.first_seen_at) ?? SEEDED_AT},
            ${toDateOrNull(r.last_seen_at) ?? SEEDED_AT},
            ${r.open !== false},
            ${exampleIds}::bigint[],
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }

      const saved = worldData.rejection_reason_note_maps ?? SAVED;
      for (const r of saved) {
        await ctx.db.execute(
          pgSql`INSERT INTO ${pgTable('rejection_reason_note_maps', ctx.schema)} (
            id, note_key, type, mapped_by, mapped_at,
            created_at, updated_at
          ) VALUES (
            ${hexOf(r._id as Types.ObjectId | string)},
            ${String(r.note_key)},
            ${String(r.type)},
            ${(r.mapped_by as string | undefined) ?? ''},
            ${toDateOrNull(r.mapped_at) ?? SEEDED_AT},
            ${toDateOrNull(r.createdAt) ?? SEEDED_AT},
            ${toDateOrNull(r.updatedAt) ?? SEEDED_AT}
          )`,
        );
      }
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: STEP_BASE,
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
      ctx = await startAdminF7Pg('admin_rejection_reasons');
      rejectionAdapter = new PostgresRejectionReasonAdapter(
        ctx.pool,
        ctx.schema,
      );
      activityAdapter = new PostgresAdminActivityAdapter(ctx.pool, ctx.schema);
      scopeAdapter = new PostgresAdminScopeAdapter(ctx.pool, ctx.schema);
      accountsAdapter = new PostgresAdminAccountsAdapter(ctx.pool, ctx.schema);

      const moduleRef = await Test.createTestingModule({
        controllers: [RejectionReasonsAdminController],
        providers: [
          RejectionReasonService,
          { provide: RejectionReasonPort, useValue: rejectionAdapter },
          AdminActivityService,
          { provide: AdminActivityPort, useValue: activityAdapter },
          AdminScopeService,
          { provide: AdminScopePort, useValue: scopeAdapter },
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
          { provide: AdminAccountsPort, useValue: accountsAdapter },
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
            context.switchToHttp().getRequest().user = activeCaller;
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

      appInstance = moduleRef.createNestApplication();
      installAdminF7AppGlobals(appInstance);
      await appInstance.init();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        checkEveryStepReplayed(replayed, dir);
      } finally {
        await appInstance?.close();
        await ctx?.close();
      }
    });

    const failPort =
      (target: () => object, method: string): Install =>
      () => {
        const spy = jest
          .spyOn(
            target() as Record<string, (...a: unknown[]) => Promise<unknown>>,
            method,
          )
          .mockRejectedValueOnce(new Error('mongo down'));
        return () => spy.mockRestore();
      };

    const app = {
      failOn: (model: { name: string }, method: string): Install => {
        if (model === UnmappedRejectionNote && method === 'find') {
          return () => {
            const s1 = jest
              .spyOn(rejectionAdapter, 'listOpenUnmapped')
              .mockRejectedValueOnce(new Error('mongo down'));
            const s2 = jest
              .spyOn(rejectionAdapter, 'findUnmappedSummaries')
              .mockRejectedValueOnce(new Error('mongo down'));
            return () => {
              s1.mockRestore();
              s2.mockRestore();
            };
          };
        }
        if (model === UnmappedRejectionNote && method === 'updateMany') {
          return failPort(() => rejectionAdapter, 'closeUnmappedForNote');
        }
        if (model === RejectionReasonNoteMap && method === 'find') {
          return failPort(() => rejectionAdapter, 'listSavedMappings');
        }
        if (model === RejectionReasonNoteMap && method === 'findOneAndUpdate') {
          return failPort(() => rejectionAdapter, 'upsertMapping');
        }
        if (model === AdminRegion && method === 'find') {
          return failPort(() => scopeAdapter, 'listRegions');
        }
        if (model === UserAdmin && method === 'findById') {
          return failPort(() => scopeAdapter, 'findStoredAdmin');
        }
        if (model === UserAdmin && method === 'find') {
          return failPort(() => accountsAdapter, 'findAdminLabels');
        }
        throw new Error(`Unsupported failOn(${model.name}, ${method})`);
      },
      step: (
        name: string,
        req: RecordedRequest,
        opts: {
          as?: Record<string, unknown>;
          world?: (col: (model: string) => string) => Record<string, Row[]>;
          around?: (go: () => Promise<void>) => Promise<void>;
        } = {},
      ) =>
        it(name, async () => {
          setStepClock(name, STEP_BASE);
          activeCaller = { ...caller, ...(opts.as ?? {}) };
          await seedTables(opts.world ? opts.world(collectionOf) : {});
          const go = () =>
            replayAdminF7Http(appInstance, dir, name, req, replayed, {
              ignoreEtag: true,
              ignoreVersionKey: true,
            });
          await (opts.around ? opts.around(go) : go());
        }),
    };

    /** The nth audit append rejects, as a store that is down does. */
    const auditWriteFails: Install = () => {
      const spy = jest
        .spyOn(activityAdapter, 'insertChange')
        .mockRejectedValueOnce(new Error('mongo down'));
      return () => spy.mockRestore();
    };

    describe('GET unmapped: the limit and the open notes', () => {
      app.step(
        '100-head-office-lists-the-open-notes-newest-first',
        list('unmapped'),
      );
      app.step(
        '101-a-limit-of-two-keeps-the-two-newest',
        list('unmapped', '?limit=2'),
      );
      app.step(
        '102-a-limit-of-zero-is-raised-to-one',
        list('unmapped', '?limit=0'),
      );
      app.step(
        '103-a-negative-limit-is-raised-to-one',
        list('unmapped', '?limit=-5'),
      );
      app.step(
        '104-a-limit-over-five-hundred-is-capped',
        list('unmapped', '?limit=501'),
      );
      app.step(
        '105-a-limit-that-is-not-a-number-falls-back-to-a-hundred',
        list('unmapped', '?limit=many'),
      );
      app.step(
        '106-a-fractional-limit-keeps-its-whole-part',
        list('unmapped', '?limit=2.9'),
      );
      app.step('107-no-open-notes-is-an-empty-list', list('unmapped'), {
        world: (collectionOf) => ({
          [collectionOf(UnmappedRejectionNote.name)]: NOTES.filter(
            (row) => row.open === false,
          ),
        }),
      });
      app.step('108-the-open-note-read-fails', list('unmapped'), {
        around: withInstalled(app.failOn(UnmappedRejectionNote, 'find')),
      });
    });

    describe('GET unmapped: head office only', () => {
      app.step('110-a-country-admin-is-refused', list('unmapped'), {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('111-a-region-admin-is-refused', list('unmapped'), {
        as: { scope: { kind: 'region', regionIds: ['north'] } },
      });
      app.step(
        '112-an-unknown-scope-kind-reads-as-head-office',
        list('unmapped'),
        { as: { scope: { kind: 'planet' } } },
      );
      app.step(
        '113-claims-with-no-scope-read-the-stored-admin',
        list('unmapped'),
        { as: { scope: undefined } },
      );
      app.step('114-a-stored-country-admin-is-refused', list('unmapped'), {
        as: { scope: undefined, sub: hex(3) },
      });
      app.step(
        '115-an-unknown-stored-admin-below-every-id-reads-as-head-office',
        list('unmapped'),
        { as: { scope: undefined, sub: lowId(1).toHexString() } },
      );
      app.step(
        '116-claims-with-no-scope-and-no-subject-read-as-head-office',
        list('unmapped'),
        { as: { scope: undefined, sub: undefined } },
      );
      app.step(
        '117-a-custom-role-is-refused-on-a-viewer-route',
        list('unmapped'),
        { as: { role: 'ops_lead' } },
      );
      app.step('118-the-region-read-fails', list('unmapped'), {
        around: withInstalled(app.failOn(AdminRegion, 'find')),
      });
      app.step('119-the-stored-admin-read-fails', list('unmapped'), {
        as: { scope: undefined },
        around: withInstalled(app.failOn(UserAdmin, 'findById')),
      });
    });

    describe('GET mapped', () => {
      app.step(
        '200-head-office-lists-the-saved-types-with-each-saver-label',
        list('mapped'),
      );
      app.step(
        '201-a-limit-of-two-keeps-the-two-newest-saves',
        list('mapped', '?limit=2'),
      );
      app.step(
        '202-savers-with-no-id-are-read-by-email-and-username-only',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(RejectionReasonNoteMap.name)]: SAVED.filter(
              (row) =>
                typeof row.mapped_by === 'string' &&
                !/^[0-9a-f]{24}$/.test(row.mapped_by.trim()),
            ),
          }),
        },
      );
      app.step('203-no-saved-types-skips-the-other-two-reads', list('mapped'), {
        world: (collectionOf) => ({
          [collectionOf(RejectionReasonNoteMap.name)]: [],
        }),
      });
      app.step('204-a-country-admin-is-refused', list('mapped'), {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('205-the-saved-type-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(RejectionReasonNoteMap, 'find')),
      });
      app.step('206-the-list-row-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(UnmappedRejectionNote, 'find')),
      });
      app.step('207-the-saver-label-read-fails', list('mapped'), {
        around: withInstalled(app.failOn(UserAdmin, 'find')),
      });
      app.step(
        '208-a-saver-with-an-email-and-no-username-is-labelled-by-email',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(UserAdmin.name)]: [
              ...ADMINS,
              without(
                adminRow(16, {
                  email: 'label-without-username@example.invalid',
                }),
                'username',
              ),
            ],
            [collectionOf(RejectionReasonNoteMap.name)]: [
              savedRow(11, {
                note_key: 'saver with no username',
                type: 'repeat',
                mapped_by: 'label-without-username@example.invalid',
                mapped_at: hoursBefore(1),
              }),
            ],
          }),
        },
      );
      app.step(
        '209-a-list-row-with-no-sample-and-no-count-reads-as-null-and-zero',
        list('mapped'),
        {
          world: (collectionOf) => ({
            [collectionOf(UnmappedRejectionNote.name)]: [
              without(
                noteRow(9, {
                  note_key: 'bare list row',
                  open: false,
                  sightings: 'n/a',
                }),
                'sample_note',
              ),
            ],
            [collectionOf(RejectionReasonNoteMap.name)]: [
              savedRow(12, {
                note_key: 'bare list row',
                type: 'repeat',
                mapped_by: hex(2),
                mapped_at: hoursBefore(1),
              }),
            ],
          }),
        },
      );
    });

    describe('POST map: the save', () => {
      app.step(
        '300-an-approver-saves-a-type-for-a-new-note',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
      );
      app.step(
        '301-changing-a-saved-type-answers-the-previous-type',
        map({ note: 'Item not eligible', type: 'shop_decided' }),
      );
      app.step(
        '302-a-previous-type-that-is-no-longer-valid-answers-null',
        map({ note: 'legacy type', type: 'repeat' }),
      );
      app.step(
        '303-a-multi-line-note-is-keyed-by-its-first-line',
        map({ note: 'Duplicate   ORDER...\nsecond line', type: 'repeat' }),
      );
      app.step(
        '304-a-note-of-only-spaces-is-refused',
        map({ note: '   ', type: 'repeat' }),
      );
      app.step(
        '305-a-note-of-only-dots-is-refused',
        map({ note: '...', type: 'repeat' }),
      );
      app.step(
        '306-an-empty-note-is-refused-by-the-pipe',
        map({ note: '', type: 'repeat' }),
      );
      app.step(
        '307-an-unknown-type-is-refused-by-the-pipe',
        map({ note: 'Partner says fraud', type: 'made_up_type' }),
      );
      app.step(
        '308-a-note-over-a-thousand-characters-is-refused-by-the-pipe',
        map({ note: 'n'.repeat(1001), type: 'repeat' }),
      );
      app.step(
        '309-a-body-with-an-unknown-field-is-refused-by-the-pipe',
        map({ note: 'Partner says fraud', type: 'repeat', open: true }),
      );
      app.step(
        '310-the-saved-type-write-fails',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        {
          around: withInstalled(
            app.failOn(RejectionReasonNoteMap, 'findOneAndUpdate'),
          ),
        },
      );
      app.step(
        '311-the-list-row-write-fails-after-the-save',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        {
          around: withInstalled(
            app.failOn(UnmappedRejectionNote, 'updateMany'),
          ),
        },
      );
      app.step(
        '312-the-audit-row-write-fails-after-both-writes',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        { around: withInstalled(auditWriteFails) },
      );
      app.step(
        '313-an-actor-with-no-username-is-labelled-by-email',
        map({ note: 'Order Was Returned.', type: 'cancelled_or_returned' }),
        { as: { username: undefined } },
      );
    });

    describe('POST map: who may save', () => {
      const save = map({ note: 'Partner says fraud', type: 'shop_decided' });
      app.step('320-a-viewer-is-refused', save, { as: { role: 'viewer' } });
      app.step('321-a-support-admin-is-refused', save, {
        as: { role: 'support' },
      });
      app.step('322-a-superadmin-may-save', save, {
        as: { role: 'superadmin' },
      });
      app.step('323-the-admin-page-admin-role-may-save', save, {
        as: { role: 'admin' },
      });
      app.step('324-the-accountant-is-refused', save, {
        as: { role: 'accountant' },
      });
      app.step(
        '325-a-custom-role-with-the-permission-in-its-claims-may-save',
        save,
        { as: { role: 'ops_unlisted', permissions: ['conversion:manage'] } },
      );
      app.step('326-claims-without-the-permission-narrow-a-custom-role', save, {
        as: { role: 'ops_lead', permissions: ['brands:manage'] },
      });
      app.step(
        '327-a-custom-role-with-the-permission-in-the-catalog-may-save',
        save,
        { as: { role: 'ops_lead' } },
      );
      app.step(
        '328-an-empty-claims-permission-list-falls-back-to-the-catalog',
        save,
        { as: { role: 'ops_lead', permissions: [] } },
      );
      app.step(
        '329-a-custom-role-whose-catalog-lacks-the-permission-is-refused',
        save,
        { as: { role: 'ops_viewer' } },
      );
      app.step('330-a-system-row-with-a-custom-id-grants-nothing', save, {
        as: { role: 'ops_shadow' },
      });
      app.step('331-a-custom-role-missing-from-the-catalog-is-refused', save, {
        as: { role: 'ops_unlisted' },
      });
      app.step('332-a-country-admin-is-refused', save, {
        as: { scope: COUNTRY_SCOPE },
      });
      app.step('333-claims-with-no-subject-are-refused', save, {
        as: { sub: undefined },
      });
      app.step(
        '334-a-claims-permission-list-with-no-text-falls-back-to-the-catalog',
        save,
        { as: { role: 'ops_lead', permissions: [7] } },
      );
    });
  },
);
