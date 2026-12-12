import { ForbiddenException, Logger } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readTrustedDeploymentEnvironment } from '../../customer-billing/revenuecat-deployment-environment';
import type { AdminMcpCatalogRoute } from '../admin-mcp-route-catalog';

/**
 * Sensitive-action gate for the Admin MCP (money, admin access, member
 * outreach).
 *
 * The route catalog lists these routes but the guard keeps them closed unless
 * every one of these holds, checked on each request:
 *
 * 1. ADMIN_MCP_WRITES_ENABLED is "true" (checked by the guard).
 * 2. This action's own switch, ADMIN_MCP_ACTION_<ACTION>, is exactly "true".
 *    Every switch is off unless set; they are per action, never global.
 * 3. The API is a preview or staging deployment, as the platform attests it
 *    (readTrustedDeploymentEnvironment). Production, or an environment that
 *    cannot be told, is refused whatever the switches say.
 * 4. The request carries `x-admin-mcp-approval`: a token the MCP Worker signs
 *    with ADMIN_MCP_APPROVAL_SECRET only after the signed-in admin approved
 *    this exact call on the Worker's approval page behind Cloudflare Access.
 *    It binds the action, method, concrete path, a hash of the body, the
 *    admin's email and a 10-minute expiry, and is used once. A model cannot
 *    produce it, so text injected into a tool result cannot steer a payout.
 * 5. For actions that carry an amount in the body, the amount is at most
 *    ADMIN_MCP_ACTION_MAX_<ACTION>; with no cap set the action is refused.
 *
 * The route's own guards still run after this one: RBAC and permissions
 * (`withdraw:approve`, `adminUsers:manage`, …), the Accountant-only and
 * two-person rules on money approvals, market scope and the route's activity
 * record. Each allowed call also writes one `admin_mcp.sensitive_call` log
 * line naming the admin, action, route, body hash and approval nonce.
 *
 * Kept under admin/payout* so the founder lock (scripts/risk-tier.config.json)
 * covers any change to it.
 */

const ADMIN_MCP_ACTION_FLAG_PREFIX = 'ADMIN_MCP_ACTION_';
const ADMIN_MCP_ACTION_MAX_PREFIX = 'ADMIN_MCP_ACTION_MAX_';
const ADMIN_MCP_APPROVAL_SECRET_FLAG = 'ADMIN_MCP_APPROVAL_SECRET';
export const ADMIN_MCP_APPROVAL_HEADER = 'x-admin-mcp-approval';

export const ADMIN_MCP_ACTION_OFF_CODE = 'ADMIN_MCP_ACTION_OFF';
export const ADMIN_MCP_ACTION_PRODUCTION_CODE = 'ADMIN_MCP_ACTION_PRODUCTION';
export const ADMIN_MCP_ACTION_UNAPPROVED_CODE = 'ADMIN_MCP_ACTION_UNAPPROVED';
export const ADMIN_MCP_ACTION_OVER_LIMIT_CODE = 'ADMIN_MCP_ACTION_OVER_LIMIT';

/** Deployments where a sensitive MCP action may run at all. */
const ADMIN_MCP_ACTION_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'preview',
  'staging',
]);

/** Actions whose calls must carry an amount under the action's cap. */
const ADMIN_MCP_CAPPED_ACTIONS: ReadonlySet<string> = new Set([
  'wallet_adjust',
  'conversion_add',
  'points_grant',
  'rewards_give',
]);

type BodyAmount =
  | { kind: 'none' }
  | { kind: 'amount'; micro: bigint }
  | { kind: 'missing' };

const DECIMAL = /^-?\d{1,15}(?:\.\d{1,6})?$/;

/**
 * A decimal amount (number or string, up to 6 decimals) as an exact count of
 * millionths, its sign dropped; null for anything else. The Worker
 * (packages/admin-mcp/src/actions.ts amountMicro) parses the same way, so the
 * cap is never compared in floating point.
 */
export function adminMcpAmountMicro(value: unknown): bigint | null {
  const text =
    typeof value === 'number' && Number.isFinite(value)
      ? String(value)
      : typeof value === 'string'
        ? value.trim()
        : '';
  if (!DECIMAL.test(text)) return null;
  const [whole, fraction = ''] = text.replace('-', '').split('.');
  return BigInt(whole) * 1_000_000n + BigInt(fraction.padEnd(6, '0'));
}

const APPROVAL_MAX_AGE_SECONDS = 600;
const MIN_SECRET_LENGTH = 32;
const NONCE_PATTERN = /^[a-f0-9]{32,64}$/;

type Env = Readonly<Record<string, string | undefined>>;

export type AdminMcpApprovalClaims = {
  a: string;
  m: string;
  p: string;
  h: string;
  e: string;
  x: number;
  n: string;
};

const logger = new Logger('AdminMcpSensitiveGate');

/** Remembered approval nonces, so a token is used once per API instance. */
const usedNonces = new Map<string, number>();

export function resetUsedAdminMcpApprovals(): void {
  usedNonces.clear();
}

function refuse(body: { code: string; message: string }): never {
  throw new ForbiddenException({ statusCode: 403, ...body });
}

function adminMcpActionFlag(action: string): string {
  return `${ADMIN_MCP_ACTION_FLAG_PREFIX}${action.toUpperCase()}`;
}

function adminMcpActionMaxFlag(action: string): string {
  return `${ADMIN_MCP_ACTION_MAX_PREFIX}${action.toUpperCase()}`;
}

/** JSON with object keys sorted at every depth; the Worker hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, inner]) => `${JSON.stringify(key)}:${canonicalJson(inner)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

export function adminMcpBodyHash(body: unknown): string {
  return createHash('sha256')
    .update(canonicalJson(body ?? {}))
    .digest('hex');
}

function base64UrlDecode(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  return Buffer.from(value, 'base64url');
}

/** Verifies the token's signature and shape; null when either is wrong. */
function verifyAdminMcpApproval(
  token: unknown,
  secret: string,
): AdminMcpApprovalClaims | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const expected = createHmac('sha256', secret)
    .update(`${parts[0]}.${parts[1]}`)
    .digest();
  const given = base64UrlDecode(parts[2]);
  if (
    !given ||
    given.length !== expected.length ||
    !timingSafeEqual(given, expected)
  ) {
    return null;
  }
  const payload = base64UrlDecode(parts[1]);
  if (!payload) return null;
  let claims: Partial<AdminMcpApprovalClaims>;
  try {
    claims = JSON.parse(payload.toString('utf8')) as typeof claims;
  } catch {
    return null;
  }
  if (
    typeof claims.a !== 'string' ||
    typeof claims.m !== 'string' ||
    typeof claims.p !== 'string' ||
    typeof claims.h !== 'string' ||
    typeof claims.e !== 'string' ||
    typeof claims.x !== 'number' ||
    typeof claims.n !== 'string' ||
    !NONCE_PATTERN.test(claims.n)
  ) {
    return null;
  }
  return claims as AdminMcpApprovalClaims;
}

type GateRequest = {
  method?: string;
  originalUrl?: string;
  url?: string;
  headers?: Record<string, unknown>;
  body?: unknown;
  user?: { sub?: unknown; email?: unknown };
};

function requestPath(request: GateRequest): string {
  const raw = String(request.originalUrl ?? request.url ?? '');
  return raw.split('?')[0] ?? '';
}

/**
 * The amount a capped call moves, read per route (the Worker reads the same,
 * packages/admin-mcp/src/actions.ts bodyAmount). A route that moves no money
 * (reward cancel, key release) has none; a route whose amount is not in its
 * body (approving a stored grant) is missing and stays closed. A reward batch
 * is capped on its total, the stricter reading.
 */
export function adminMcpBodyAmount(
  route: Pick<AdminMcpCatalogRoute, 'method' | 'path'>,
  body: unknown,
): BodyAmount {
  const record =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const single = (value: unknown): BodyAmount => {
    const micro = adminMcpAmountMicro(value);
    return micro === null ? { kind: 'missing' } : { kind: 'amount', micro };
  };
  switch (`${route.method} ${route.path}`) {
    case 'POST /admin/wallets/:userId/adjust':
      return single(record.amount);
    case 'POST /admin/add-conversion':
      return single(record.sale_amount);
    case 'POST /point/admin-create-point':
      return single(record.point_amount);
    case 'POST /admin/rewards/give': {
      const rows = record.rows;
      if (!Array.isArray(rows) || rows.length === 0) return { kind: 'missing' };
      let total = 0n;
      const currencies = new Set<string>();
      for (const row of rows) {
        const item =
          row && typeof row === 'object'
            ? (row as Record<string, unknown>)
            : {};
        const micro = adminMcpAmountMicro(item.amount);
        if (micro === null) return { kind: 'missing' };
        const currency =
          typeof item.currency === 'string' ? item.currency.toUpperCase() : '';
        currencies.add(currency);
        total += micro;
      }
      // One cap, one currency: a batch that mixes currencies stays closed.
      if (currencies.size !== 1) return { kind: 'missing' };
      return { kind: 'amount', micro: total };
    }
    case 'POST /admin/rewards/key-release':
    case 'POST /admin/rewards/scheduled/:id/cancel':
      return { kind: 'none' };
    default:
      return { kind: 'missing' };
  }
}

/**
 * Throws 403 unless this MCP request may run the sensitive catalog route.
 * Returns normally when it may; the guard then applies the writes switch.
 */
export function assertAdminMcpSensitiveAllowed(input: {
  route: AdminMcpCatalogRoute;
  request: GateRequest;
  env?: Env;
  nowSeconds?: number;
}): void {
  const env = input.env ?? process.env;
  const { route, request } = input;
  const action = route.action;
  if (!action) {
    refuse({
      code: ADMIN_MCP_ACTION_OFF_CODE,
      message: 'This admin MCP action is not open.',
    });
  }

  if (env[adminMcpActionFlag(action)] !== 'true') {
    refuse({
      code: ADMIN_MCP_ACTION_OFF_CODE,
      message: `The ${action} action is switched off for admin MCP.`,
    });
  }

  const deployment = readTrustedDeploymentEnvironment(env);
  if (!deployment || !ADMIN_MCP_ACTION_ENVIRONMENTS.has(deployment)) {
    refuse({
      code: ADMIN_MCP_ACTION_PRODUCTION_CODE,
      message:
        'Admin MCP money, access and outreach actions run on preview or staging only.',
    });
  }

  const secret = env[ADMIN_MCP_APPROVAL_SECRET_FLAG] ?? '';
  if (secret.length < MIN_SECRET_LENGTH) {
    refuse({
      code: ADMIN_MCP_ACTION_UNAPPROVED_CODE,
      message: 'Admin MCP approvals are not configured.',
    });
  }

  const header = request.headers?.[ADMIN_MCP_APPROVAL_HEADER];
  const claims = verifyAdminMcpApproval(header, secret);
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const adminEmail =
    typeof request.user?.email === 'string'
      ? request.user.email.trim().toLowerCase()
      : '';
  const body = request.body ?? {};
  let bodyHash: string | null = null;
  try {
    bodyHash = adminMcpBodyHash(body);
  } catch {
    // A body too deep to canonicalize cannot match a signed hash.
    bodyHash = null;
  }
  if (
    !claims ||
    claims.x <= now ||
    claims.x > now + APPROVAL_MAX_AGE_SECONDS ||
    claims.a !== action ||
    claims.m !== String(request.method ?? '').toUpperCase() ||
    claims.p !== requestPath(request) ||
    claims.h !== bodyHash ||
    !adminEmail ||
    claims.e !== adminEmail
  ) {
    refuse({
      code: ADMIN_MCP_ACTION_UNAPPROVED_CODE,
      message:
        'This admin MCP action needs your approval on the approval page first.',
    });
  }
  for (const [nonce, expires] of usedNonces) {
    if (expires <= now) usedNonces.delete(nonce);
  }
  if (usedNonces.has(claims.n)) {
    refuse({
      code: ADMIN_MCP_ACTION_UNAPPROVED_CODE,
      message: 'This approval was already used. Approve the action again.',
    });
  }

  const amount = ADMIN_MCP_CAPPED_ACTIONS.has(action)
    ? adminMcpBodyAmount(route, body)
    : ({ kind: 'none' } as const);
  if (amount.kind !== 'none') {
    const capText = (env[adminMcpActionMaxFlag(action)] ?? '').trim();
    // A negative cap is a misconfiguration, never its magnitude.
    const cap = capText.startsWith('-') ? null : adminMcpAmountMicro(capText);
    if (cap === null || cap <= 0n) {
      refuse({
        code: ADMIN_MCP_ACTION_OVER_LIMIT_CODE,
        message: `The ${action} action has no amount limit set, so it stays closed.`,
      });
    }
    if (amount.kind === 'missing' || amount.micro > cap) {
      refuse({
        code: ADMIN_MCP_ACTION_OVER_LIMIT_CODE,
        message: `The amount is over the admin MCP limit for ${action}.`,
      });
    }
  }

  usedNonces.set(claims.n, claims.x);
  logger.log(
    JSON.stringify({
      event: 'admin_mcp.sensitive_call',
      admin_id: String(request.user?.sub ?? ''),
      action,
      kind: route.kind,
      method: claims.m,
      route: route.path,
      path: claims.p,
      body_sha256: bodyHash,
      approval_nonce: claims.n,
      deployment,
    }),
  );
}
