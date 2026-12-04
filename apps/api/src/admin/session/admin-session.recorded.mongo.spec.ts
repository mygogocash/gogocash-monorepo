import {
  Module,
  UnauthorizedException,
  type MiddlewareConsumer,
  type NestModule,
} from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';
import cookieParser from 'cookie-parser';

import { RateLimitGuard } from 'src/auth/rate-limit.guard';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';
import {
  callLog,
  type RecordedRequest,
} from 'src/test-support/recorded-response';

import { ADMIN_ACTIVITY_PORT_PROVIDER } from '../activity/admin-activity.mongo.adapter';
import { AdminActivityService } from '../activity/admin-activity.service';
import {
  AdminActivityEvent,
  AdminActivityEventSchema,
} from '../activity/schemas/admin-activity-event.schema';
import type { Row } from '../brand-grouping/testing/recorded-effects';
import { AuthAdminGuard } from '../jwt-auth-admin.guard';
import { AdminRoleModule } from '../roles/admin-role.module';
import { AdminScopeModule } from '../scope/admin-scope.module';
import {
  FORGED_TOKEN_SECRET,
  SEEDED_AT,
  duplicateKeyError,
  fixedId,
  lowId,
  signedToken,
  useIdentityApp,
  withInstalled,
  type Install,
} from '../testing/admin-identity-recording';
import { ADMIN_ACCOUNTS_PORT_PROVIDER } from '../user-admin/admin-accounts.mongo.adapter';
import { AdminLoginLockout } from '../user-admin/admin-login-lockout';
import { ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER } from '../user-admin/admin-login-lockout.mongo.adapter';
import {
  UserAdmin,
  UserAdminSchema,
} from '../user-admin/schemas/user-admin.schema';
import { UserAdminService } from '../user-admin/user-admin-service';
import { AdminSessionController } from './admin-session.controller';
import { ADMIN_SESSION_PORT_PROVIDER } from './admin-session.mongo.adapter';
import { AdminSessionService } from './admin-session.service';
import {
  AdminRefreshChain,
  AdminRefreshChainSchema,
} from './schemas/admin-refresh-chain.schema';

/**
 * #6402 Part 13a: the four admin session routes, recorded on today's code
 * before Part 16 moves the session service (refresh chains, the account
 * generation) behind the data-access layer and Part 14 moves the admin
 * accounts the MCP exchange reads:
 * - `POST /admin/session/refresh`: the origin gate, every refusal of the
 *   presented refresh token, the admin read and its version check, the
 *   adoption of an unpersisted chain and the one atomic rotate-or-revoke
 *   write;
 * - `POST /admin/session/logout`: the origin gate, the device tombstone (an
 *   upsert) or, for a token with no chain, the end of the account generation;
 * - `POST /admin/session/bff/logout`: the claims check and the end of the
 *   account generation (the compare-and-set on `session_version`);
 * - `POST /admin/session/mcp/exchange`: the kill switch, the Access check
 *   and the admin read by exact email.
 *
 * THE APP. `AdminSessionRecordedModule` below holds the real controller and
 * service, and the real `UserAdminService` with what it injects (the audit
 * service, the scope and role modules and the sign-in lockout), on the real
 * models. main.ts parses cookies with `cookieParser()` for every route; a
 * module boot has no main.ts, so the module applies the same middleware to
 * the session routes. The rate-limit guard is replaced (its budget is
 * neither moved nor recorded here). The auth guard is replaced too, so the
 * BFF logout's own claims check runs on the claims a step gives: the real
 * guard has its own spec (`jwt-auth-admin.guard.recorded.mongo.spec.ts`).
 * The real `RolesGuard` runs.
 *
 * THE ACCESS CHECK. The MCP exchange verifies a Cloudflare Access token
 * against Cloudflare's keys, over the network. Steps 400 to 411 replace
 * the controller's `verifyAccessJwt` (a field, not a constructor dependency)
 * with a stand-in that records each token and answers a fixed identity per
 * plainly fake token, or the real check's refusal. Steps 412 to 415 keep the
 * real verifier: each refuses before any key fetch, and the recorded
 * `outbound` list (every HTTP call tried, refused) stays empty.
 *
 * THE DECOYS. A twin of the main admin (same name, role and version, another
 * email) is stored first, so a read or a compare-and-set that lost its `_id`
 * clause meets the twin. The chains: a live web chain of the same admin with
 * the same current token id is stored before the target chain (a rotation or
 * a tombstone that lost its `chain_id` clause meets it); one chain is
 * revoked, one is of the MCP channel, one belongs to another admin, and the
 * steps present each (the `revoked_at`, `session_channel` and `admin_id`
 * clauses: `chain_id` is unique, so a row that differs in another clause
 * alone cannot exist, and the probe is the token that names the chain).
 * Unknown admins are probed with ids below every stored one.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/** A tracked chain id and a token id: plainly fake UUID-shaped texts. */
const pad = (n: number) => n.toString(16).padStart(12, '0');
const chainUuid = (n: number) => `13a0cccc-0000-4000-8000-${pad(n)}`;
const jti = (n: number) => `13a0aaaa-0000-4000-8000-${pad(n)}`;

const adminId = (n: number) => fixedId(1, n);
const chainRowId = (n: number) => fixedId(2, n);
const hex = (n: number) => adminId(n).toHexString();

const DAY_SECONDS = 24 * 60 * 60;

function adminRow(n: number, row: Row = {}): Row {
  return {
    _id: adminId(n),
    username: `Synthetic Admin ${n}`,
    email: `admin-${n}@example.invalid`,
    password: 'not-a-password-hash',
    role: 'superadmin',
    session_version: 3,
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
  // The twin, stored first: everything of admin 2 but its id and its email.
  adminRow(1, {
    username: 'Synthetic Admin 2',
    email: 'admin-2-twin@example.invalid',
  }),
  adminRow(2),
  // A legacy row with no version: it reads as version zero.
  without(adminRow(3, { role: 'viewer' }), 'session_version'),
  adminRow(4, { role: 'support', session_version: 0 }),
  // A legacy mixed-case address: the MCP exchange matches exactly.
  adminRow(5, { email: 'Admin-5@Example.Invalid' }),
];

function chainRow(n: number, row: Row = {}): Row {
  return {
    _id: chainRowId(n),
    admin_id: adminId(2),
    chain_id: chainUuid(n),
    session_channel: 'web',
    current_jti: jti(n),
    revoked_at: null,
    expires_at: new Date(SEEDED_AT.getTime() + 30 * DAY_SECONDS * 1000),
    createdAt: SEEDED_AT,
    updatedAt: SEEDED_AT,
    ...row,
  };
}

const CHAINS: Row[] = [
  // Stored before the target, with the target's current token id.
  chainRow(1, { current_jti: jti(2) }),
  chainRow(2),
  chainRow(3, { revoked_at: SEEDED_AT }),
  chainRow(4, { session_channel: 'mcp' }),
  chainRow(5, { admin_id: adminId(4) }),
  chainRow(8, { admin_id: adminId(3) }),
];

/** The refresh claims the service signs, in its order, for admin 2's chain 2. */
function refreshClaims(over: Row = {}): Row {
  return {
    sub: hex(2),
    typ: 'admin_refresh',
    session_channel: 'web',
    session_version: 3,
    remember: false,
    jti: jti(2),
    chain: chainUuid(2),
    chain_persisted: true,
    ...over,
  };
}

/** A refresh token as the service signs it: seven days, the recorded secret. */
const refreshToken = (claims: Row, expiresInSeconds = 7 * DAY_SECONDS) =>
  signedToken(claims, { expiresInSeconds });

const ADMIN_ORIGIN = 'https://admin.gogocash.co';

function session(
  route: 'refresh' | 'logout' | 'bff/logout' | 'mcp/exchange',
  options: { token?: string; origin?: string | null; body?: unknown } = {},
): RecordedRequest {
  const origin = options.origin === undefined ? ADMIN_ORIGIN : options.origin;
  return {
    method: 'POST',
    path: `/admin/session/${route}`,
    headers: {
      ...(origin === null ? {} : { origin }),
      ...(options.token === undefined
        ? {}
        : { cookie: `admin_refresh_token=${options.token}` }),
    },
    ...(options.body === undefined ? {} : { body: options.body }),
  };
}

/** A refresh or a logout presenting `claims`, signed at the step's clock. */
const presenting =
  (
    route: 'refresh' | 'logout',
    claims: Row,
    expiresInSeconds?: number | null,
  ) =>
  () =>
    session(route, {
      token:
        expiresInSeconds === null
          ? signedToken(claims, { expiresInSeconds: null })
          : refreshToken(claims, expiresInSeconds),
    });

/** Main's middleware for the cookie the session routes read. */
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
      { name: AdminRefreshChain.name, schema: AdminRefreshChainSchema },
      { name: AdminActivityEvent.name, schema: AdminActivityEventSchema },
    ]),
    AdminScopeModule,
    AdminRoleModule,
  ],
  controllers: [AdminSessionController],
  providers: [
    AdminSessionService,
    ADMIN_SESSION_PORT_PROVIDER,
    UserAdminService,
    // #6402 Part 14: the service's admin accounts port and transaction port.
    ADMIN_ACCOUNTS_PORT_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    AdminActivityService,
    ADMIN_ACTIVITY_PORT_PROVIDER,
    AdminLoginLockout,
    ADMIN_LOGIN_LOCKOUT_PORT_PROVIDER,
  ],
})
class AdminSessionRecordedModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(cookieParser()).forRoutes(AdminSessionController);
  }
}

/** The claims the replaced auth guard puts on the request: admin 2's web session. */
const caller: Row = {
  sub: hex(2),
  typ: 'admin_access',
  session_channel: 'web',
  email: 'admin-2@example.invalid',
  username: 'Synthetic Admin 2',
  role: 'superadmin',
  session_version: 3,
  scope: { kind: 'hq' },
};

/** Plainly fake Access tokens the stand-in knows, and the email each proves. */
const ACCESS_IDENTITIES: Record<string, string> = {
  'synthetic-access-token-admin-2': 'admin-2@example.invalid',
  'synthetic-access-token-nobody': 'nobody@example.invalid',
  'synthetic-access-token-admin-5': 'admin-5@example.invalid',
};

const MCP_ON = {
  ADMIN_MCP_SESSION_ENABLED: 'true',
  ADMIN_MCP_SESSION_GENERATION: 'recorded-generation-1',
};

/** A configured real Access check: its key host cannot resolve, and is never asked. */
const ACCESS_CONFIG = {
  ADMIN_MCP_ACCESS_JWKS_URL:
    'https://access.example.invalid/cdn-cgi/access/certs',
  ADMIN_MCP_ACCESS_ISSUER: 'https://access.example.invalid',
  ADMIN_MCP_ACCESS_AUDIENCE: 'recorded-audience',
};

describeLocalMongo('admin session routes, recorded on real MongoDB', () => {
  const verifierCalls = callLog();
  const app = useIdentityApp('admin-session', baseMongoUri!, {
    module: AdminSessionRecordedModule,
    guards: [AuthAdminGuard, RateLimitGuard],
    caller,
    recorded: (collectionOf) => [
      collectionOf(UserAdmin.name),
      collectionOf(AdminRefreshChain.name),
      collectionOf(AdminActivityEvent.name),
    ],
    upserted: (collectionOf) => [collectionOf(AdminRefreshChain.name)],
    seeds: (collectionOf) => ({
      [collectionOf(UserAdmin.name)]: ADMINS,
      [collectionOf(AdminRefreshChain.name)]: CHAINS,
    }),
    effects: { accessCheck: verifierCalls.source },
  });

  /** The stand-in Access check for one step (see the file comment). */
  const accessStandIn: Install = () => {
    const controller = app.app().get(AdminSessionController);
    const real = controller.verifyAccessJwt;
    controller.verifyAccessJwt = async (token: string) => {
      verifierCalls.record(token);
      const email = ACCESS_IDENTITIES[token];
      if (!email) {
        throw new UnauthorizedException(
          'Your admin session is no longer valid. Please sign in again.',
        );
      }
      return { email };
    };
    return () => {
      controller.verifyAccessJwt = real;
    };
  };

  const exchange = (accessToken: unknown) =>
    session('mcp/exchange', { origin: null, body: { accessToken } });

  describe('refresh: the origin gate and the presented token', () => {
    app.step(
      '100-refresh-without-an-origin-is-refused',
      presentingFrom(null, refreshClaims()),
    );
    app.step(
      '101-refresh-from-the-customer-app-origin-is-refused',
      presentingFrom('https://app.gogocash.co', refreshClaims()),
    );
    app.step(
      '102-refresh-from-a-look-alike-admin-host-is-refused',
      presentingFrom('https://admin.gogocash.co.evil.example', refreshClaims()),
    );
    app.step(
      '103-refresh-from-a-staging-admin-host-is-refused-in-production',
      presentingFrom('https://admin-staging.gogocash.co', refreshClaims()),
      { env: { RAILWAY_ENVIRONMENT_NAME: 'production' } },
    );
    app.step(
      '104-refresh-with-no-cookie-is-refused-and-clears-the-cookie',
      session('refresh'),
    );
    app.step('105-a-token-signed-with-another-secret-is-refused', () =>
      session('refresh', {
        token: signedToken(refreshClaims(), {
          secret: FORGED_TOKEN_SECRET,
          expiresInSeconds: 7 * DAY_SECONDS,
        }),
      }),
    );
    app.step(
      '106-a-token-that-expires-at-the-step-clock-is-refused',
      presenting('refresh', refreshClaims(), 0),
    );
    app.step(
      '107-a-token-one-second-from-expiry-still-rotates',
      presenting('refresh', refreshClaims(), 1),
    );
    app.step(
      '108-an-access-token-is-refused-at-refresh',
      presenting('refresh', refreshClaims({ typ: 'admin_access' })),
    );
    app.step(
      '109-a-token-of-the-mcp-channel-is-refused-at-the-web-refresh',
      presenting('refresh', refreshClaims({ session_channel: 'mcp' })),
    );
    app.step(
      '110-a-token-with-no-channel-is-refused',
      presenting('refresh', without(refreshClaims(), 'session_channel')),
    );
    app.step(
      '111-a-token-with-a-blank-token-id-is-refused',
      presenting('refresh', refreshClaims({ jti: '   ' })),
    );
    app.step(
      '112-a-token-whose-subject-is-not-an-admin-id-is-refused',
      presenting('refresh', refreshClaims({ sub: 'recorder-admin' })),
    );
    app.step(
      '113-an-unknown-admin-below-every-stored-id-is-refused',
      presenting('refresh', refreshClaims({ sub: lowId(1).toHexString() })),
    );
    app.step(
      '114-a-session-version-the-admin-moved-past-is-refused',
      presenting('refresh', refreshClaims({ session_version: 2 })),
    );
    app.step(
      '115-a-session-version-sent-as-text-is-refused',
      presenting('refresh', refreshClaims({ session_version: '3' })),
    );
    app.step(
      '116-a-token-from-before-chains-is-refused',
      presenting(
        'refresh',
        without(refreshClaims(), 'chain', 'chain_persisted'),
      ),
    );
    app.step(
      '117-the-admin-read-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims()),
      { around: withInstalled(app.failOn(UserAdmin, 'findOne')) },
    );
  });

  describe('refresh: the rotation', () => {
    app.step(
      '120-the-current-token-rotates-its-chain',
      presenting('refresh', refreshClaims()),
    );
    app.step(
      '121-a-remembered-session-rotates-for-thirty-days',
      presenting('refresh', refreshClaims({ remember: true })),
    );
    app.step(
      '122-a-version-zero-token-rotates-for-a-row-with-no-version',
      presenting(
        'refresh',
        refreshClaims({
          sub: hex(3),
          session_version: 0,
          jti: jti(8),
          chain: chainUuid(8),
        }),
      ),
    );
    app.step(
      '123-a-rotated-token-presented-again-revokes-the-chain',
      presenting('refresh', refreshClaims({ jti: jti(99) })),
    );
    app.step(
      '124-a-revoked-chain-is-not-revived',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(3), chain: chainUuid(3) }),
      ),
    );
    app.step(
      '125-a-chain-of-the-mcp-channel-does-not-rotate-for-a-web-token',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(4), chain: chainUuid(4) }),
      ),
    );
    app.step(
      '126-another-admins-chain-does-not-rotate-for-this-admin',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(5), chain: chainUuid(5) }),
      ),
    );
    app.step(
      '127-an-unknown-chain-is-refused',
      presenting(
        'refresh',
        refreshClaims({ jti: jti(6), chain: chainUuid(6) }),
      ),
    );
    app.step(
      '128-the-rotation-write-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims()),
      {
        around: withInstalled(
          app.failOn(AdminRefreshChain, 'findOneAndUpdate'),
        ),
      },
    );
    app.step(
      '129-a-production-rotation-sets-a-secure-cookie',
      presenting('refresh', refreshClaims()),
      { env: { NODE_ENV: 'production' } },
    );
  });

  describe('refresh: adopting a chain the login did not store', () => {
    app.step(
      '130-an-unstored-chain-is-adopted-then-rotated',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
        }),
      ),
    );
    app.step(
      '131-a-stored-chain-is-rotated-without-a-new-row',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
    );
    app.step(
      '132-a-racing-adoption-that-stored-the-chain-first-is-not-an-error',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
      {
        around: withInstalled(
          app.failOn(AdminRefreshChain, 'updateOne', 1, duplicateKeyError()),
        ),
      },
    );
    app.step(
      '133-the-adoption-write-fails-and-the-cookie-is-kept',
      presenting('refresh', refreshClaims({ chain_persisted: false })),
      { around: withInstalled(app.failOn(AdminRefreshChain, 'updateOne')) },
    );
    app.step(
      '134-adopting-a-revoked-chain-leaves-it-dead',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(3),
          chain: chainUuid(3),
          chain_persisted: false,
        }),
      ),
    );
    app.step(
      '135-a-remembered-unstored-chain-is-adopted-for-thirty-days',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
          remember: true,
        }),
      ),
    );
  });

  describe('refresh: more origins and claims', () => {
    app.step(
      '136-refresh-from-an-origin-with-no-host-is-refused',
      presentingFrom('file:///', refreshClaims()),
    );
    app.step(
      '137-refresh-from-a-local-origin-rotates',
      presentingFrom('http://localhost:4200', refreshClaims()),
    );
    app.step(
      '138-a-token-whose-token-id-is-not-text-is-refused',
      presenting('refresh', refreshClaims({ jti: 12345 })),
    );
    app.step(
      '139-a-token-with-no-subject-is-refused',
      presenting('refresh', without(refreshClaims(), 'sub')),
    );
  });

  describe('refresh: an adoption whose rotation fails keeps its own row', () => {
    // The rotation in the same request writes the chain's expiry again, so
    // only a failed rotation leaves the adoption's own expiry in the rows.
    app.step(
      '140-an-adoption-whose-rotation-fails-keeps-a-seven-day-row',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
        }),
      ),
      {
        around: withInstalled(
          app.failOn(AdminRefreshChain, 'findOneAndUpdate'),
        ),
      },
    );
    app.step(
      '141-a-remembered-adoption-whose-rotation-fails-keeps-a-thirty-day-row',
      presenting(
        'refresh',
        refreshClaims({
          jti: jti(6),
          chain: chainUuid(6),
          chain_persisted: false,
          remember: true,
        }),
      ),
      {
        around: withInstalled(
          app.failOn(AdminRefreshChain, 'findOneAndUpdate'),
        ),
      },
    );
  });

  describe('logout', () => {
    app.step('200-logout-without-an-origin-is-refused', () =>
      session('logout', {
        origin: null,
        token: refreshToken(refreshClaims()),
      }),
    );
    app.step('201-logout-with-no-cookie-clears-the-cookie', session('logout'));
    app.step(
      '202-logout-with-an-unreadable-token-still-clears-the-cookie',
      () =>
        session('logout', {
          token: signedToken(refreshClaims(), {
            secret: FORGED_TOKEN_SECRET,
            expiresInSeconds: 7 * DAY_SECONDS,
          }),
        }),
    );
    app.step(
      '203-logout-marks-the-presented-chain-revoked',
      presenting('logout', refreshClaims()),
    );
    app.step(
      '204-logout-of-an-unstored-chain-stores-its-tombstone',
      presenting('logout', refreshClaims({ jti: jti(7), chain: chainUuid(7) })),
    );
    app.step(
      '205-a-tombstone-for-a-token-with-no-expiry-keeps-seven-days',
      presenting(
        'logout',
        refreshClaims({ jti: jti(7), chain: chainUuid(7) }),
        null,
      ),
    );
    app.step(
      '206-a-tombstone-for-a-remembered-token-with-no-expiry-keeps-thirty-days',
      presenting(
        'logout',
        refreshClaims({ jti: jti(7), chain: chainUuid(7), remember: true }),
        null,
      ),
    );
    app.step(
      '207-logout-of-another-admins-chain-meets-the-unique-chain-id',
      presenting('logout', refreshClaims({ jti: jti(5), chain: chainUuid(5) })),
    );
    app.step(
      '208-the-tombstone-write-fails-and-the-cookie-is-kept',
      presenting('logout', refreshClaims()),
      { around: withInstalled(app.failOn(AdminRefreshChain, 'updateOne')) },
    );
    app.step(
      '209-logout-of-a-token-with-no-chain-ends-the-account-generation',
      presenting(
        'logout',
        without(refreshClaims(), 'chain', 'chain_persisted'),
      ),
    );
    app.step(
      '210-a-version-zero-token-with-no-chain-matches-a-row-with-no-version',
      presenting(
        'logout',
        without(
          refreshClaims({ sub: hex(3), session_version: 0 }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    app.step(
      '211-a-token-with-no-chain-and-a-text-version-only-clears-the-cookie',
      presenting(
        'logout',
        without(
          refreshClaims({ session_version: '3' }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    app.step(
      '212-a-token-with-no-chain-whose-version-moved-on-changes-nothing',
      presenting(
        'logout',
        without(
          refreshClaims({ session_version: 2 }),
          'chain',
          'chain_persisted',
        ),
      ),
    );
    app.step(
      '213-logout-of-an-mcp-chain-meets-the-unique-chain-id',
      presenting('logout', refreshClaims({ jti: jti(4), chain: chainUuid(4) })),
    );
  });

  describe("BFF logout (the auth guard replaced: the claims are the step's)", () => {
    app.step(
      '300-bff-logout-without-an-origin-is-refused',
      session('bff/logout', { origin: null }),
    );
    app.step(
      '301-bff-logout-ends-every-session-of-the-current-version',
      session('bff/logout'),
    );
    app.step(
      '302-version-zero-matches-a-row-with-no-version',
      session('bff/logout'),
      { as: { sub: hex(3), role: 'viewer', session_version: 0 } },
    );
    app.step('303-version-zero-matches-a-row-at-zero', session('bff/logout'), {
      as: { sub: hex(4), role: 'support', session_version: 0 },
    });
    app.step(
      '304-version-zero-leaves-a-row-at-another-version',
      session('bff/logout'),
      { as: { session_version: 0 } },
    );
    app.step(
      '305-a-version-the-admin-moved-past-changes-nothing',
      session('bff/logout'),
      { as: { session_version: 2 } },
    );
    app.step(
      '306-a-session-of-the-mcp-channel-is-refused',
      session('bff/logout'),
      { as: { session_channel: 'mcp' } },
    );
    app.step('307-a-negative-version-is-refused', session('bff/logout'), {
      as: { session_version: -1 },
    });
    app.step('308-a-fractional-version-is-refused', session('bff/logout'), {
      as: { session_version: 3.5 },
    });
    app.step('309-a-version-sent-as-text-is-refused', session('bff/logout'), {
      as: { session_version: '3' },
    });
    app.step(
      '310-claims-without-an-identity-are-refused',
      session('bff/logout'),
      { as: { sub: undefined } },
    );
    app.step(
      '311-a-subject-that-is-not-an-admin-id-is-refused',
      session('bff/logout'),
      { as: { sub: 'recorder-admin' } },
    );
    app.step(
      '312-a-custom-role-is-refused-by-the-role-gate',
      session('bff/logout'),
      { as: { role: 'ops_lead' } },
    );
    app.step('313-the-generation-write-fails', session('bff/logout'), {
      around: withInstalled(app.failOn(UserAdmin, 'updateOne')),
    });
    app.step(
      '314-an-unacknowledged-generation-write-is-a-store-failure',
      session('bff/logout'),
      {
        around: withInstalled(
          app.answerOn(UserAdmin, 'updateOne', { acknowledged: false }),
        ),
      },
    );
    app.step(
      '315-a-generation-write-that-matched-without-a-change-is-a-store-failure',
      session('bff/logout'),
      {
        around: withInstalled(
          app.answerOn(UserAdmin, 'updateOne', {
            acknowledged: true,
            matchedCount: 1,
            modifiedCount: 0,
          }),
        ),
      },
    );
    app.step(
      '316-a-generation-write-that-matched-two-rows-is-a-store-failure',
      session('bff/logout'),
      {
        around: withInstalled(
          app.answerOn(UserAdmin, 'updateOne', {
            acknowledged: true,
            matchedCount: 2,
            modifiedCount: 2,
          }),
        ),
      },
    );
  });

  describe('MCP exchange', () => {
    app.step(
      '400-the-exchange-is-hidden-while-mcp-sessions-are-off',
      exchange('synthetic-access-token-admin-2'),
      { around: withInstalled(accessStandIn) },
    );
    app.step(
      '401-the-exchange-is-hidden-when-the-generation-is-not-valid',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_SESSION_GENERATION: 'not valid!' },
        around: withInstalled(accessStandIn),
      },
    );
    app.step(
      '402-the-exchange-is-hidden-when-the-switch-is-not-exactly-true',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_SESSION_ENABLED: 'TRUE' },
        around: withInstalled(accessStandIn),
      },
    );
    app.step(
      '403-a-body-without-a-token-is-refused-by-the-pipe-even-while-off',
      session('mcp/exchange', { origin: null, body: {} }),
      { around: withInstalled(accessStandIn) },
    );
    app.step('404-an-empty-token-is-refused-by-the-pipe', exchange(''), {
      env: MCP_ON,
      around: withInstalled(accessStandIn),
    });
    app.step(
      '405-a-token-over-8192-characters-is-refused-by-the-pipe',
      exchange('a'.repeat(8193)),
      { env: MCP_ON, around: withInstalled(accessStandIn) },
    );
    app.step(
      '406-the-access-check-refuses-the-token',
      exchange('synthetic-access-token-unknown'),
      { env: MCP_ON, around: withInstalled(accessStandIn) },
    );
    app.step(
      '407-an-access-identity-with-no-admin-is-refused',
      exchange('synthetic-access-token-nobody'),
      { env: MCP_ON, around: withInstalled(accessStandIn) },
    );
    app.step(
      '408-an-access-identity-gets-a-token-for-the-admin-of-that-exact-email',
      exchange('synthetic-access-token-admin-2'),
      { env: MCP_ON, around: withInstalled(accessStandIn) },
    );
    app.step(
      '409-the-answer-says-when-mcp-writes-are-on',
      exchange('synthetic-access-token-admin-2'),
      {
        env: { ...MCP_ON, ADMIN_MCP_WRITES_ENABLED: 'true' },
        around: withInstalled(accessStandIn),
      },
    );
    app.step(
      '410-a-stored-mixed-case-email-is-not-matched',
      exchange('synthetic-access-token-admin-5'),
      { env: MCP_ON, around: withInstalled(accessStandIn) },
    );
    app.step(
      '411-the-admin-read-fails',
      exchange('synthetic-access-token-admin-2'),
      {
        env: MCP_ON,
        around: withInstalled(accessStandIn, app.failOn(UserAdmin, 'findOne')),
      },
    );
    app.step(
      '412-the-real-access-check-refuses-without-a-configuration',
      exchange('synthetic-access-token-admin-2'),
      { env: MCP_ON },
    );
    app.step(
      '413-the-real-access-check-refuses-a-malformed-token',
      exchange('synthetic-access-token-admin-2'),
      { env: { ...MCP_ON, ...ACCESS_CONFIG } },
    );
    app.step(
      '414-the-real-access-check-refuses-a-token-with-no-key-id',
      () => exchange(signedToken({ email: 'admin-2@example.invalid' }, {})),
      { env: { ...MCP_ON, ...ACCESS_CONFIG } },
    );
    app.step(
      '415-a-key-address-that-is-not-https-leaves-the-real-check-unconfigured',
      exchange('synthetic-access-token-admin-2'),
      {
        env: {
          ...MCP_ON,
          ...ACCESS_CONFIG,
          ADMIN_MCP_ACCESS_JWKS_URL:
            'http://access.example.invalid/cdn-cgi/access/certs',
        },
      },
    );
  });
});

/** A refresh with admin 2's token from `origin` (null: no Origin header). */
function presentingFrom(origin: string | null, claims: Row) {
  return () => session('refresh', { origin, token: refreshToken(claims) });
}
