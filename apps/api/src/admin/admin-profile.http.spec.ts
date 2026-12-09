import 'reflect-metadata';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { createConnection, Types } from 'mongoose';
import request from 'supertest';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { SanitisedExceptionFilter } from 'src/common/sanitised-exception.filter';
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from 'src/common/validation-pipe.options';

import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminInviteService } from './admin-invite.service';
import { ClosedBetaInviteService } from './closed-beta-invite.service';
import { AdminActivityService } from './activity/admin-activity.service';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { AdminMyCashbackClaimService } from './mycashback-claim/admin-mycashback-claim.service';
import { RolesGuard } from './roles.guard';
import { AdminRoleService } from './roles/admin-role.service';
import { permissionsForAdminRole } from './roles/built-in-admin-roles';
import { SEA_ADMIN_REGION } from './scope/admin-geo-scope';
import { AdminScopeService } from './scope/admin-scope.service';
import { MongoAdminScopeAdapter } from './scope/admin-scope.mongo.adapter';
import { AdminSessionService } from './session/admin-session.service';
import {
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';
import { UserAdminService } from './user-admin/user-admin-service';
import { MongoAdminAccountsAdapter } from './user-admin/admin-accounts.mongo.adapter';

/*
 * #5112: GET /admin/profile over HTTP, through the real AdminController,
 * UserAdminService and AdminScopeService, so the body is what Express sends.
 * The UserAdmin model answers as Mongoose does at runtime: exec() resolves a
 * real hydrated document (its fields are prototype getters, not own
 * properties), lean() resolves the stored row, and the password comes back
 * only for '+password' because the schema marks it select: false. Who may
 * call the route is pinned in admin-rbac-guards.spec.ts; the guards here are
 * stand-ins that attach the token claims.
 */

const ADMIN_ID = '6600000000000000000005b1';
const LEGACY_ID = '6600000000000000000005b2';
const STORED_HASH = 'stored-hash-never-sent';

// This admin as Mongo stores them after a superadmin renamed them, promoted
// them to approver and moved them to TH. TOKEN predates all three, so an
// answer built from the token would show the old values.
const STORED = {
  _id: new Types.ObjectId(ADMIN_ID),
  username: 'Somchai Ops',
  email: 'somchai.ops@gogocash.co',
  password: STORED_HASH,
  role: 'approver',
  session_version: 4,
  scope: { kind: 'country', countryCodes: ['TH'] },
  createdAt: new Date('2026-09-01T03:00:00.000Z'),
  updatedAt: new Date('2026-10-20T03:00:00.000Z'),
  __v: 0,
};

// A row stored before role, session_version and scope existed.
const LEGACY = {
  _id: new Types.ObjectId(LEGACY_ID),
  username: 'Legacy Ops',
  email: 'legacy.ops@gogocash.co',
  password: STORED_HASH,
  createdAt: new Date('2025-01-10T03:00:00.000Z'),
  updatedAt: new Date('2025-01-10T03:00:00.000Z'),
  __v: 0,
};

const TOKEN = {
  sub: ADMIN_ID,
  email: 'somchai.ops@gogocash.co',
  username: 'Old Name',
  role: 'viewer',
  scope: { kind: 'hq' },
};

// A real model on a connection that never opens: hydrate() builds the
// documents findById().exec() resolves (the #3129 pattern in
// admin.service.spec.ts).
const UserAdminDocuments = createConnection().model(
  UserAdmin.name,
  UserAdminSchema,
);

type StoredRow = { _id: Types.ObjectId } & Record<string, unknown>;
type UserAdminQuery = { select: jest.Mock; lean: jest.Mock; exec: jest.Mock };

function makeUserAdminModel(rows: StoredRow[]) {
  const queries: UserAdminQuery[] = [];
  const findById = jest.fn((id: unknown) => {
    const row = rows.find((stored) => String(stored._id) === String(id));
    let projection: unknown;
    let lean = false;
    const query: UserAdminQuery = {
      select: jest.fn((value: unknown) => {
        projection = value;
        return query;
      }),
      lean: jest.fn(() => {
        lean = true;
        return query;
      }),
      exec: jest.fn(async () => {
        if (!row) return null;
        const { password, ...visible } = row;
        const found =
          projection === '+password' ? { ...visible, password } : visible;
        return lean ? found : UserAdminDocuments.hydrate(found);
      }),
    };
    queries.push(query);
    return query;
  });
  return { findById, queries };
}

// AdminScopeService seeds the SEA region on init (Nest runs onModuleInit on
// this instance) and lists the regions on every presentUser call.
const regionModel = {
  updateOne: jest.fn(() => ({ exec: jest.fn(async () => ({})) })),
  find: jest.fn(() => ({
    sort: jest.fn(() => ({
      lean: jest.fn(() => ({
        exec: jest.fn(async () => [SEA_ADMIN_REGION]),
      })),
    })),
  })),
};

// Answers by the role it is asked about, as AdminRoleService does for a
// built-in role that has no custom catalog row.
const roles = {
  permissionsForRole: jest.fn(async (role: string | null | undefined) =>
    permissionsForAdminRole(role),
  ),
};

describe('GET /admin/profile over HTTP (#5112)', () => {
  let app: INestApplication;
  let token: Record<string, unknown> = TOKEN;
  const model = makeUserAdminModel([STORED, LEGACY]);

  const asToken = {
    canActivate: (context: {
      switchToHttp(): { getRequest(): Record<string, unknown> };
    }) => {
      context.switchToHttp().getRequest().user = { ...token };
      return true;
    },
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AdminController],
      providers: [
        Reflector,
        { provide: AdminService, useValue: {} },
        { provide: AdminInviteService, useValue: {} },
        { provide: ClosedBetaInviteService, useValue: {} },
        { provide: AdminSessionService, useValue: {} },
        { provide: AdminMyCashbackClaimService, useValue: {} },
        { provide: AdminActivityService, useValue: {} },
        {
          provide: UserAdminService,
          useValue: new UserAdminService(
            new MongoAdminAccountsAdapter(model as never),
            {} as never,
            {} as never,
          ),
        },
        {
          provide: AdminScopeService,
          useValue: new AdminScopeService(
            new MongoAdminScopeAdapter(regionModel as never, model as never),
          ),
        },
        { provide: AdminRoleService, useValue: roles },
      ],
    })
      .overrideGuard(AuthAdminGuard)
      .useValue(asToken)
      .overrideGuard(RolesGuard)
      .useValue(asToken)
      .overrideGuard(RateLimitGuard)
      .useValue(asToken)
      .compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS));
    app.useGlobalFilters(new SanitisedExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    model.queries.length = 0;
    token = TOKEN;
  });

  const fetchProfile = () =>
    request(app.getHttpServer()).get('/admin/profile').expect(200);

  it("answers the stored admin's name, email and role at the top level, with nothing of the Mongoose document", async () => {
    const res = await fetchProfile();

    expect(Object.keys(res.body).sort()).toEqual([
      '__v',
      '_id',
      'countrySet',
      'createdAt',
      'email',
      'permissions',
      'role',
      'scope',
      'session_version',
      'updatedAt',
      'username',
    ]);
    expect(res.body).toMatchObject({
      _id: ADMIN_ID,
      username: 'Somchai Ops',
      email: 'somchai.ops@gogocash.co',
      role: 'approver',
      session_version: 4,
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
      createdAt: '2026-09-01T03:00:00.000Z',
      updatedAt: '2026-10-20T03:00:00.000Z',
    });
    for (const internal of ['_doc', '$__', '$isNew', 'password']) {
      expect(res.body).not.toHaveProperty(internal);
    }
  });

  it("lists the permissions of the stored role, not a viewer's", async () => {
    const res = await fetchProfile();

    expect(roles.permissionsForRole).toHaveBeenCalledTimes(1);
    expect(roles.permissionsForRole).toHaveBeenCalledWith('approver');
    expect(res.body.permissions).toEqual(permissionsForAdminRole('approver'));
    // The stored role must grant more than the fail-closed viewer fallback,
    // or this test could not tell the two apart.
    expect(permissionsForAdminRole('approver')).not.toEqual(
      permissionsForAdminRole('viewer'),
    );
  });

  it("reads the token subject's own record, without the password and without lean()", async () => {
    const res = await fetchProfile();

    expect(model.findById).toHaveBeenCalledTimes(1);
    expect(model.findById).toHaveBeenCalledWith(ADMIN_ID);
    expect(model.queries).toHaveLength(1);
    expect(model.queries[0].select).toHaveBeenCalledTimes(1);
    expect(model.queries[0].select).toHaveBeenCalledWith('-password');
    // A lean row skips the schema defaults the legacy test below relies on.
    expect(model.queries[0].lean).not.toHaveBeenCalled();
    expect(JSON.stringify(res.body)).not.toContain(STORED_HASH);
  });

  it("answers a legacy row with the schema defaults: viewer, head office and a viewer's permissions", async () => {
    token = { sub: LEGACY_ID, email: 'legacy.ops@gogocash.co' };

    const res = await fetchProfile();

    expect(res.body).toMatchObject({
      _id: LEGACY_ID,
      username: 'Legacy Ops',
      email: 'legacy.ops@gogocash.co',
      role: 'viewer',
      session_version: 0,
      scope: { kind: 'hq' },
      countrySet: 'all',
    });
    expect(roles.permissionsForRole).toHaveBeenCalledWith('viewer');
    expect(res.body.permissions).toEqual(permissionsForAdminRole('viewer'));
  });
});
