import { ForbiddenException } from '@nestjs/common';
import { createHmac, randomBytes } from 'node:crypto';
import type { AdminMcpCatalogRoute } from '../admin-mcp-route-catalog';
import {
  ADMIN_MCP_ACTION_OFF_CODE,
  ADMIN_MCP_ACTION_OVER_LIMIT_CODE,
  ADMIN_MCP_ACTION_PRODUCTION_CODE,
  ADMIN_MCP_ACTION_UNAPPROVED_CODE,
  ADMIN_MCP_APPROVAL_HEADER,
  adminMcpBodyAmount,
  adminMcpBodyHash,
  assertAdminMcpSensitiveAllowed,
  canonicalJson,
  resetUsedAdminMcpApprovals,
} from './admin-mcp-sensitive-gate';

const SECRET = 's'.repeat(48);
const NOW = 1_800_000_000;

const approve: AdminMcpCatalogRoute = {
  method: 'PATCH',
  path: '/withdraw/:id/approve',
  kind: 'money',
  action: 'withdraw_approve',
};
const adjust: AdminMcpCatalogRoute = {
  method: 'POST',
  path: '/admin/wallets/:userId/adjust',
  kind: 'money',
  action: 'wallet_adjust',
};

const previewEnv = {
  RAILWAY_ENVIRONMENT_NAME: 'preview',
  ADMIN_MCP_APPROVAL_SECRET: SECRET,
  ADMIN_MCP_ACTION_WITHDRAW_APPROVE: 'true',
  ADMIN_MCP_ACTION_WALLET_ADJUST: 'true',
  ADMIN_MCP_ACTION_MAX_WALLET_ADJUST: '50',
};

function token(claims: Record<string, unknown>, secret = SECRET): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = createHmac('sha256', secret)
    .update(`v1.${payload}`)
    .digest('base64url');
  return `v1.${payload}.${sig}`;
}

function claimsFor(
  route: AdminMcpCatalogRoute,
  path: string,
  body: unknown,
  overrides: Record<string, unknown> = {},
) {
  return {
    a: route.action,
    m: route.method,
    p: path,
    h: adminMcpBodyHash(body),
    e: 'ops@gogocash.co',
    x: NOW + 300,
    n: randomBytes(16).toString('hex'),
    ...overrides,
  };
}

function request(
  route: AdminMcpCatalogRoute,
  path: string,
  body: unknown,
  approval?: string,
) {
  return {
    method: route.method,
    originalUrl: `${path}?ignored=1`,
    headers: approval ? { [ADMIN_MCP_APPROVAL_HEADER]: approval } : {},
    body,
    user: { sub: 'admin-1', email: 'Ops@GoGoCash.co' },
  };
}

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ForbiddenException);
    return ((error as ForbiddenException).getResponse() as { code?: string })
      .code;
  }
  return undefined;
}

describe('Admin MCP sensitive-action gate', () => {
  beforeEach(() => resetUsedAdminMcpApprovals());

  const path = '/withdraw/507f1f77bcf86cd799439011/approve';

  it('allows an approved call on preview with the action switch on, once', () => {
    const approval = token(claimsFor(approve, path, {}));
    const run = () =>
      assertAdminMcpSensitiveAllowed({
        route: approve,
        request: request(approve, path, {}, approval),
        env: previewEnv,
        nowSeconds: NOW,
      });
    expect(codeOf(run)).toBeUndefined();
    expect(codeOf(run)).toBe(ADMIN_MCP_ACTION_UNAPPROVED_CODE);
  });

  it('is off unless that action has its own switch', () => {
    const approval = token(claimsFor(approve, path, {}));
    expect(
      codeOf(() =>
        assertAdminMcpSensitiveAllowed({
          route: approve,
          request: request(approve, path, {}, approval),
          env: { ...previewEnv, ADMIN_MCP_ACTION_WITHDRAW_APPROVE: '1' },
          nowSeconds: NOW,
        }),
      ),
    ).toBe(ADMIN_MCP_ACTION_OFF_CODE);
  });

  it('refuses production and any deployment it cannot tell', () => {
    for (const env of [
      { ...previewEnv, RAILWAY_ENVIRONMENT_NAME: 'production' },
      { ...previewEnv, RAILWAY_ENVIRONMENT_NAME: undefined },
      {
        ...previewEnv,
        RAILWAY_ENVIRONMENT_NAME: undefined,
        CLOUDFLARE_DEPLOYMENT_ENVIRONMENT: 'preview',
      },
    ]) {
      const approval = token(claimsFor(approve, path, {}));
      expect(
        codeOf(() =>
          assertAdminMcpSensitiveAllowed({
            route: approve,
            request: request(approve, path, {}, approval),
            env,
            nowSeconds: NOW,
          }),
        ),
      ).toBe(ADMIN_MCP_ACTION_PRODUCTION_CODE);
    }
  });

  it('refuses a missing, forged, expired, reused or mismatched approval', () => {
    const bad = [
      undefined,
      token(claimsFor(approve, path, {}), 'x'.repeat(48)),
      token(claimsFor(approve, path, {}, { x: NOW - 1 })),
      token(claimsFor(approve, path, {}, { x: NOW + 3600 })),
      token(claimsFor(approve, path, {}, { a: 'wallet_adjust' })),
      token(claimsFor(approve, path, {}, { m: 'POST' })),
      token(
        claimsFor(approve, '/withdraw/507f1f77bcf86cd799439012/approve', {}),
      ),
      token(claimsFor(approve, path, { other: 1 })),
      token(claimsFor(approve, path, {}, { e: 'someone@gogocash.co' })),
      'v1.not-json.sig',
    ];
    for (const approval of bad) {
      expect(
        codeOf(() =>
          assertAdminMcpSensitiveAllowed({
            route: approve,
            request: request(approve, path, {}, approval),
            env: previewEnv,
            nowSeconds: NOW,
          }),
        ),
      ).toBe(ADMIN_MCP_ACTION_UNAPPROVED_CODE);
    }
  });

  it('refuses when no approval secret is configured', () => {
    const approval = token(claimsFor(approve, path, {}), 'short');
    expect(
      codeOf(() =>
        assertAdminMcpSensitiveAllowed({
          route: approve,
          request: request(approve, path, {}, approval),
          env: { ...previewEnv, ADMIN_MCP_APPROVAL_SECRET: 'short' },
          nowSeconds: NOW,
        }),
      ),
    ).toBe(ADMIN_MCP_ACTION_UNAPPROVED_CODE);
  });

  it('caps amounts, and keeps an amount action closed with no cap', () => {
    const walletPath = '/admin/wallets/507f1f77bcf86cd799439011/adjust';
    const run = (body: unknown, env: Record<string, string | undefined>) =>
      codeOf(() =>
        assertAdminMcpSensitiveAllowed({
          route: adjust,
          request: request(
            adjust,
            walletPath,
            body,
            token(claimsFor(adjust, walletPath, body)),
          ),
          env,
          nowSeconds: NOW,
        }),
      );
    expect(run({ type: 'credit', amount: 50 }, previewEnv)).toBeUndefined();
    expect(run({ type: 'credit', amount: 50.01 }, previewEnv)).toBe(
      ADMIN_MCP_ACTION_OVER_LIMIT_CODE,
    );
    expect(
      run(
        { type: 'credit', amount: 1 },
        { ...previewEnv, ADMIN_MCP_ACTION_MAX_WALLET_ADJUST: undefined },
      ),
    ).toBe(ADMIN_MCP_ACTION_OVER_LIMIT_CODE);
    expect(
      run(
        { type: 'credit', amount: 25 },
        { ...previewEnv, ADMIN_MCP_ACTION_MAX_WALLET_ADJUST: '-50' },
      ),
    ).toBe(ADMIN_MCP_ACTION_OVER_LIMIT_CODE);
  });

  it('reads the amount each capped route moves', () => {
    const post = (path: string) => ({ method: 'POST', path });
    expect(
      adminMcpBodyAmount(post('/point/admin-create-point'), {
        point_amount: 30,
        amount: 1,
      }),
    ).toEqual({ kind: 'amount', micro: 30_000_000n });
    expect(
      adminMcpBodyAmount(post('/admin/add-conversion'), { sale_amount: 12 }),
    ).toEqual({ kind: 'amount', micro: 12_000_000n });
    expect(
      adminMcpBodyAmount(post('/admin/rewards/give'), {
        rows: [
          { amount: 10, currency: 'THB' },
          { amount: -5, currency: 'THB' },
        ],
      }),
    ).toEqual({ kind: 'amount', micro: 15_000_000n });
    expect(
      adminMcpBodyAmount(post('/admin/rewards/give'), {
        rows: [{ amount: 10 }, { note: 'x' }],
      }),
    ).toEqual({ kind: 'missing' });
    for (const path of [
      '/admin/rewards/key-release',
      '/admin/rewards/scheduled/:id/cancel',
    ]) {
      expect(adminMcpBodyAmount(post(path), {})).toEqual({ kind: 'none' });
    }
    expect(
      adminMcpBodyAmount(post('/point/admin-point-grants/:id/approve'), {}),
    ).toEqual({ kind: 'missing' });
  });

  it('caps a reward batch on its exact total, in one currency, through the gate', () => {
    const rewards: AdminMcpCatalogRoute = {
      method: 'POST',
      path: '/admin/rewards/give',
      kind: 'money',
      action: 'rewards_give',
    };
    const env = {
      ...previewEnv,
      ADMIN_MCP_ACTION_REWARDS_GIVE: 'true',
      ADMIN_MCP_ACTION_MAX_REWARDS_GIVE: '0.30',
    };
    const run = (rows: unknown[]) => {
      const body = { rows };
      return codeOf(() =>
        assertAdminMcpSensitiveAllowed({
          route: rewards,
          request: request(
            rewards,
            '/admin/rewards/give',
            body,
            token(claimsFor(rewards, '/admin/rewards/give', body)),
          ),
          env,
          nowSeconds: NOW,
        }),
      );
    };
    expect(
      run([
        { amount: '0.10', currency: 'THB' },
        { amount: '0.20', currency: 'THB' },
      ]),
    ).toBeUndefined();
    expect(
      run([
        { amount: '0.10', currency: 'THB' },
        { amount: '0.21', currency: 'THB' },
      ]),
    ).toBe(ADMIN_MCP_ACTION_OVER_LIMIT_CODE);
    expect(
      run([
        { amount: '0.10', currency: 'THB' },
        { amount: '0.10', currency: 'USD' },
      ]),
    ).toBe(ADMIN_MCP_ACTION_OVER_LIMIT_CODE);
  });

  it('refuses a body too deep to hash as unapproved, not as a crash', () => {
    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 20_000; i += 1) deep = { d: deep };
    expect(
      codeOf(() =>
        assertAdminMcpSensitiveAllowed({
          route: approve,
          request: request(
            approve,
            path,
            deep,
            token(claimsFor(approve, path, {})),
          ),
          env: previewEnv,
          nowSeconds: NOW,
        }),
      ),
    ).toBe(ADMIN_MCP_ACTION_UNAPPROVED_CODE);
  });

  it('hashes bodies the same whatever the key order', () => {
    expect(
      canonicalJson({ b: 1, a: { d: [1, { f: 2, e: 3 }], c: null } }),
    ).toBe('{"a":{"c":null,"d":[1,{"e":3,"f":2}]},"b":1}');
    expect(adminMcpBodyHash({ a: 1, b: 2 })).toBe(
      adminMcpBodyHash({ b: 2, a: 1 }),
    );
  });
});
