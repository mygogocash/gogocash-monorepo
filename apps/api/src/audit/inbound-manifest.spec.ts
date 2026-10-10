import type {
  ApiRouteInventory,
  ApiRouteInventoryRow,
} from './api-route-inventory';
import {
  buildInboundManifest,
  INBOUND_MANIFEST_SCHEMA,
  sweepInboundManifest,
  type InboundProviderRoute,
} from './inbound-manifest';

function route(
  method: string,
  path: string,
  overrides: Partial<ApiRouteInventoryRow> = {},
): ApiRouteInventoryRow {
  return {
    method,
    path,
    controller: 'C',
    handler: 'h',
    classification: 'public',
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
    ...overrides,
  };
}

function inventoryOf(routes: ApiRouteInventoryRow[]): ApiRouteInventory {
  return {
    schema: 'gogocash.api-route-inventory.v4',
    source_revision: '0'.repeat(40),
    counts: {
      total: routes.length,
      controllers: 1,
      paths: routes.length,
      public: 0,
      authenticated: 0,
      role_gated: 0,
      partner_scoped: 0,
      internal: 0,
    },
    routes,
  };
}

const HOOK: InboundProviderRoute = {
  provider: 'hook',
  auth: 'signature',
  writes: ['things'],
  strategy: 'hold',
  preconditions: [],
  unverified: [],
};

describe('inbound manifest (#3039)', () => {
  it('builds rows from the inventory facts, sorted, with no source revision', () => {
    const inventory = inventoryOf([
      route('POST', '/z', { raw_body: true, guards: ['G'] }),
      route('POST', '/a'),
    ]);
    const manifest = buildInboundManifest(inventory, {
      'POST /z': HOOK,
      'POST /a': { ...HOOK, provider: 'a' },
    });
    expect(manifest.schema).toBe(INBOUND_MANIFEST_SCHEMA);
    expect(Object.keys(manifest)).toEqual(['schema', 'routes']);
    expect(
      manifest.routes.map((row) => [
        row.key,
        row.provider,
        row.raw_body,
        row.guards,
      ]),
    ).toEqual([
      ['POST /a', 'a', false, []],
      ['POST /z', 'hook', true, ['G']],
    ]);
  });

  it('flags a public, internal or partner write route classified nowhere', () => {
    const inventory = inventoryOf([
      route('POST', '/public-write'),
      route('PUT', '/internal-write', { classification: 'internal' }),
      route('POST', '/partner-write', { classification: 'partner-scoped' }),
    ]);
    expect(
      sweepInboundManifest(inventory, buildInboundManifest(inventory, {}), {}),
    ).toEqual([
      { code: 'UNCLASSIFIED_WRITE_ROUTE', key: 'POST /partner-write' },
      { code: 'UNCLASSIFIED_WRITE_ROUTE', key: 'POST /public-write' },
      { code: 'UNCLASSIFIED_WRITE_ROUTE', key: 'PUT /internal-write' },
    ]);
  });

  it('flags any raw-body route classified nowhere, a GET included', () => {
    const inventory = inventoryOf([
      route('GET', '/signed', { raw_body: true }),
    ]);
    expect(
      sweepInboundManifest(inventory, buildInboundManifest(inventory, {}), {}),
    ).toEqual([{ code: 'UNCLASSIFIED_WRITE_ROUTE', key: 'GET /signed' }]);
  });

  it('needs no row for member or role-gated writes, or plain public reads', () => {
    const inventory = inventoryOf([
      route('POST', '/member', { classification: 'authenticated' }),
      route('DELETE', '/staff', { classification: 'role-gated' }),
      route('GET', '/read'),
    ]);
    expect(
      sweepInboundManifest(inventory, buildInboundManifest(inventory, {}), {}),
    ).toEqual([]);
  });

  it('accepts a route listed as not inbound, and flags a stale entry in either table', () => {
    const inventory = inventoryOf([route('POST', '/login')]);
    const manifest = {
      schema: INBOUND_MANIFEST_SCHEMA,
      routes: [
        {
          ...HOOK,
          key: 'POST /gone',
          method: 'POST',
          path: '/gone',
          classification: 'public' as const,
          guards: [],
          raw_body: false,
        },
      ],
    };
    expect(
      sweepInboundManifest(inventory, manifest, {
        'POST /login': 'member-auth',
        'POST /removed': 'no-write',
      }),
    ).toEqual([
      { code: 'STALE_ROW', key: 'POST /gone' },
      { code: 'STALE_ROW', key: 'POST /removed' },
    ]);
  });

  it('flags a provider route the maintenance guard would treat against its strategy (#3040)', () => {
    const inventory = inventoryOf([
      route('POST', '/held', { maintenance: 'refuse' }),
      route('POST', '/retried', { maintenance: 'exempt' }),
      route('POST', '/fine', { maintenance: 'exempt' }),
    ]);
    const manifest = buildInboundManifest(inventory, {
      'POST /held': HOOK,
      'POST /retried': { ...HOOK, strategy: 'provider-retry' },
      'POST /fine': HOOK,
    });
    // A held callback must reach its handler during the window; a callback
    // the provider retries must be refused so the retry lands after it.
    expect(sweepInboundManifest(inventory, manifest, {})).toEqual([
      { code: 'MAINTENANCE_MISMATCH', key: 'POST /held' },
      { code: 'MAINTENANCE_MISMATCH', key: 'POST /retried' },
    ]);
  });

  it('flags a committed row whose guards, classification or raw_body drifted', () => {
    const before = inventoryOf([
      route('POST', '/hook', { guards: ['Sig'], raw_body: true }),
    ]);
    const manifest = buildInboundManifest(before, { 'POST /hook': HOOK });
    for (const drift of [
      { guards: [] },
      { classification: 'internal' as const },
      { raw_body: false },
    ]) {
      const after = inventoryOf([
        route('POST', '/hook', { guards: ['Sig'], raw_body: true, ...drift }),
      ]);
      expect(sweepInboundManifest(after, manifest, {})).toEqual([
        { code: 'ROUTE_FACT_DRIFT', key: 'POST /hook' },
      ]);
    }
  });
});
