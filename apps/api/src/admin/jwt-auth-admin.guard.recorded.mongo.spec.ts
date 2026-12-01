import { Controller, Get, Module, Post, Req, UseGuards } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import type { RecordedRequest } from 'src/test-support/recorded-response';

import { AdminMcpRead, AdminMcpWrite } from './admin-mcp-write';
import type { Row } from './brand-grouping/testing/recorded-effects';
import {
  AdminReadOperation,
  AdminWriteOperation,
  AuthAdminGuard,
} from './jwt-auth-admin.guard';
import { Public } from './public.decorator';
import { Roles } from './roles.decorator';
import { RolesGuard } from './roles.guard';
import {
  FORGED_TOKEN_SECRET,
  SEEDED_AT,
  fixedId,
  lowId,
  signedToken,
  unsignedToken,
  useIdentityApp,
  withInstalled,
} from './testing/admin-identity-recording';
import { ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER } from './user-admin/admin-guard-accounts.mongo.adapter';
import {
  USER_ADMIN_COLLECTION,
  UserAdmin,
  UserAdminSchema,
} from './user-admin/schemas/user-admin.schema';

/**
 * #6402 Part 13a: the admin auth guard (`AuthAdminGuard.canActivate`),
 * recorded on today's code before Part 15 moves its one database read, the
 * raw `findOne` on the admin accounts collection, behind the accounts port.
 *
 * THE APP. The real guard (and, on one route, the real `RolesGuard` after
 * it) in front of a probe controller that only this spec has. Each probe
 * route answers the request's `user`, so a recording keeps exactly what the
 * guard put there: the token's claims with the stored identity written over
 * them. The routes carry every metadata the guard reads: a plain GET and
 * POST, the MCP read and write lists, a GET declared a write (on and off
 * the write list), a POST declared a read, one declared both, `@Public()` on
 * a route and on a whole
 * controller, and `@Roles('approver')`. No guard is replaced.
 *
 * THE TOKENS. Each step signs its token at its own clock with the recorded
 * secret (a forged one with another synthetic secret, one unsigned); the
 * recording keeps each as a marker of its header and claims, checked against
 * the secret (`testing/admin-identity-recording.ts`).
 *
 * THE DECOYS. A twin of admin 2 (same name, role, version and scope, another
 * email) is stored first, so a read that lost its `_id` clause answers the
 * twin's identity. Unknown admins are probed with an id below every stored
 * one. Every row also holds fields the projection leaves out (`password`,
 * `notes`, the timestamps); the probe answers show they never reach `user`,
 * and the recorded wire text pins the projection itself.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const adminId = (n: number) => fixedId(1, n);
const hex = (n: number) => adminId(n).toHexString();

type ProbeRequest = { user?: unknown };
const echo = (request: ProbeRequest) => ({ user: request.user ?? null });

@Controller('admin/guard-probe')
@UseGuards(AuthAdminGuard)
class GuardProbeController {
  @Get('read')
  read(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminMcpRead()
  @Get('mcp-read')
  mcpRead(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @Post('write')
  write(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminMcpWrite()
  @Post('mcp-write')
  mcpWrite(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminWriteOperation()
  @AdminMcpWrite()
  @Get('declared-write')
  declaredWrite(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminWriteOperation()
  @Get('declared-write-off-the-list')
  declaredWriteOffTheList(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminReadOperation()
  @AdminMcpRead()
  @Post('declared-read')
  declaredRead(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @AdminReadOperation()
  @AdminWriteOperation()
  @AdminMcpRead()
  @Post('declared-both')
  declaredBoth(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @Public()
  @Get('public')
  open(@Req() request: ProbeRequest) {
    return echo(request);
  }

  @UseGuards(RolesGuard)
  @Roles('approver')
  @Get('approver')
  approver(@Req() request: ProbeRequest) {
    return echo(request);
  }
}

@Controller('admin/guard-probe-public')
@Public()
@UseGuards(AuthAdminGuard)
class PublicGuardProbeController {
  @Get()
  open(@Req() request: ProbeRequest) {
    return echo(request);
  }
}

@Module({
  imports: [
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: process.env.JWT_ADMIN_SECRET,
        signOptions: { expiresIn: '7d' },
      }),
    }),
    MongooseModule.forFeature([
      { name: UserAdmin.name, schema: UserAdminSchema },
    ]),
  ],
  controllers: [GuardProbeController, PublicGuardProbeController],
  // #6402 Part 15: the guard reads the stored identity through its port.
  providers: [AuthAdminGuard, RolesGuard, ADMIN_GUARD_ACCOUNTS_PORT_PROVIDER],
})
class AdminAuthGuardRecordedModule {}

function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: 'not-a-password-hash',
    role: 'superadmin',
    session_version: 3,
    scope: { kind: 'country', countryCodes: ['TH'] },
    notes: 'a field the guard does not read',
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
  // The twin, stored first: everything of admin 2 but its id and its email.
  adminRow(1, {
    username: 'Synthetic Admin 2',
    email: 'admin-2-twin@example.invalid',
  }),
  adminRow(2),
  // A legacy row: no version (version zero) and no scope.
  without(adminRow(3, { role: 'viewer' }), 'session_version', 'scope'),
  adminRow(4, { role: 'viewer', session_version: 0 }),
  // Corrupt versions a token could only echo.
  adminRow(6, { session_version: -1 }),
  adminRow(7, { session_version: 1.5 }),
  // The admin page's role vocabulary: `admin` ranks as approver.
  adminRow(8, { role: 'admin' }),
];

/** The access claims the session service signs, for admin 2's web session. */
function accessClaims(over: Row = {}): Row {
  return {
    sub: hex(2),
    typ: 'admin_access',
    session_channel: 'web',
    email: 'admin-2@example.invalid',
    username: 'Synthetic Admin 2',
    role: 'superadmin',
    session_version: 3,
    ...over,
  };
}

const MCP_ON = {
  ADMIN_MCP_SESSION_ENABLED: 'true',
  ADMIN_MCP_SESSION_GENERATION: 'recorded-generation-1',
};
const MCP_WRITES_ON = { ...MCP_ON, ADMIN_MCP_WRITES_ENABLED: 'true' };

/** An MCP access token, as the session service signs one. */
const mcpClaims = (over: Row = {}) =>
  accessClaims({
    session_channel: 'mcp',
    session_generation: 'recorded-generation-1',
    ...over,
  });

function probe(
  method: 'GET' | 'POST',
  route: string,
  authorization?: string,
): RecordedRequest {
  return {
    method,
    path: `/admin/${route}`,
    ...(authorization === undefined ? {} : { headers: { authorization } }),
  };
}

/** A probe with a bearer token of `claims`, signed at the step's clock. */
const bearer =
  (
    method: 'GET' | 'POST',
    route: string,
    claims: Row,
    options: Parameters<typeof signedToken>[1] = {},
  ) =>
  () =>
    probe(method, route, `Bearer ${signedToken(claims, options)}`);

describeLocalMongo('the admin auth guard, recorded on real MongoDB', () => {
  const app = useIdentityApp('admin-auth-guard', baseMongoUri!, {
    module: AdminAuthGuardRecordedModule,
    guards: [],
    caller: {},
    recorded: (collectionOf) => [collectionOf(UserAdmin.name)],
    seeds: (collectionOf) => ({ [collectionOf(UserAdmin.name)]: ADMINS }),
  });

  describe('the header and the signature', () => {
    app.step(
      '100-a-request-with-no-authorization-header-is-refused',
      probe('GET', 'guard-probe/read'),
    );
    app.step(
      '101-a-basic-authorization-header-is-refused',
      probe('GET', 'guard-probe/read', 'Basic synthetic-credentials'),
    );
    app.step(
      '102-a-bearer-value-that-is-not-a-token-is-refused',
      probe('GET', 'guard-probe/read', 'Bearer not-a-token'),
    );
    app.step(
      '103-a-token-signed-with-another-secret-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        secret: FORGED_TOKEN_SECRET,
      }),
    );
    app.step(
      '104-a-token-that-expires-at-the-step-clock-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        expiresInSeconds: 0,
      }),
    );
    app.step(
      '105-a-token-one-second-from-expiry-is-let-in',
      bearer('GET', 'guard-probe/read', accessClaims(), {
        expiresInSeconds: 1,
      }),
    );
    app.step('106-an-unsigned-token-is-refused', () =>
      probe(
        'GET',
        'guard-probe/read',
        `Bearer ${unsignedToken(accessClaims())}`,
      ),
    );
  });

  describe('the claims', () => {
    app.step(
      '110-a-token-with-no-type-is-refused',
      bearer('GET', 'guard-probe/read', without(accessClaims(), 'typ')),
    );
    app.step(
      '111-a-refresh-token-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ typ: 'admin_refresh' })),
    );
    app.step(
      '112-a-token-with-no-channel-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        without(accessClaims(), 'session_channel'),
      ),
    );
    app.step(
      '113-a-token-of-the-retired-native-channel-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ session_channel: 'native' }),
      ),
    );
    app.step(
      '114-a-subject-that-is-not-an-admin-id-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: 'recorder-admin' }),
      ),
    );
    app.step(
      '115-a-twelve-character-subject-is-refused-before-any-read',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: 'recorder-adm' })),
    );
    app.step(
      '116-a-subject-with-spaces-around-it-is-trimmed',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: ` ${hex(2)} ` })),
    );
    app.step(
      '117-a-numeric-subject-is-read-as-text',
      bearer('GET', 'guard-probe/read', accessClaims({ sub: 12345 })),
    );
    app.step(
      '118-a-token-with-no-subject-is-refused',
      bearer('GET', 'guard-probe/read', without(accessClaims(), 'sub')),
    );
  });

  describe('the stored identity', () => {
    app.step(
      '120-the-stored-identity-is-written-over-the-token-claims',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({
          email: 'old-address@example.invalid',
          username: 'Old Display Name',
          role: 'viewer',
          permissions: ['conversion:manage'],
        }),
      ),
    );
    app.step(
      '121-an-unknown-admin-below-every-stored-id-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: lowId(1).toHexString() }),
      ),
    );
    app.step(
      '122-the-admin-lookup-fails',
      bearer('GET', 'guard-probe/read', accessClaims()),
      {
        around: withInstalled(app.failRaw(USER_ADMIN_COLLECTION, 'findOne')),
      },
    );
    app.step(
      '123-a-token-version-the-admin-moved-past-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ session_version: 2 })),
    );
    app.step(
      '124-a-token-with-no-version-is-let-in-for-a-row-with-none',
      bearer(
        'GET',
        'guard-probe/read',
        without(
          accessClaims({ sub: hex(3), role: 'viewer' }),
          'session_version',
        ),
      ),
    );
    app.step(
      '125-a-token-with-no-version-is-refused-for-a-row-at-version-three',
      bearer(
        'GET',
        'guard-probe/read',
        without(accessClaims(), 'session_version'),
      ),
    );
    app.step(
      '126-a-version-sent-as-text-is-refused',
      bearer('GET', 'guard-probe/read', accessClaims({ session_version: '3' })),
    );
    app.step(
      '127-a-negative-version-on-both-sides-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: hex(6), session_version: -1 }),
      ),
    );
    app.step(
      '128-a-fractional-version-on-both-sides-is-refused',
      bearer(
        'GET',
        'guard-probe/read',
        accessClaims({ sub: hex(7), session_version: 1.5 }),
      ),
    );
    app.step(
      '129-the-stored-role-decides-the-role-gate',
      bearer(
        'GET',
        'guard-probe/approver',
        accessClaims({ sub: hex(4), role: 'superadmin', session_version: 0 }),
      ),
    );
    app.step(
      '130-a-stored-admin-page-role-passes-the-approver-gate',
      bearer(
        'GET',
        'guard-probe/approver',
        accessClaims({ sub: hex(8), role: 'viewer' }),
      ),
    );
    app.step(
      '131-a-web-token-may-write',
      bearer('POST', 'guard-probe/write', accessClaims()),
    );
    app.step(
      '132-a-lookup-failure-that-is-not-an-error-is-logged-as-unknown',
      bearer('GET', 'guard-probe/read', accessClaims()),
      {
        around: withInstalled(
          app.failRaw(USER_ADMIN_COLLECTION, 'findOne', 1, 'store unreachable'),
        ),
      },
    );
  });

  describe('the MCP channel', () => {
    app.step(
      '140-an-mcp-token-is-refused-while-mcp-sessions-are-off',
      bearer('GET', 'guard-probe/mcp-read', mcpClaims()),
    );
    app.step(
      '141-an-mcp-token-of-another-generation-is-refused',
      bearer(
        'GET',
        'guard-probe/mcp-read',
        mcpClaims({ session_generation: 'recorded-generation-0' }),
      ),
      { env: MCP_ON },
    );
    app.step(
      '142-an-mcp-token-with-no-generation-is-refused',
      bearer(
        'GET',
        'guard-probe/mcp-read',
        without(mcpClaims(), 'session_generation'),
      ),
      { env: MCP_ON },
    );
    app.step(
      '143-an-mcp-token-may-read-a-route-on-the-read-list',
      bearer('GET', 'guard-probe/mcp-read', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '144-an-mcp-token-may-not-read-a-route-off-the-read-list',
      bearer('GET', 'guard-probe/read', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '145-an-mcp-token-may-not-write-while-mcp-writes-are-off',
      bearer('POST', 'guard-probe/mcp-write', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '146-an-mcp-token-may-write-a-route-on-the-write-list',
      bearer('POST', 'guard-probe/mcp-write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    app.step(
      '147-an-mcp-token-may-not-write-a-route-off-the-write-list',
      bearer('POST', 'guard-probe/write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    app.step(
      '148-a-get-declared-a-write-needs-the-write-switch',
      bearer('GET', 'guard-probe/declared-write', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '149-a-get-declared-a-write-is-let-in-from-the-write-list',
      bearer('GET', 'guard-probe/declared-write', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    app.step(
      '150-a-get-declared-a-write-off-the-write-list-is-refused',
      bearer('GET', 'guard-probe/declared-write-off-the-list', mcpClaims()),
      { env: MCP_WRITES_ON },
    );
    app.step(
      '151-a-post-declared-a-read-is-a-read-for-mcp',
      bearer('POST', 'guard-probe/declared-read', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '152-a-declared-write-wins-over-a-declared-read',
      bearer('POST', 'guard-probe/declared-both', mcpClaims()),
      { env: MCP_ON },
    );
    app.step(
      '153-the-stored-admin-is-checked-before-the-operation-lists',
      bearer(
        'GET',
        'guard-probe/read',
        mcpClaims({ sub: lowId(1).toHexString() }),
      ),
      { env: MCP_ON },
    );
  });

  describe('public routes', () => {
    app.step(
      '160-a-public-route-needs-no-token',
      probe('GET', 'guard-probe/public'),
    );
    app.step(
      '161-a-public-route-never-reads-the-token',
      probe('GET', 'guard-probe/public', 'Bearer not-a-token'),
    );
    app.step(
      '162-a-route-of-a-public-controller-needs-no-token',
      probe('GET', 'guard-probe-public'),
    );
  });
});
