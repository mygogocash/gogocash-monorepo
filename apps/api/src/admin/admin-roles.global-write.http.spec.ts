import 'reflect-metadata';
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ADMIN_V2_CUSTOM_ROLE_PERMISSIONS } from '@gogocash/contracts';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { AdminActivityService } from './activity/admin-activity.service';
import { AdminController } from './admin.controller';
import { AdminInviteService } from './admin-invite.service';
import { AdminService } from './admin.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { AdminRoleService } from './roles/admin-role.service';
import { MongoAdminRolesAdapter } from './roles/admin-roles.mongo.adapter';
import { HQ_ACCESS, type AdminGeoAccess } from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import { AdminSessionService } from './session/admin-session.service';
import { UserAdminService } from './user-admin/user-admin-service';

/*
 * #5862 R-M2: the custom role catalog decides what admins in every country
 * may do, so POST, PUT and DELETE /admin/roles are head office's, like the
 * other settings that apply to every country (`requireGlobalSettingWrite`):
 * a country-scoped Super Admin and a region lead get 403
 * GLOBAL_SETTING_COUNTRY_SCOPED and nothing is written or recorded. Each
 * change and its Platform activity row are one transaction, so a lost
 * activity row leaves the catalog as it was. GET /admin/roles is unchanged.
 *
 * The real route table, the real global ValidationPipe, the real
 * SanitisedExceptionFilter and the real AdminRoleService, over a stand-in
 * role collection that reads like Mongo: a write made through the open
 * transaction's session lands only when the transaction commits, and a write
 * made without it lands at once. Who may reach the routes is pinned in
 * admin-rbac-guards.spec.ts; the guards here are stand-ins.
 */

const PERMISSION = ADMIN_V2_CUSTOM_ROLE_PERMISSIONS[0];
const SEA_REGION: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['sea'] },
  countrySet: ['TH', 'VN'],
};
const VN_ONLY: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};
const ACCESS_BY_ADMIN: Record<string, AdminGeoAccess> = {
  'hq-admin': HQ_ACCESS,
  'sea-admin': SEA_REGION,
  'vn-admin': VN_ONLY,
};
const REFUSAL = {
  statusCode: 403,
  code: 'GLOBAL_SETTING_COUNTRY_SCOPED',
  message:
    'This setting applies to every country, so only head office can change it. Nothing was saved.',
};

type Row = {
  roleId: string;
  label: string;
  description?: string;
  system: boolean;
  permissions: string[];
};

const SEED: Row = {
  roleId: 'ops_lead',
  label: 'Ops Lead',
  description: 'Country ops',
  system: false,
  permissions: [PERMISSION],
};

type Route = {
  name: string;
  action: string;
  send: (admin: string) => request.Test;
  /** What the custom catalog holds once head office's change committed. */
  after: Row[];
};

describe('POST, PUT and DELETE /admin/roles are head office only, and each change commits with its activity row (#5862 R-M2)', () => {
  let app: INestApplication;
  /** The catalog as committed. */
  let committed: Map<string, Row>;
  /** The open transaction's copy, or null outside one. */
  let staged: Map<string, Row> | null = null;

  const copy = (rows: Map<string, Row>) =>
    new Map(
      [...rows].map(([id, row]) => [
        id,
        { ...row, permissions: [...row.permissions] },
      ]),
    );
  const session = {
    withTransaction: jest.fn(async (work: () => Promise<unknown>) => {
      staged = copy(committed);
      try {
        await work();
        committed = staged;
      } finally {
        staged = null;
      }
    }),
    endSession: jest.fn(async () => undefined),
  };
  const startSession = jest.fn(async () => session);
  /** Through the open transaction's session: its copy; otherwise what is committed. */
  const rowsFor = (options?: { session?: unknown }) =>
    options?.session === session && staged ? staged : committed;
  const matches = (row: Row, filter: Partial<Row>) =>
    Object.entries(filter).every(
      ([key, value]) => row[key as keyof Row] === value,
    );

  /** A Mongoose query stand-in: chainable, and resolved by exec. */
  const chain = <T>(read: () => T) => {
    const q = {
      sort: () => q,
      select: () => q,
      lean: () => q,
      session: () => q,
      exec: async () => read(),
    };
    return q;
  };
  const roleModel = {
    // onModuleInit seeds the built-in roles.
    updateOne: jest.fn(() => ({ exec: async () => ({}) })),
    find: jest.fn(() => chain(() => [...committed.values()])),
    findOne: jest.fn((filter: Partial<Row>) =>
      chain(
        () =>
          [...committed.values()].find((row) => matches(row, filter)) ?? null,
      ),
    ),
    exists: jest.fn(async (filter: Partial<Row>) =>
      [...committed.values()].some((row) => matches(row, filter))
        ? { _id: 'x' }
        : null,
    ),
    create: jest.fn(
      async (docs: Row | Row[], options?: { session?: unknown }) => {
        const rows = rowsFor(options);
        for (const doc of Array.isArray(docs) ? docs : [docs]) {
          rows.set(doc.roleId, { ...doc, permissions: [...doc.permissions] });
        }
        return docs;
      },
    ),
    findOneAndUpdate: jest.fn(
      (
        filter: Partial<Row>,
        update: { $set: Partial<Row> },
        options?: { session?: unknown },
      ) =>
        chain(() => {
          const rows = rowsFor(options);
          const row = [...rows.values()].find((r) => matches(r, filter));
          if (!row) return null;
          const next = { ...row, ...update.$set };
          rows.set(row.roleId, next);
          return next;
        }),
    ),
    deleteOne: jest.fn(
      (filter: Partial<Row>, options?: { session?: unknown }) => ({
        exec: async () => {
          const rows = rowsFor(options);
          const row = [...rows.values()].find((r) => matches(r, filter));
          if (row) rows.delete(row.roleId);
          return { deletedCount: row ? 1 : 0 };
        },
      }),
    ),
  };
  // No admin holds a custom role, so delete is not refused as in use.
  const userAdminModel = { aggregate: jest.fn(async () => []) };
  const roles = new AdminRoleService(
    new MongoAdminRolesAdapter(roleModel as never, userAdminModel as never),
    new MongoTransactionAdapter({ startSession } as never),
  );
  let recordedSessions: unknown[] = [];
  const appendRequired = jest.fn(
    async (_entry: { action: string }, tx: TransactionToken | null) => {
      recordedSessions.push(tx ? mongoSessionOf(tx) : null);
    },
  );
  const append = jest.fn(async (_entry: { action: string }) => undefined);
  const scope = {
    resolveFromRequest: jest.fn(
      async (req: { user?: { sub?: string } }) =>
        ACCESS_BY_ADMIN[req.user?.sub ?? ''] ?? HQ_ACCESS,
    ),
  };

  /** The custom roles as committed, in id order. */
  const catalog = () =>
    [...committed.values()]
      .filter((row) => !row.system)
      .sort((a, b) => (a.roleId < b.roleId ? -1 : 1));

  beforeAll(async () => {
    // The admin named in the test header signs in as a Super Admin.
    const signedIn = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string | undefined>;
          user?: unknown;
        }>();
        req.user = {
          sub: req.headers['x-test-admin'],
          username: `${req.headers['x-test-admin']}@gogocash.co`,
          role: 'superadmin',
        };
        return true;
      },
    };
    const passThrough = { canActivate: () => true };
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        { provide: AdminService, useValue: {} },
        { provide: UserAdminService, useValue: {} },
        { provide: AdminInviteService, useValue: {} },
        { provide: ClosedBetaInviteService, useValue: {} },
        { provide: AdminSessionService, useValue: {} },
        { provide: AdminScopeService, useValue: scope },
        { provide: AdminMyCashbackClaimService, useValue: {} },
        {
          provide: AdminActivityService,
          useValue: { append, appendRequiredInTx: appendRequired },
        },
        { provide: AdminRoleService, useValue: roles },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(signedIn)
      .overrideGuard(RolesGuard)
      .useValue(passThrough)
      .overrideGuard(RateLimitGuard)
      .useValue(passThrough)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalFilters(new SanitisedExceptionFilter());
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    recordedSessions = [];
    committed = new Map([[SEED.roleId, { ...SEED }]]);
    staged = null;
  });

  const ROUTES: Route[] = [
    {
      name: 'POST /admin/roles',
      action: 'admin_role.created',
      send: (admin) =>
        request(app.getHttpServer())
          .post('/admin/roles')
          .set('x-test-admin', admin)
          .send({ label: 'QA Lead', permissions: [PERMISSION] }),
      after: [
        { ...SEED },
        {
          roleId: 'qa_lead',
          label: 'QA Lead',
          description: '',
          system: false,
          permissions: [PERMISSION],
        },
      ],
    },
    {
      name: 'PUT /admin/roles/:id',
      action: 'admin_role.updated',
      send: (admin) =>
        request(app.getHttpServer())
          .put('/admin/roles/ops_lead')
          .set('x-test-admin', admin)
          .send({ label: 'Ops Head' }),
      after: [{ ...SEED, label: 'Ops Head' }],
    },
    {
      name: 'DELETE /admin/roles/:id',
      action: 'admin_role.deleted',
      send: (admin) =>
        request(app.getHttpServer())
          .delete('/admin/roles/ops_lead')
          .set('x-test-admin', admin),
      after: [],
    },
  ];

  it.each(ROUTES.map((route) => [route.name, route] as const))(
    'given head office > then %s saves, and its activity row is written in the same transaction',
    async (_name, route) => {
      const response = await route.send('hq-admin');

      expect([200, 201]).toContain(response.status);
      expect(catalog()).toEqual(route.after);
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledTimes(1);
      expect(appendRequired.mock.calls[0][0]).toMatchObject({
        actor_id: 'hq-admin',
        action: route.action,
        entity_type: 'admin_role',
      });
      expect(recordedSessions).toEqual([session]);
      expect(append).not.toHaveBeenCalled();
    },
  );

  it.each(
    ROUTES.flatMap((route) => [
      ['country-scoped', 'vn-admin', route.name, route] as const,
      ['region lead', 'sea-admin', route.name, route] as const,
    ]),
  )(
    'given a %s Super Admin (%s) > then %s is refused with GLOBAL_SETTING_COUNTRY_SCOPED, and nothing is written or recorded',
    async (_kind, admin, _name, route) => {
      const response = await route.send(admin);

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject(REFUSAL);
      expect(catalog()).toEqual([SEED]);
      expect(startSession).not.toHaveBeenCalled();
      expect(roleModel.create).not.toHaveBeenCalled();
      expect(roleModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(roleModel.deleteOne).not.toHaveBeenCalled();
      expect(appendRequired).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
    },
  );

  it.each(ROUTES.map((route) => [route.name, route] as const))(
    'given head office and an activity write that fails > then %s answers 500 and the catalog is unchanged',
    async (_name, route) => {
      appendRequired.mockRejectedValueOnce(new Error('activity write failed'));
      append.mockRejectedValueOnce(new Error('activity write failed'));

      const response = await route.send('hq-admin');

      expect(response.status).toBe(500);
      expect(catalog()).toEqual([SEED]);
    },
  );

  it('given a country-scoped admin > then GET /admin/roles still lists the catalog', async () => {
    const response = await request(app.getHttpServer())
      .get('/admin/roles')
      .set('x-test-admin', 'vn-admin');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'ops_lead', label: 'Ops Lead' }),
      ]),
    );
    expect(startSession).not.toHaveBeenCalled();
  });
});
