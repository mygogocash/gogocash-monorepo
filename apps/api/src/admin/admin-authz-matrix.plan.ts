import { createHmac } from 'node:crypto';

import { ADMIN_NATIVE_WRITE_CAPABILITIES } from './admin-native-write-capability';
import {
  ADMIN_ACCESS_TOKEN_TYPE,
  ADMIN_ACCESS_TTL,
} from './session/admin-session.service';

/**
 * Inputs of the admin authorization golden matrix: the fixture contract, the
 * fixed test identity, secret and clock, and the dimension plan
 * (packages/workers-kernel/test/fixtures/README.md). Nothing here decides an
 * outcome; admin-authz-matrix.ts runs every planned case through Nest's real
 * guards and records what they answer.
 */

export const ADMIN_AUTHZ_MATRIX_SCHEMA = 'gogocash.admin-authz-matrix.v1';
/** Fixed, public test secret. It signs nothing outside this matrix. */
export const MATRIX_TEST_SECRET = 'test-admin-secret-do-not-use';
/** Fixed clock (seconds). Every token's iat/exp is relative to it. */
export const MATRIX_NOW = 1_790_000_000;

/**
 * The source files whose text decides a recorded answer: the admin guards and
 * the exception filter; the decorators, session flags, maintenance constants
 * and log-URL redaction they read; the W1 controllers, their modules and
 * AdminRoleModule (which decides whether RolesGuard gets AdminRoleService); and
 * the manifest and waves the cases are planned from. The matrix never runs a
 * route handler, so no handler file is listed. Besides the guards, it
 * constructs only Nest's pipeline classes (Reflector, GuardsConsumer,
 * ExceptionsHandler, ExecutionContextHost, and the ForbiddenException that
 * RouterExecutionContext throws when a guard returns false); the API's
 * SanitisedExceptionFilter, built as main.ts builds it; test doubles for the
 * request, the response and each I/O read; and the guards' own dependencies:
 * the real AdminRoleService (listed, with its schema and the built-in role
 * catalog), which reads through the stubbed admin_roles model, and
 * @nestjs/jwt's JwtService, a package rather than a source file here. A class
 * outside that set that a module provides, or a factory or alias provider
 * (useFactory, useExisting), stops the run (UNSUPPORTED_GUARD_DEPENDENCY). A
 * required dependency that nothing provides stops it as
 * UNRESOLVED_GUARD_DEPENDENCY. As in Nest, a value provider is passed as given,
 * unchecked against that set (JwtModule.register's options reach JwtService).
 * An @Optional() dependency that nothing provides is undefined (RolesGuard's
 * AdminRoleService in a module that does not import AdminRoleModule;
 * ROLE_SERVICE_MISMATCH checks that against the manifest).
 */
export const ADMIN_AUTHZ_MATRIX_GENERATED_FROM = [
  'apps/api/src/common/maintenance.guard.ts',
  'apps/api/src/common/maintenance-mode.ts',
  'apps/api/src/common/maintenance.decorators.ts',
  'packages/contracts/src/maintenance.ts',
  'apps/api/src/admin/jwt-auth-admin.guard.ts',
  'apps/api/src/admin/public.decorator.ts',
  'apps/api/src/admin/roles.guard.ts',
  'apps/api/src/admin/roles.decorator.ts',
  'apps/api/src/admin/money-approval.ts',
  'apps/api/src/admin/admin-native-write-capability.ts',
  'apps/api/src/admin/admin-mcp-write.ts',
  'apps/api/src/admin/permissions.decorator.ts',
  'apps/api/src/admin/session/admin-native-session.ts',
  'apps/api/src/admin/session/admin-mcp-session.ts',
  'apps/api/src/admin/session/admin-session.service.ts',
  'apps/api/src/admin/roles/admin-role.module.ts',
  'apps/api/src/admin/roles/admin-role.service.ts',
  'apps/api/src/admin/roles/admin-role.schema.ts',
  'apps/api/src/admin/roles/built-in-admin-roles.ts',
  'apps/api/src/admin/user-admin/schemas/user-admin.schema.ts',
  'apps/api/src/common/sanitised-exception.filter.ts',
  'apps/api/src/common/sanitise-log-url.ts',
  'apps/api/src/app.module.ts',
  'apps/api/src/admin/admin.module.ts',
  'apps/api/src/admin/admin.controller.ts',
  'apps/api/src/app-chrome/app-chrome.module.ts',
  'apps/api/src/app-chrome/admin-app-chrome.controller.ts',
  'apps/api/src/app-open-popup/app-open-popup.module.ts',
  'apps/api/src/app-open-popup/app-open-popup-admin.controller.ts',
  'apps/api/src/auth-provider-availability/auth-provider-availability.module.ts',
  'apps/api/src/auth-provider-availability/admin-auth-provider-availability.controller.ts',
  'apps/api/src/countries/countries.module.ts',
  'apps/api/src/countries/admin-countries.controller.ts',
  'apps/api/src/flash-sale/flash-sale.module.ts',
  'apps/api/src/flash-sale/flash-sale-admin.controller.ts',
  'apps/api/src/floating-widget/floating-widget.module.ts',
  'apps/api/src/floating-widget/floating-widget-admin.controller.ts',
  'apps/api/src/home-layout/home-layout.module.ts',
  'apps/api/src/home-layout/admin-home-layout.controller.ts',
  'apps/api/src/market-availability/market-availability.module.ts',
  'apps/api/src/market-availability/admin-market-availability.controller.ts',
  'packages/api-contract/waves.json',
  'packages/api-contract/route-manifest.json',
].join(', ');

/**
 * The only environment the guards read, besides the signing secret. Every key
 * is unset before each case: WITHDRAW_APPROVAL_ACCOUNTANT_ONLY is read by the
 * @MoneyApproval branch, which no W1 op declares, so it is pinned unset.
 */
export const MATRIX_ENV_KEYS = [
  'MAINTENANCE_MODE_ENABLED',
  'MAINTENANCE_RETRY_AFTER_SECONDS',
  'ADMIN_NATIVE_SESSION_ENABLED',
  'ADMIN_NATIVE_SESSION_GENERATION',
  'ADMIN_MCP_SESSION_ENABLED',
  'ADMIN_MCP_SESSION_GENERATION',
  'ADMIN_NATIVE_WRITES_ENABLED',
  'ADMIN_NATIVE_WRITE_CAPABILITIES',
  'ADMIN_MCP_WRITES_ENABLED',
  'WITHDRAW_APPROVAL_ACCOUNTANT_ONLY',
] as const;
/** Set by the harness to MATRIX_TEST_SECRET for the run. */
export const MATRIX_SECRET_ENV_KEY = 'JWT_ADMIN_SECRET';

export type MatrixEnvKey = (typeof MATRIX_ENV_KEYS)[number];
export type MatrixEnv = Partial<Record<MatrixEnvKey, string>>;

export type MatrixAdminRow = {
  _id: string;
  email: string;
  username: string;
  role?: string | null;
  session_version?: number;
  scope?: Record<string, unknown>;
};

export type MatrixAdminRoleRow = {
  roleId: string;
  system: false;
  permissions: string[];
};

export type MatrixExpectation =
  | {
      outcome: 'deny';
      status: number;
      body: Record<string, unknown>;
      headers: Record<string, string>;
    }
  | { outcome: 'allow'; user: Record<string, unknown> };

export type AdminAuthzMatrixCase = {
  id: string;
  op: { method: string; path: string; index: number };
  request: { method: string; authorization: string | null };
  env: MatrixEnv;
  db: {
    useradmin: 'missing' | 'read-error' | MatrixAdminRow;
    /** 'read-error': the admin_roles read rejects. */
    adminRoles: MatrixAdminRoleRow[] | 'read-error';
  };
  expect: MatrixExpectation;
};

export type AdminAuthzMatrix = {
  schema: typeof ADMIN_AUTHZ_MATRIX_SCHEMA;
  generatedFrom: string;
  cases: AdminAuthzMatrixCase[];
};

/** The route facts the plan reads: the op and its @RequirePermission list. */
export type MatrixPlanRoute = {
  op: string;
  method: string;
  path: string;
  permissions: string[];
};

export type PlannedCase = Omit<AdminAuthzMatrixCase, 'expect' | 'op'>;

// ---------------------------------------------------------------------------
// Case plan (README "Dimension plan").
// ---------------------------------------------------------------------------

const ADMIN_ID = '64f0c0ffee0000000000a001';
const OTHER_ADMIN_ID = '64f0c0ffee0000000000a002';
const ADMIN_EMAIL = 'matrix-admin@example.test';
const ADMIN_USERNAME = 'matrix-admin';
const NATIVE_GENERATION = 'native-gen-1';
const MCP_GENERATION = 'mcp-gen-1';
const CUSTOM_ROLE_ID = 'matrix_custom_role';
const UNRELATED_PERMISSION = 'dashboard:view';
const ISSUED_AT = MATRIX_NOW - 60;
const ABSENT = Symbol('absent');

type Channel = 'web' | 'native' | 'mcp';
type Claims = Record<string, unknown>;
type ClaimOverrides = Record<string, unknown>;
type TokenAlgorithm = 'HS256' | 'HS384' | 'HS512' | 'none';

function base64url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/** HS JWT minted byte-for-byte deterministically (no clock, no library). */
function mint(
  payload: Claims,
  { alg = 'HS256', secret = MATRIX_TEST_SECRET } = {} as {
    alg?: TokenAlgorithm;
    secret?: string;
  },
): string {
  const signingInput = `${base64url(JSON.stringify({ alg, typ: 'JWT' }))}.${base64url(JSON.stringify(payload))}`;
  if (alg === 'none') return `${signingInput}.`;
  const hash = { HS256: 'sha256', HS384: 'sha384', HS512: 'sha512' }[alg];
  return `${signingInput}.${createHmac(hash, secret).update(signingInput).digest('base64url')}`;
}

/** The access-token claims AdminSessionService.issueTokens signs. */
function claims(
  channel: string,
  role: string | null | undefined,
  overrides: ClaimOverrides = {},
): Claims {
  const out: Claims = {
    sub: ADMIN_ID,
    typ: ADMIN_ACCESS_TOKEN_TYPE,
    session_channel: channel,
    email: ADMIN_EMAIL,
    username: ADMIN_USERNAME,
  };
  if (role !== undefined) out.role = role;
  out.session_version = 0;
  if (channel === 'native') out.session_generation = NATIVE_GENERATION;
  if (channel === 'mcp') out.session_generation = MCP_GENERATION;
  out.iat = ISSUED_AT;
  out.exp = ISSUED_AT + ADMIN_ACCESS_TTL;
  for (const [key, value] of Object.entries(overrides)) {
    if (value === ABSENT) delete out[key];
    else out[key] = value;
  }
  // jsonwebtoken writes iat/exp last; keep that order for overrides too.
  for (const key of ['iat', 'exp']) {
    if (key in out) {
      const value = out[key];
      delete out[key];
      out[key] = value;
    }
  }
  return out;
}

function bearer(payload: Claims, options?: Parameters<typeof mint>[1]) {
  return `Bearer ${mint(payload, options)}`;
}

function adminRow(
  role: string | null | undefined,
  extra: Record<string, unknown> = {},
): MatrixAdminRow {
  const row: MatrixAdminRow = {
    _id: ADMIN_ID,
    email: ADMIN_EMAIL,
    username: ADMIN_USERNAME,
  };
  if (role !== undefined) row.role = role;
  row.session_version = 0;
  for (const [key, value] of Object.entries(extra)) {
    if (value === ABSENT) delete row[key as keyof MatrixAdminRow];
    else (row as Record<string, unknown>)[key] = value;
  }
  return row;
}

function customRole(permissions: string[]): MatrixAdminRoleRow {
  return { roleId: CUSTOM_ROLE_ID, system: false, permissions };
}

const ENV_LABELS: Record<MatrixEnvKey, string> = {
  MAINTENANCE_MODE_ENABLED: 'maintenance',
  MAINTENANCE_RETRY_AFTER_SECONDS: 'retry-after',
  ADMIN_NATIVE_SESSION_ENABLED: 'native',
  ADMIN_NATIVE_SESSION_GENERATION: 'native-gen',
  ADMIN_MCP_SESSION_ENABLED: 'mcp',
  ADMIN_MCP_SESSION_GENERATION: 'mcp-gen',
  ADMIN_NATIVE_WRITES_ENABLED: 'native-writes',
  ADMIN_NATIVE_WRITE_CAPABILITIES: 'native-caps',
  ADMIN_MCP_WRITES_ENABLED: 'mcp-writes',
  WITHDRAW_APPROVAL_ACCOUNTANT_ONLY: 'withdraw-accountant',
};

function envLabel(env: MatrixEnv): string {
  const parts = MATRIX_ENV_KEYS.filter((key) => key in env).map((key) => {
    const value = env[key];
    const shown = /^[A-Za-z0-9._:-]+$/.test(value)
      ? value
      : JSON.stringify(value);
    return `${ENV_LABELS[key]}=${shown}`;
  });
  return parts.length ? parts.join(',') : 'default';
}

type Variant = {
  channel: Channel | 'none';
  /** The request method when it is not the route's own: HEAD, which Express sends to a GET handler. */
  method?: 'HEAD';
  token?: string;
  role: string;
  claim?: string;
  row?: string;
  env?: MatrixEnv;
  authorization: string | null;
  useradmin?: AdminAuthzMatrixCase['db']['useradmin'];
  adminRoles?: MatrixAdminRoleRow[] | 'read-error';
};

function roleLabel(role: string | null | undefined): string {
  if (role === undefined) return '(absent)';
  if (role === null) return '(null)';
  if (role === '') return '(empty)';
  return role;
}

const NATIVE_ON: MatrixEnv = {
  ADMIN_NATIVE_SESSION_ENABLED: 'true',
  ADMIN_NATIVE_SESSION_GENERATION: NATIVE_GENERATION,
};
const MCP_ON: MatrixEnv = {
  ADMIN_MCP_SESSION_ENABLED: 'true',
  ADMIN_MCP_SESSION_GENERATION: MCP_GENERATION,
};

/**
 * Every variant for one op. The guards decide the outcome; the plan only
 * chooses inputs, so reads and writes get the same variants (a read under
 * "native writes on" proves the flag does not touch reads).
 */
function planVariants(
  route: MatrixPlanRoute,
  allW1Permissions: string[],
): Variant[] {
  const held = route.permissions.length ? route.permissions : allW1Permissions;
  const heldLabel = `custom[${held.join('+')}]`;
  const lackingLabel = `custom[${UNRELATED_PERMISSION}]`;
  const variants: Variant[] = [];
  const add = (variant: Variant) => variants.push(variant);
  const webAs = (
    role: string | null | undefined,
    overrides: ClaimOverrides = {},
  ) => bearer(claims('web', role, overrides));

  // Web: every role name, against a fresh token for the same role.
  const webRoles: (string | null | undefined)[] = [
    'viewer',
    'support',
    'approver',
    'superadmin',
    'super_admin',
    'admin',
    'editor',
    'accountant',
    undefined,
    null,
    '',
    'ghost-role',
    'Superadmin',
    'constructor',
    '__proto__',
  ];
  for (const role of webRoles) {
    add({
      channel: 'web',
      role: roleLabel(role),
      authorization: webAs(role),
      useradmin: adminRow(role),
    });
  }
  add({
    channel: 'web',
    role: heldLabel,
    authorization: webAs(CUSTOM_ROLE_ID),
    useradmin: adminRow(CUSTOM_ROLE_ID),
    adminRoles: [customRole(held)],
  });
  add({
    channel: 'web',
    role: lackingLabel,
    authorization: webAs(CUSTOM_ROLE_ID),
    useradmin: adminRow(CUSTOM_ROLE_ID),
    adminRoles: [customRole([UNRELATED_PERMISSION])],
  });
  add({
    channel: 'web',
    role: 'custom(no admin_roles row)',
    authorization: webAs(CUSTOM_ROLE_ID),
    useradmin: adminRow(CUSTOM_ROLE_ID),
  });
  // admin_roles.roleId is a trimmed String path, so mongoose trims the
  // lookup: a custom id stored with spaces in useradmins still finds its role.
  add({
    channel: 'web',
    role: `${heldLabel}(padded id)`,
    authorization: webAs(` ${CUSTOM_ROLE_ID} `),
    useradmin: adminRow(` ${CUSTOM_ROLE_ID} `),
    adminRoles: [customRole(held)],
  });
  // admin_roles unreadable: a lookup that runs rejects, so the API answers 500;
  // an op that never looks a custom role up answers as it does without the read.
  add({
    channel: 'web',
    role: heldLabel,
    row: 'admin_roles:read-error',
    authorization: webAs(CUSTOM_ROLE_ID),
    useradmin: adminRow(CUSTOM_ROLE_ID),
    adminRoles: 'read-error',
  });

  // A signed `permissions` claim (issued tokens carry none): it replaces the
  // admin_roles lookup for custom roles and never lifts a built-in role.
  const claimCases: {
    role: string;
    claim: string;
    value: unknown;
    adminRoles: MatrixAdminRoleRow[];
    dbRole: string;
  }[] = [
    {
      role: heldLabel,
      claim: `permissions[${UNRELATED_PERMISSION}]`,
      value: [UNRELATED_PERMISSION],
      adminRoles: [customRole(held)],
      dbRole: CUSTOM_ROLE_ID,
    },
    {
      role: lackingLabel,
      claim: `permissions[${held.join('+')}]`,
      value: [...held],
      adminRoles: [customRole([UNRELATED_PERMISSION])],
      dbRole: CUSTOM_ROLE_ID,
    },
    {
      role: 'ghost-role',
      claim: `permissions[${held.join('+')}]`,
      value: [...held],
      adminRoles: [],
      dbRole: 'ghost-role',
    },
    {
      role: '__proto__',
      claim: `permissions[${held.join('+')}]`,
      value: [...held],
      adminRoles: [],
      dbRole: '__proto__',
    },
    {
      role: 'viewer',
      claim: `permissions[${held.join('+')}]`,
      value: [...held],
      adminRoles: [],
      dbRole: 'viewer',
    },
    {
      role: heldLabel,
      claim: 'permissions[]',
      value: [],
      adminRoles: [customRole(held)],
      dbRole: CUSTOM_ROLE_ID,
    },
    {
      role: heldLabel,
      claim: 'permissions[1,null]',
      value: [1, null],
      adminRoles: [customRole(held)],
      dbRole: CUSTOM_ROLE_ID,
    },
    {
      role: lackingLabel,
      claim: 'permissions(string)',
      value: held.join(','),
      adminRoles: [customRole([UNRELATED_PERMISSION])],
      dbRole: CUSTOM_ROLE_ID,
    },
    // Strings and non-strings: only the strings count, and they replace the lookup.
    {
      role: lackingLabel,
      claim: `permissions[${held.join('+')}+7]`,
      value: [...held, 7],
      adminRoles: [customRole([UNRELATED_PERMISSION])],
      dbRole: CUSTOM_ROLE_ID,
    },
    {
      role: 'superadmin',
      claim: `permissions[${UNRELATED_PERMISSION}]`,
      value: [UNRELATED_PERMISSION],
      adminRoles: [],
      dbRole: 'superadmin',
    },
  ];
  for (const entry of claimCases) {
    add({
      channel: 'web',
      role: entry.role,
      claim: entry.claim,
      authorization: webAs(entry.dbRole, { permissions: entry.value }),
      useradmin: adminRow(entry.dbRole),
      adminRoles: entry.adminRoles,
    });
  }

  // The database role is authoritative over the signed one.
  add({
    channel: 'web',
    token: 'role-claim:superadmin',
    role: 'viewer',
    authorization: webAs('superadmin'),
    useradmin: adminRow('viewer'),
  });
  add({
    channel: 'web',
    token: 'role-claim:viewer',
    role: 'superadmin',
    authorization: webAs('viewer'),
    useradmin: adminRow('superadmin'),
  });

  // Authorization header and token shape (superadmin row throughout).
  const valid = claims('web', 'superadmin');
  const shapes: {
    token: string;
    channel: Channel | 'none';
    header: string | null;
  }[] = [
    { token: 'absent', channel: 'none', header: null },
    {
      token: 'basic-scheme',
      channel: 'none',
      header: 'Basic bWF0cml4OmFkbWlu',
    },
    {
      token: 'lowercase-bearer',
      channel: 'web',
      header: `bearer ${mint(valid)}`,
    },
    { token: 'bearer-no-space', channel: 'none', header: 'Bearer' },
    { token: 'bearer-empty', channel: 'none', header: 'Bearer ' },
    { token: 'double-space', channel: 'web', header: `Bearer  ${mint(valid)}` },
    { token: 'malformed', channel: 'none', header: 'Bearer not-a-jwt' },
    {
      token: 'three-garbage-segments',
      channel: 'none',
      header: 'Bearer a.b.c',
    },
    {
      token: 'bad-signature',
      channel: 'web',
      header: bearer(valid, { secret: 'not-the-admin-secret' }),
    },
    {
      token: 'alg-none',
      channel: 'web',
      header: bearer(valid, { alg: 'none' }),
    },
    {
      token: 'alg-hs384',
      channel: 'web',
      header: bearer(valid, { alg: 'HS384' }),
    },
    {
      token: 'alg-hs512',
      channel: 'web',
      header: bearer(valid, { alg: 'HS512' }),
    },
    {
      token: 'expired',
      channel: 'web',
      header: webAs('superadmin', { exp: MATRIX_NOW - 1 }),
    },
    {
      token: 'exp-equals-now',
      channel: 'web',
      header: webAs('superadmin', { exp: MATRIX_NOW }),
    },
    {
      token: 'exp-absent',
      channel: 'web',
      header: webAs('superadmin', { exp: ABSENT }),
    },
    {
      token: 'nbf-future',
      channel: 'web',
      header: webAs('superadmin', { nbf: MATRIX_NOW + 60 }),
    },
    {
      token: 'typ-absent',
      channel: 'web',
      header: webAs('superadmin', { typ: ABSENT }),
    },
    {
      token: 'typ-refresh',
      channel: 'web',
      header: webAs('superadmin', { typ: 'admin_refresh' }),
    },
    {
      token: 'channel-absent',
      channel: 'none',
      header: webAs('superadmin', { session_channel: ABSENT }),
    },
    {
      token: 'channel-unknown',
      channel: 'none',
      header: webAs('superadmin', { session_channel: 'desktop' }),
    },
    {
      token: 'channel-uppercase',
      channel: 'none',
      header: webAs('superadmin', { session_channel: 'WEB' }),
    },
  ];
  for (const shape of shapes) {
    add({
      channel: shape.channel,
      token: shape.token,
      role: 'superadmin',
      authorization: shape.header,
      useradmin: adminRow('superadmin'),
    });
  }

  // Subject claim.
  const subjects: { token: string; sub: unknown }[] = [
    { token: 'sub:not-an-objectid', sub: 'not-an-object-id' },
    { token: 'sub:absent', sub: ABSENT },
    { token: 'sub:number', sub: 12345 },
    { token: 'sub:12-chars', sub: 'aaaaaaaaaaaa' },
    { token: 'sub:23-hex', sub: ADMIN_ID.slice(1) },
    { token: 'sub:uppercase-hex', sub: ADMIN_ID.toUpperCase() },
    { token: 'sub:padded', sub: `  ${ADMIN_ID}  ` },
    { token: 'sub:other-admin', sub: OTHER_ADMIN_ID },
    // Not strings: a stringified id is still the id (String(sub)), anything else is not.
    { token: 'sub:array-of-id', sub: [ADMIN_ID] },
    { token: 'sub:object-with-id', sub: { id: ADMIN_ID } },
  ];
  for (const subject of subjects) {
    add({
      channel: 'web',
      token: subject.token,
      role: 'superadmin',
      authorization: webAs('superadmin', { sub: subject.sub }),
      useradmin: adminRow('superadmin'),
    });
  }
  // The subject is checked before the row is read: an invalid id is 401 even when the read would fail.
  add({
    channel: 'web',
    token: 'sub:not-an-objectid',
    role: 'superadmin',
    row: 'read-error',
    authorization: webAs('superadmin', { sub: 'not-an-object-id' }),
    useradmin: 'read-error',
  });

  // Row state and session_version.
  add({
    channel: 'web',
    role: 'superadmin',
    row: 'missing',
    authorization: webAs('superadmin'),
    useradmin: 'missing',
  });
  add({
    channel: 'web',
    role: 'superadmin',
    row: 'read-error',
    authorization: webAs('superadmin'),
    useradmin: 'read-error',
  });
  const versions: { label: string; token: unknown; db: unknown }[] = [
    { label: 'token=absent,db=absent', token: ABSENT, db: ABSENT },
    { label: 'token=0,db=absent', token: 0, db: ABSENT },
    { label: 'token=absent,db=0', token: ABSENT, db: 0 },
    { label: 'token=3,db=3', token: 3, db: 3 },
    { label: 'token=2,db=3', token: 2, db: 3 },
    { label: 'token=3,db=2', token: 3, db: 2 },
    { label: 'token=absent,db=1', token: ABSENT, db: 1 },
    { label: 'token="3",db=3', token: '3', db: 3 },
    { label: 'token=1.5,db=1.5', token: 1.5, db: 1.5 },
    { label: 'token=-1,db=-1', token: -1, db: -1 },
    { label: 'token=null,db=0', token: null, db: 0 },
  ];
  for (const version of versions) {
    add({
      channel: 'web',
      role: 'superadmin',
      row: `session_version:${version.label}`,
      authorization: webAs('superadmin', { session_version: version.token }),
      useradmin: adminRow('superadmin', { session_version: version.db }),
    });
  }
  const scopes: { label: string; scope: Record<string, unknown> }[] = [
    { label: 'hq', scope: { kind: 'hq' } },
    { label: 'country[TH]', scope: { kind: 'country', countryCodes: ['TH'] } },
    { label: 'region[sea]', scope: { kind: 'region', regionIds: ['sea'] } },
    { label: 'empty-object', scope: {} },
    { label: 'unknown-kind', scope: { kind: 'planet' } },
  ];
  for (const entry of scopes) {
    add({
      channel: 'web',
      role: 'superadmin',
      row: `scope:${entry.label}`,
      authorization: webAs('superadmin'),
      useradmin: adminRow('superadmin', { scope: entry.scope }),
    });
  }

  // Native and MCP channels.
  const allCapabilities = Object.values(ADMIN_NATIVE_WRITE_CAPABILITIES).join(
    ',',
  );
  for (const channel of ['native', 'mcp'] as const) {
    const on = channel === 'native' ? NATIVE_ON : MCP_ON;
    const flag =
      channel === 'native'
        ? 'ADMIN_NATIVE_SESSION_ENABLED'
        : 'ADMIN_MCP_SESSION_ENABLED';
    const generationKey =
      channel === 'native'
        ? 'ADMIN_NATIVE_SESSION_GENERATION'
        : 'ADMIN_MCP_SESSION_GENERATION';
    const generation =
      channel === 'native' ? NATIVE_GENERATION : MCP_GENERATION;
    const writesKey =
      channel === 'native'
        ? 'ADMIN_NATIVE_WRITES_ENABLED'
        : 'ADMIN_MCP_WRITES_ENABLED';
    const as = (
      role: string | null | undefined,
      overrides: ClaimOverrides = {},
    ) => bearer(claims(channel, role, overrides));

    const sessionEnvs: MatrixEnv[] = [
      {},
      { [flag]: 'true' },
      { [flag]: 'TRUE', [generationKey]: generation },
      { [flag]: '1', [generationKey]: generation },
      { [flag]: 'true', [generationKey]: ` ${generation} ` },
    ];
    for (const env of sessionEnvs) {
      add({
        channel,
        role: 'superadmin',
        env,
        authorization: as('superadmin'),
        useradmin: adminRow('superadmin'),
      });
    }
    add({
      channel,
      token: 'generation:invalid-pattern',
      role: 'superadmin',
      env: { [flag]: 'true', [generationKey]: 'bad gen!' },
      authorization: as('superadmin', { session_generation: 'bad gen!' }),
      useradmin: adminRow('superadmin'),
    });
    add({
      channel,
      token: 'generation:mismatch',
      role: 'superadmin',
      env: on,
      authorization: as('superadmin', { session_generation: 'previous-gen' }),
      useradmin: adminRow('superadmin'),
    });
    add({
      channel,
      token: 'generation:absent',
      role: 'superadmin',
      env: on,
      authorization: as('superadmin', { session_generation: ABSENT }),
      useradmin: adminRow('superadmin'),
    });
    // Only a string generation can match; a number or an array is off, though it stringifies to the generation.
    add({
      channel,
      token: 'generation:number',
      role: 'superadmin',
      env: on,
      authorization: as('superadmin', { session_generation: 7 }),
      useradmin: adminRow('superadmin'),
    });
    add({
      channel,
      token: 'generation:array',
      role: 'superadmin',
      env: on,
      authorization: as('superadmin', { session_generation: [generation] }),
      useradmin: adminRow('superadmin'),
    });

    const writeEnvs: MatrixEnv[] = [
      on,
      { ...on, [writesKey]: 'true' },
      { ...on, [writesKey]: 'TRUE' },
    ];
    if (channel === 'native') {
      writeEnvs.push(
        {
          ...on,
          [writesKey]: 'true',
          ADMIN_NATIVE_WRITE_CAPABILITIES: allCapabilities,
        },
        {
          ...on,
          [writesKey]: 'true',
          ADMIN_NATIVE_WRITE_CAPABILITIES: 'point.grant',
        },
        { ...on, ADMIN_NATIVE_WRITE_CAPABILITIES: allCapabilities },
      );
    }
    const channelRoles: (string | undefined)[] = [
      'superadmin',
      'support',
      'viewer',
      undefined,
      'ghost-role',
    ];
    for (const env of writeEnvs) {
      for (const role of channelRoles) {
        add({
          channel,
          role: roleLabel(role),
          env,
          authorization: as(role),
          useradmin: adminRow(role),
        });
      }
      add({
        channel,
        role: heldLabel,
        env,
        authorization: as(CUSTOM_ROLE_ID),
        useradmin: adminRow(CUSTOM_ROLE_ID),
        adminRoles: [customRole(held)],
      });
    }

    // Ordering: channel checks run before the row read, operation checks
    // after the row and session_version checks.
    add({
      channel,
      role: 'superadmin',
      row: 'read-error',
      authorization: as('superadmin'),
      useradmin: 'read-error',
    });
    for (const env of [on, { ...on, [writesKey]: 'true' }]) {
      add({
        channel,
        role: 'superadmin',
        row: 'missing',
        env,
        authorization: as('superadmin'),
        useradmin: 'missing',
      });
      add({
        channel,
        role: 'superadmin',
        row: 'read-error',
        env,
        authorization: as('superadmin'),
        useradmin: 'read-error',
      });
      add({
        channel,
        role: 'superadmin',
        row: 'session_version:token=0,db=1',
        env,
        authorization: as('superadmin'),
        useradmin: adminRow('superadmin', { session_version: 1 }),
      });
    }
  }

  // Maintenance window: refuses writes before any auth runs.
  const maintenanceEnvs: MatrixEnv[] = [
    { MAINTENANCE_MODE_ENABLED: '1' },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: '120' },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: '3600' },
    {
      MAINTENANCE_MODE_ENABLED: '1',
      MAINTENANCE_RETRY_AFTER_SECONDS: '999999',
    },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: '0' },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: '07' },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: 'abc' },
    { MAINTENANCE_MODE_ENABLED: '1', MAINTENANCE_RETRY_AFTER_SECONDS: '' },
    { MAINTENANCE_MODE_ENABLED: 'true' },
    { MAINTENANCE_MODE_ENABLED: '0' },
  ];
  for (const env of maintenanceEnvs) {
    add({
      channel: 'web',
      role: 'superadmin',
      env,
      authorization: webAs('superadmin'),
      useradmin: adminRow('superadmin'),
    });
  }
  const maintenanceOn: MatrixEnv = { MAINTENANCE_MODE_ENABLED: '1' };
  add({
    channel: 'none',
    token: 'absent',
    role: 'superadmin',
    env: maintenanceOn,
    authorization: null,
    useradmin: adminRow('superadmin'),
  });
  add({
    channel: 'web',
    token: 'bad-signature',
    role: 'superadmin',
    env: maintenanceOn,
    authorization: bearer(valid, { secret: 'not-the-admin-secret' }),
    useradmin: adminRow('superadmin'),
  });
  add({
    channel: 'web',
    role: 'viewer',
    env: maintenanceOn,
    authorization: webAs('viewer'),
    useradmin: adminRow('viewer'),
  });
  add({
    channel: 'web',
    role: 'superadmin',
    row: 'read-error',
    env: maintenanceOn,
    authorization: webAs('superadmin'),
    useradmin: 'read-error',
  });
  add({
    channel: 'native',
    role: 'superadmin',
    env: { ...maintenanceOn, ...NATIVE_ON },
    authorization: bearer(claims('native', 'superadmin')),
    useradmin: adminRow('superadmin'),
  });
  add({
    channel: 'mcp',
    role: 'superadmin',
    env: { ...maintenanceOn, ...MCP_ON, ADMIN_MCP_WRITES_ENABLED: 'true' },
    authorization: bearer(claims('mcp', 'superadmin')),
    useradmin: adminRow('superadmin'),
  });

  // HEAD: Express routes it to a GET handler, so the guards see HEAD. It is a
  // safe read to MaintenanceGuard and to the operation check, like GET.
  if (route.method === 'GET') {
    add({
      channel: 'web',
      method: 'HEAD',
      role: 'superadmin',
      authorization: webAs('superadmin'),
      useradmin: adminRow('superadmin'),
    });
    add({
      channel: 'none',
      method: 'HEAD',
      token: 'absent',
      role: 'superadmin',
      authorization: null,
      useradmin: adminRow('superadmin'),
    });
    add({
      channel: 'web',
      method: 'HEAD',
      role: 'superadmin',
      env: maintenanceOn,
      authorization: webAs('superadmin'),
      useradmin: adminRow('superadmin'),
    });
  }
  return variants;
}

function caseId(route: MatrixPlanRoute, variant: Variant): string {
  return [
    route.op,
    variant.channel,
    ...(variant.method ? [`method=${variant.method}`] : []),
    ...(variant.token ? [`token=${variant.token}`] : []),
    `role=${variant.role}`,
    ...(variant.claim ? [`claim=${variant.claim}`] : []),
    `row=${variant.row ?? 'ok'}`,
    `env=${envLabel(variant.env ?? {})}`,
  ].join('|');
}

/** Every planned case for one op, ids built, inputs complete. */
export function planAdminAuthzCases(
  route: MatrixPlanRoute,
  allW1Permissions: string[],
): PlannedCase[] {
  return planVariants(route, allW1Permissions).map((variant) => ({
    id: caseId(route, variant),
    request: {
      method: variant.method ?? route.method,
      authorization: variant.authorization,
    },
    env: variant.env ?? {},
    db: {
      useradmin: variant.useradmin ?? adminRow('superadmin'),
      adminRoles: variant.adminRoles ?? [],
    },
  }));
}
