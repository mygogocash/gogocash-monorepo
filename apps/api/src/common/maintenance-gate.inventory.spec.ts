import {
  createApiRouteInventory,
  type ApiRouteInventory,
} from '../audit/api-route-inventory';
import { isFrozenWriteMethod } from './maintenance-gate';

/**
 * POSTs that only read (the Plan on #6406 names four). The freeze refuses
 * them as well: the gate looks at the method, not at what the handler does,
 * so a member sees the same notice and no read-only POST can slip a write in
 * later by being edited. The list is here so a reviewer sees them, and so
 * the spec fails when one is renamed or removed.
 */
const POSTS_THAT_ONLY_READ: ReadonlyArray<{ path: string; handler: string }> = [
  { path: '/withdraw/check', handler: 'checkWithdraw' },
  { path: '/withdraw/coupons/lookup', handler: 'lookupWithdrawFeeCoupon' },
  { path: '/withdraw/preview-fee', handler: 'previewWithdrawFee' },
  { path: '/golink/preview', handler: 'preview' },
];

describe('maintenance gate against the booted app', () => {
  let inventory: ApiRouteInventory;

  beforeAll(async () => {
    const previous = {
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_INSECURE_LOGIN_PAGES: process.env.TELEGRAM_INSECURE_LOGIN_PAGES,
    };
    process.env.TELEGRAM_BOT_TOKEN = 'dummy-test-only';
    process.env.TELEGRAM_INSECURE_LOGIN_PAGES = 'true';
    try {
      inventory = await createApiRouteInventory('a'.repeat(40));
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  }, 120_000);

  it('refuses every write route of the booted app, by method', () => {
    const writes = inventory.routes.filter(
      (route) => !['GET', 'HEAD', 'OPTIONS'].includes(route.method),
    );
    expect(writes.length).toBeGreaterThan(300);
    const notRefused = writes.filter(
      (route) => !isFrozenWriteMethod(route.method),
    );
    expect(notRefused).toEqual([]);
  });

  it('leaves every read route of the booted app open', () => {
    const reads = inventory.routes.filter((route) =>
      ['GET', 'HEAD', 'OPTIONS'].includes(route.method),
    );
    expect(reads.length).toBeGreaterThan(300);
    expect(reads.filter((route) => isFrozenWriteMethod(route.method))).toEqual(
      [],
    );
  });

  it.each(POSTS_THAT_ONLY_READ)(
    'the named read-only POST $path still exists, so the list cannot go stale',
    ({ path, handler }) => {
      const found = inventory.routes.find(
        (route) =>
          route.method === 'POST' &&
          route.path.replace(/^\/+/, '') === path.replace(/^\/+/, '') &&
          route.handler === handler,
      );
      expect(found).toBeDefined();
      expect(isFrozenWriteMethod(found!.method)).toBe(true);
    },
  );
});
