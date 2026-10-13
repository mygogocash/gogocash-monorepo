import type {
  ApiRouteInventory,
  ApiRouteInventoryRow,
} from './api-route-inventory';
import { allowedCrawlOrigin, crawlCustomerGets } from './maintenance-crawl';

function route(
  method: string,
  path: string,
  classification: ApiRouteInventoryRow['classification'] = 'public',
): ApiRouteInventoryRow {
  return {
    method,
    path,
    controller: 'C',
    handler: 'h',
    classification,
    guards: [],
    roles: [],
    raw_body: false,
    maintenance: 'allow',
    rate_limit: null,
    registration_index: 0,
    default_status: method === 'POST' ? 201 : 200,
    body: [],
    query: [],
    admin: null,
  };
}

const inventory = {
  schema: 'gogocash.api-route-inventory.v4',
  source_revision: '0'.repeat(40),
  counts: {} as ApiRouteInventory['counts'],
  routes: [
    route('GET', '/ok'),
    route('GET', '/broken'),
    route('GET', '/paused'),
    route('GET', '/plain-503'),
    route('GET', '/member', 'authenticated'),
    route('GET', '/staff', 'role-gated'),
    route('GET', '/offer/{id}'),
    route('POST', '/write'),
  ],
} as ApiRouteInventory;

const answers: Record<string, { status: number; body: unknown }> = {
  '/ok': { status: 200, body: {} },
  '/broken': { status: 500, body: { message: 'secret-detail' } },
  '/paused': { status: 503, body: { code: 'MAINTENANCE' } },
  '/plain-503': { status: 503, body: { message: 'x' } },
  '/member': { status: 401, body: {} },
};

function fakeFetch(calls: string[]) {
  return async (url: string) => {
    calls.push(url);
    const answer = answers[new URL(url).pathname]!;
    return { status: answer.status, json: async () => answer.body };
  };
}

describe('maintenance crawl (#3040)', () => {
  it('fails a customer GET that answers 500 or a bare 503, and passes the rest', async () => {
    const calls: string[] = [];
    const result = await crawlCustomerGets({
      inventory,
      origin: 'http://localhost:3000',
      fetchImpl: fakeFetch(calls),
    });
    expect(result.failures).toEqual([
      { path: '/broken', status: 500 },
      { path: '/plain-503', status: 503 },
    ]);
    expect(result.crawled).toBe(5);
    expect(result.statuses).toEqual({ '200': 1, '401': 1, '500': 1, '503': 2 });
    expect(JSON.stringify(result)).not.toContain('secret-detail');
  });

  it('skips staff-only routes, routes with path parameters and writes', async () => {
    const calls: string[] = [];
    await crawlCustomerGets({
      inventory,
      origin: 'http://localhost:3000',
      fetchImpl: fakeFetch(calls),
    });
    expect(calls.map((url) => new URL(url).pathname)).toEqual([
      '/ok',
      '/broken',
      '/paused',
      '/plain-503',
      '/member',
    ]);
  });

  it('refuses any origin but localhost or the preview API, before a request', async () => {
    const calls: string[] = [];
    for (const origin of [
      'https://api.gogocash.co',
      'http://evil.test:80',
      'http://localhost',
    ]) {
      await expect(
        crawlCustomerGets({ inventory, origin, fetchImpl: fakeFetch(calls) }),
      ).rejects.toThrow('MAINTENANCE_CRAWL_ORIGIN_NOT_ALLOWED');
    }
    expect(calls).toEqual([]);
    expect(allowedCrawlOrigin('https://api-preview.gogocash.co')).toBe(true);
  });
});
