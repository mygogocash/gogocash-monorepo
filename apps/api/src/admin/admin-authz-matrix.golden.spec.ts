import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ExecutionContext, Logger } from '@nestjs/common';

import { AdminHomeLayoutController } from '../home-layout/admin-home-layout.controller';
import { ADMIN_NATIVE_WRITE_CAPABILITIES } from './admin-native-write-capability';
import {
  ADMIN_AUTHZ_MATRIX_FIXTURE,
  buildAdminAuthzMatrix,
  formatAdminAuthzMatrix,
  readW1RoleGatedRoutes,
} from './admin-authz-matrix';
import type {
  AdminAuthzMatrix,
  AdminAuthzMatrixCase,
} from './admin-authz-matrix.plan';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { ROLES_KEY } from './roles.decorator';

const ROUTE_MANIFEST = path.resolve(
  __dirname,
  '../../../../packages/api-contract/route-manifest.json',
);

/**
 * The Workers admin API replays packages/workers-kernel/test/fixtures/
 * admin-authz-matrix.json and must answer every case as Nest does. This spec
 * regenerates the matrix from Nest's real guards and fails when the committed
 * file differs, so a guard, decorator or module-wiring change cannot ship
 * without the Worker seeing it. Regenerate with
 * `npm run audit:admin-authz-matrix -w gogocash-api`.
 */
describe('admin authorization golden matrix (migration S1, W1)', () => {
  let matrix: AdminAuthzMatrix;

  beforeAll(async () => {
    // SanitisedExceptionFilter logs every refusal; thousands of lines here.
    Logger.overrideLogger(false);
    matrix = await buildAdminAuthzMatrix();
  }, 120_000);

  const find = (id: string): AdminAuthzMatrixCase => {
    const found = matrix.cases.find((entry) => entry.id === id);
    if (!found) throw new Error(`no matrix case ${id}`);
    return found;
  };

  it('covers all 30 role-gated W1 ops with unique case ids', () => {
    const routes = readW1RoleGatedRoutes();
    expect(routes).toHaveLength(30);
    const covered = new Set(matrix.cases.map((entry) => entry.op.index));
    expect([...covered].sort((a, b) => a - b)).toEqual(
      routes.map((route) => route.registration_index),
    );
    expect(new Set(matrix.cases.map((entry) => entry.id)).size).toBe(
      matrix.cases.length,
    );
    for (const route of routes) {
      const outcomes = new Set(
        matrix.cases
          .filter((entry) => entry.op.index === route.registration_index)
          .map((entry) => entry.expect.outcome),
      );
      expect(outcomes).toEqual(new Set(['allow', 'deny']));
    }
  });

  it('matches the committed fixture the Workers kernel replays', () => {
    expect(existsSync(ADMIN_AUTHZ_MATRIX_FIXTURE)).toBe(true);
    const committed = readFileSync(ADMIN_AUTHZ_MATRIX_FIXTURE, 'utf8');
    expect(committed.length).toBeLessThan(8 * 1024 * 1024);
    expect(committed).toBe(formatAdminAuthzMatrix(matrix));
  });

  // Spot checks: if one of these flips, the regenerated fixture is wrong
  // about Nest, not merely different.
  it('records the refusals the plan names', () => {
    // Maintenance refuses a write before auth, with Retry-After.
    expect(
      find(
        'PUT /admin/home-layout|none|token=absent|role=superadmin|row=ok|env=maintenance=1',
      ).expect,
    ).toEqual({
      outcome: 'deny',
      status: 503,
      body: {
        statusCode: 503,
        message:
          'GoGoCash is having a short maintenance break. Please try again in a few minutes.',
        code: 'MAINTENANCE',
        retry_after_seconds: 300,
        path: '/admin/home-layout',
      },
      headers: { 'retry-after': '300' },
    });
    // A missing role ranks as viewer; an unknown id ranks below it.
    expect(
      find('GET /admin/home-layout|web|role=(absent)|row=ok|env=default').expect
        .outcome,
    ).toBe('allow');
    expect(
      find('GET /admin/home-layout|web|role=ghost-role|row=ok|env=default')
        .expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
    // A native write stays refused even with every capability listed.
    expect(
      find(
        'PUT /admin/home-layout|native|role=superadmin|row=ok|env=native=true,native-gen=native-gen-1,native-writes=true,native-caps=' +
          JSON.stringify(
            Object.values(ADMIN_NATIVE_WRITE_CAPABILITIES).join(','),
          ),
      ).expect,
    ).toMatchObject({
      outcome: 'deny',
      status: 403,
      body: {
        message:
          'This native admin write has not been approved for this environment.',
      },
    });
    // A token `permissions` claim replaces the admin_roles lookup.
    expect(
      find(
        'PUT /admin/flash-sales/{id}|web|role=custom[dashboard:view]|claim=permissions[banner:manage]|row=ok|env=default',
      ).expect.outcome,
    ).toBe('allow');
    expect(
      find(
        'PUT /admin/flash-sales/{id}|web|role=custom[banner:manage]|claim=permissions[dashboard:view]|row=ok|env=default',
      ).expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
    // RolesGuard reads admin_roles where the module provides AdminRoleService
    // (flash sale imports AdminRoleModule) ...
    expect(
      find(
        'PUT /admin/flash-sales/{id}|web|role=custom[banner:manage]|row=ok|env=default',
      ).expect.outcome,
    ).toBe('allow');
    // ... and modules without it deny custom roles outright.
    expect(
      find(
        'GET /admin/home-layout|web|role=custom[banner:manage+banner:view+brands:manage]|row=ok|env=default',
      ).expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
    // admin_roles lookups go through mongoose's own cast: roleId is a trimmed
    // String path, so a padded custom id still finds its role ...
    expect(
      find(
        'PUT /admin/flash-sales/{id}|web|role=custom[banner:manage](padded id)|row=ok|env=default',
      ).expect.outcome,
    ).toBe('allow');
    expect(
      find(
        'GET /admin/home-layout|web|role=custom[banner:manage+banner:view+brands:manage](padded id)|row=ok|env=default',
      ).expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
    // ... and `__proto__` (Object.prototype) cannot be cast: the read rejects,
    // which the filter answers with 500, not 403.
    expect(
      find('PUT /admin/flash-sales/{id}|web|role=__proto__|row=ok|env=default')
        .expect,
    ).toEqual({
      outcome: 'deny',
      status: 500,
      body: {
        statusCode: 500,
        message: 'Internal server error',
        path: '/admin/flash-sales/{id}',
      },
      headers: {},
    });
    // admin_roles unreadable: the custom role's lookup runs and rejects, so 500 ...
    expect(
      find(
        'PUT /admin/flash-sales/{id}|web|role=custom[banner:manage]|row=admin_roles:read-error|env=default',
      ).expect,
    ).toEqual({
      outcome: 'deny',
      status: 500,
      body: {
        statusCode: 500,
        message: 'Internal server error',
        path: '/admin/flash-sales/{id}',
      },
      headers: {},
    });
    // ... and an op that never looks a custom role up is refused 403 as without the read.
    expect(
      find(
        'GET /admin/market-availability|web|role=custom[banner:manage+banner:view+brands:manage]|row=admin_roles:read-error|env=default',
      ).expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
    // The subject is checked before the row is read: a malformed id is 401 even when the read fails.
    expect(
      find(
        'GET /admin/home-layout|web|token=sub:not-an-objectid|role=superadmin|row=read-error|env=default',
      ).expect,
    ).toMatchObject({ outcome: 'deny', status: 401 });
    // A string subject is what matches; a number or an array is not. An array of the id stringifies to it (String(sub)), so it passes.
    expect(
      find(
        'GET /admin/home-layout|web|token=sub:array-of-id|role=superadmin|row=ok|env=default',
      ).expect.outcome,
    ).toBe('allow');
    // HEAD reaches the GET handler and is a safe read: it passes wherever GET does.
    expect(
      find(
        'GET /admin/home-layout|web|method=HEAD|role=superadmin|row=ok|env=default',
      ).expect.outcome,
    ).toBe('allow');
  });

  it('assumes no global guard or filter outside AppModule metadata', () => {
    // The builder reads APP_GUARD/APP_FILTER from module metadata; main.ts
    // registrations are invisible to it, so pin them here.
    const main = readFileSync(path.resolve(__dirname, '../main.ts'), 'utf8');
    expect(main).not.toMatch(/useGlobalGuards\s*\(/);
    expect(main.match(/useGlobalFilters\s*\(/g)).toHaveLength(1);
    expect(main).toMatch(
      /useGlobalFilters\(\s*new SanitisedExceptionFilter\(\)\s*\)/,
    );
  });

  // The fixture README states these facts, so the README and the matrix must agree.
  it('answers an unreadable admin_roles 500 on the ops that declare @RequirePermission, and 403 on the rest', () => {
    const manifest = JSON.parse(readFileSync(ROUTE_MANIFEST, 'utf8')) as {
      routes: {
        registration_index: number;
        admin: { permissions: string[] } | null;
      }[];
    };
    for (const route of readW1RoleGatedRoutes()) {
      const declared =
        manifest.routes.find(
          (row) => row.registration_index === route.registration_index,
        )?.admin?.permissions ?? [];
      const reads = matrix.cases.filter(
        (entry) =>
          entry.op.index === route.registration_index &&
          entry.id.includes('|row=admin_roles:read-error|'),
      );
      expect(reads).toHaveLength(1);
      expect(reads[0].expect).toMatchObject({
        outcome: 'deny',
        status: declared.length > 0 ? 500 : 403,
      });
    }
  });

  it('plans no OPTIONS request: no route in the route manifest registers one', () => {
    const manifest = JSON.parse(readFileSync(ROUTE_MANIFEST, 'utf8')) as {
      routes: { method: string }[];
    };
    expect(
      manifest.routes.filter((route) => route.method === 'OPTIONS'),
    ).toEqual([]);
  });

  // The matrix models the Authorization header and no other. A guard that
  // reads any other header must stop the run, not get undefined and record it.
  it('fails the run when a guard reads a request header the matrix does not model', async () => {
    const original = AuthAdminGuard.prototype.canActivate;
    AuthAdminGuard.prototype.canActivate = function (
      this: AuthAdminGuard,
      context: ExecutionContext,
    ) {
      // A real request always carries `host`; the matrix must not answer for it.
      void context.switchToHttp().getRequest().headers.host;
      return original.call(this, context);
    };
    try {
      await expect(buildAdminAuthzMatrix()).rejects.toThrow(
        'UNMODELLED_REQUEST_HEADERS.host',
      );
    } finally {
      AuthAdminGuard.prototype.canActivate = original;
    }
  }, 120_000);

  // Testing for a header, or listing them, is a read too: a guard that checks
  // for `host` must stop the run, not find it absent and record the answer.
  it.each([
    [
      "'host' in headers",
      (headers: object) => 'host' in headers,
      'UNMODELLED_REQUEST_HEADERS.host',
    ],
    [
      'hasOwnProperty',
      (headers: object) =>
        Object.prototype.hasOwnProperty.call(headers, 'host') as boolean,
      'UNMODELLED_REQUEST_HEADERS.host',
    ],
    [
      'Object.keys',
      (headers: object) => Object.keys(headers).length > 0,
      'UNMODELLED_REQUEST_HEADERS.(keys)',
    ],
  ])(
    'fails the run when a guard probes the request headers with %s',
    async (_probe, probe, fault) => {
      const original = AuthAdminGuard.prototype.canActivate;
      AuthAdminGuard.prototype.canActivate = function (
        this: AuthAdminGuard,
        context: ExecutionContext,
      ) {
        void probe(context.switchToHttp().getRequest().headers);
        return original.call(this, context);
      };
      try {
        await expect(buildAdminAuthzMatrix()).rejects.toThrow(fault);
      } finally {
        AuthAdminGuard.prototype.canActivate = original;
      }
    },
    120_000,
  );

  // A decorator change must reach the fixture, and only on the op it touches.
  // GET /admin/home-layout goes from @Roles('viewer') to @Roles('superadmin') in
  // memory: the metadata the decorator writes on the handler is redefined for
  // one build and restored. No controller file changes.
  it('differs from the committed fixture on exactly the op whose @Roles changes', async () => {
    const handler = AdminHomeLayoutController.prototype.read;
    const declared: unknown = Reflect.getMetadata(ROLES_KEY, handler);
    expect(declared).toEqual(['viewer']);
    Reflect.defineMetadata(ROLES_KEY, ['superadmin'], handler);
    const stricter = await buildAdminAuthzMatrix().finally(() => {
      Reflect.defineMetadata(ROLES_KEY, declared, handler);
    });
    expect(Reflect.getMetadata(ROLES_KEY, handler)).toEqual(['viewer']);

    const committedText = readFileSync(ADMIN_AUTHZ_MATRIX_FIXTURE, 'utf8');
    expect(formatAdminAuthzMatrix(stricter)).not.toBe(committedText);
    const committed = JSON.parse(committedText) as AdminAuthzMatrix;
    // The plan reads the manifest, not the decorator: the same inputs, in order ...
    expect(stricter.cases.map((entry) => entry.id)).toEqual(
      committed.cases.map((entry) => entry.id),
    );
    // ... and different answers on that op alone.
    const changed = stricter.cases.filter(
      (entry, index) =>
        JSON.stringify(entry) !== JSON.stringify(committed.cases[index]),
    );
    expect(changed.length).toBeGreaterThan(0);
    expect(
      new Set(changed.map((entry) => `${entry.op.method} ${entry.op.path}`)),
    ).toEqual(new Set(['GET /admin/home-layout']));
    const viewer = 'GET /admin/home-layout|web|role=viewer|row=ok|env=default';
    expect(find(viewer).expect.outcome).toBe('allow');
    expect(
      stricter.cases.find((entry) => entry.id === viewer)?.expect,
    ).toMatchObject({ outcome: 'deny', status: 403 });
  }, 120_000);
});
