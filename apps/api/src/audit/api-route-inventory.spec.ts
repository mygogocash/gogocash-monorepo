import { readFileSync } from 'node:fs';
import path from 'node:path';

import { AuthAdminGuard } from '../admin/jwt-auth-admin.guard';
import { RolesGuard } from '../admin/roles.guard';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { PartnerCredentialGuard } from '../partner/partner-credential.guard';
import { DEPLOYMENT_REVISION_HEADER } from '../offer/deployment-proof';
import {
  API_ROUTE_INVENTORY_SCHEMA,
  API_ROUTE_BUILD_INPUT_PATHS,
  MAX_PREVIEW_BODY_BYTES,
  PREVIEW_API_ORIGIN,
  PREVIEW_REQUEST_TIMEOUT_MS,
  assertCleanApiTree,
  classifyRouteSecurity,
  createApiRouteInventory,
  verifyPreviewRouteInventory,
  type ApiRouteInventory,
} from './api-route-inventory';

const REVISION = 'a'.repeat(40);

function findRoute(inventory: ApiRouteInventory, method: string, path: string) {
  const route = inventory.routes.find(
    (candidate) => candidate.method === method && candidate.path === path,
  );
  expect(route).toBeDefined();
  return route!;
}

function openApiDocumentFor(inventory: ApiRouteInventory) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of inventory.routes) {
    paths[route.path] ??= {};
    paths[route.path][route.method.toLowerCase()] = {
      operationId: `${route.controller}_${route.handler}`,
      responses: {},
    };
  }
  return {
    openapi: '3.0.0',
    info: { title: 'runtime', version: '1' },
    paths,
  };
}

function jsonResponse(value: unknown, init: ResponseInit = {}) {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  if (!headers.has(DEPLOYMENT_REVISION_HEADER)) {
    headers.set(DEPLOYMENT_REVISION_HEADER, REVISION);
  }
  return new Response(JSON.stringify(value), {
    status: 200,
    ...init,
    headers,
  });
}

describe('API route inventory', () => {
  let inventory: ApiRouteInventory;

  beforeAll(async () => {
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      APP_ENV: process.env.APP_ENV,
      TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
      TELEGRAM_INSECURE_LOGIN_PAGES: process.env.TELEGRAM_INSECURE_LOGIN_PAGES,
    };
    process.env.NODE_ENV = 'development';
    process.env.APP_ENV = 'dev';
    process.env.TELEGRAM_BOT_TOKEN = 'dummy-test-only';
    process.env.TELEGRAM_INSECURE_LOGIN_PAGES = 'true';
    try {
      inventory = await createApiRouteInventory(REVISION);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
    }
  });

  it('builds a deterministic, value-free inventory from real Swagger and ModulesContainer metadata', async () => {
    const second = await createApiRouteInventory(REVISION);

    expect(inventory).toEqual(second);
    expect(inventory.schema).toBe(API_ROUTE_INVENTORY_SCHEMA);
    expect(inventory.source_revision).toBe(REVISION);
    expect(inventory.routes.length).toBeGreaterThan(300);
    expect(inventory.counts.total).toBe(inventory.routes.length);
    // +1 total / +1 path / +1 authenticated: POST /affiliate/tracking-link/status
    // (#1331) — the cache-only mint poll. Firebase-authenticated + terms-gated
    // like the mint it observes, so the `authenticated` count is the audit
    // confirming the new route is behind a guard, not public.
    // +1 controller, +2 paths, +2 role_gated: stuck-reservation-admin controller
    // with GET /admin/affiliate/stuck-reservations and
    // POST /admin/affiliate/stuck-reservations/clear.
    expect(inventory.counts).toEqual({
      total: 399,
      controllers: 54,
      paths: 345,
      public: 60,
      authenticated: 183,
      role_gated: 149,
      partner_scoped: 1,
      internal: 6,
    });

    const keys = inventory.routes.map(
      (route) => `${route.method} ${route.path}`,
    );
    expect(keys).toEqual([...keys].sort());
    expect(new Set(keys).size).toBe(keys.length);
    expect(JSON.stringify(inventory)).not.toMatch(
      /https?:\/\/|Bearer\s|(?:sk|pk)_[A-Za-z0-9]|cookie=|authorization=/i,
    );
    expect(inventory.routes).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/telegram-auth/success' }),
        expect.objectContaining({ path: '/telegram-auth/verify' }),
        expect.objectContaining({ path: '/telegram-auth/complete' }),
      ]),
    );
  });

  // #1248: the generic withdrawal mutations returned a fixed success envelope
  // and a template string while authoritative Mongo state never changed, so the
  // API could claim a money mutation completed when nothing was written. The
  // `counts` equality above already fails if either comes back, but it fails as
  // an opaque `372 !== 371` that names no route. Name them, so a reintroduction
  // says what was reintroduced.
  it('never re-advertises the fake-success generic withdrawal mutations (#1248)', () => {
    const withdrawIdRoutes = inventory.routes.filter(
      (route) =>
        route.path === '/withdraw/{id}' &&
        (route.method === 'PATCH' || route.method === 'DELETE'),
    );

    expect(withdrawIdRoutes).toEqual([]);

    // Positive control: the sibling money routes the issue explicitly protects
    // must still exist, so this test cannot pass by the inventory being empty
    // or the path shape having silently changed.
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/approve'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/mark-paid'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/methods/{id}'),
    ).toBeDefined();
    expect(
      findRoute(inventory, 'DELETE', '/withdraw/methods/{id}'),
    ).toBeDefined();
  });

  it('classifies representative public, member, role, partner, and internal routes', () => {
    expect(findRoute(inventory, 'POST', '/admin/login')).toMatchObject({
      classification: 'public',
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/auth/mobile/init')).toMatchObject({
      classification: 'public',
      guards: ['RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/gototrack/detect')).toMatchObject({
      classification: 'authenticated',
      guards: ['FirebaseAuthGuard', 'TermsAcceptanceGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/user/mycashback/claim/email/request'),
    ).toMatchObject({
      classification: 'authenticated',
      guards: [
        'FirebaseAuthGuard',
        'TermsAcceptanceGuard',
        'MyCashbackLinkingClosedGuard',
      ],
      roles: [],
    });
    expect(
      findRoute(inventory, 'PATCH', '/withdraw/{id}/approve'),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(
      findRoute(
        inventory,
        'POST',
        '/brand/{id}/integrations/{integrationId}/sync',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(findRoute(inventory, 'PUT', '/brand/{id}/routes')).toMatchObject({
      classification: 'role-gated',
      roles: ['superadmin'],
    });
    expect(
      findRoute(
        inventory,
        'POST',
        '/brand/{id}/product-imports/{importId}/review',
      ),
    ).toMatchObject({
      classification: 'role-gated',
      roles: ['approver'],
    });
    expect(findRoute(inventory, 'POST', '/partner/v1/events')).toMatchObject({
      classification: 'partner-scoped',
      guards: ['PartnerCredentialGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(
      findRoute(inventory, 'POST', '/involve/create-affiliate-ai/{email}'),
    ).toMatchObject({
      classification: 'internal',
      guards: ['ApiKeyGuard', 'RateLimitGuard'],
      roles: [],
    });
    expect(findRoute(inventory, 'POST', '/auth/sign-in')).toMatchObject({
      classification: 'authenticated',
      guards: ['CrossmintAuthGuard'],
      roles: [],
    });
  });

  it('fails closed on unknown or conflicting guard constructors', () => {
    const SpoofedFirebaseAuthGuard = class FirebaseAuthGuard {};

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [SpoofedFirebaseAuthGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'UNKNOWN_GUARD',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [FirebaseAuthGuard, PartnerCredentialGuard],
        rolesMetadata: undefined,
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'CONFLICTING_GUARDS',
      }),
    );
  });

  it('fails closed on broken or contradictory role contracts', () => {
    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard],
        rolesMetadata: ['approver'],
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [RolesGuard],
        rolesMetadata: ['approver'],
        isPublic: false,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );

    expect(() =>
      classifyRouteSecurity({
        guardMetadata: [AuthAdminGuard, RolesGuard],
        rolesMetadata: ['approver'],
        isPublic: true,
      }),
    ).toThrow(
      expect.objectContaining({
        code: 'BROKEN_ROLE_CONTRACT',
      }),
    );
  });

  it('accepts only a clean API tree without leaking changed paths', () => {
    expect(() => assertCleanApiTree('')).not.toThrow();

    let thrown: unknown;
    try {
      assertCleanApiTree(' M apps/api/src/private-file.ts');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'DIRTY_API_TREE' });
    expect(String((thrown as Error).message)).not.toContain('private-file');
  });

  it('covers every Railway API build input in the clean-tree contract', () => {
    const railway = JSON.parse(
      readFileSync(path.resolve(__dirname, '../../railway.json'), 'utf8'),
    ) as { build?: { watchPatterns?: unknown } };
    const watchPatterns = railway.build?.watchPatterns;
    expect(Array.isArray(watchPatterns)).toBe(true);
    const normalized = (watchPatterns as string[]).map((pattern) =>
      pattern.replace(/^\//, '').replace(/\/\*\*$/, ''),
    );

    for (const watchedPath of normalized) {
      expect({
        watchedPath,
        covered: API_ROUTE_BUILD_INPUT_PATHS.some(
          (inputPath) =>
            watchedPath === inputPath ||
            watchedPath.startsWith(`${inputPath}/`),
        ),
      }).toEqual({ watchedPath, covered: true });
    }
    for (const inputPath of API_ROUTE_BUILD_INPUT_PATHS) {
      expect({
        inputPath,
        watched: normalized.some(
          (watchedPath) =>
            watchedPath === inputPath ||
            watchedPath.startsWith(`${inputPath}/`),
        ),
      }).toEqual({ inputPath, watched: true });
    }
  });

  it('verifies an allowlisted preview, full deployment proof, and exact runtime route set', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const runtimeDocument = openApiDocumentFor(inventory);
    const fetchImpl = jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (calls.length === 1) {
        return jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        });
      }
      return jsonResponse(runtimeDocument);
    });

    const result = await verifyPreviewRouteInventory({
      sourceInventory: inventory,
      previewOrigin: PREVIEW_API_ORIGIN,
      expectedRevision: REVISION,
      fetchImpl,
    });

    expect(result).toEqual({
      environment: 'preview',
      revision: REVISION,
      runtime_route_count: inventory.routes.length,
      route_sets_match: true,
    });
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.url.startsWith(`${PREVIEW_API_ORIGIN}/`)).toBe(true);
      expect(call.init).toMatchObject({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
      });
      expect(call.init?.headers).toMatchObject({
        accept: 'application/json',
        'cache-control': 'no-cache',
        pragma: 'no-cache',
      });
      expect(call.init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('rejects non-allowlisted preview origins before network access', async () => {
    const fetchImpl = jest.fn();

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: 'https://api.gogocash.co',
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_ORIGIN_NOT_ALLOWED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects short, mismatched, or non-preview deployment proof', async () => {
    const cases = [
      { environment: 'preview', revision: 'abc123' },
      { environment: 'preview', revision: 'b'.repeat(40) },
      { environment: 'production', revision: REVISION },
    ];

    for (const proof of cases) {
      const fetchImpl = jest.fn(async () =>
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          ...proof,
        }),
      );
      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code: 'DEPLOYMENT_PROOF_MISMATCH' });
    }
  });

  it('caps preview responses at 2 MiB and emits only a sanitized failure', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        new Response('', {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'content-length': String(MAX_PREVIEW_BODY_BYTES + 1),
            [DEPLOYMENT_REVISION_HEADER]: REVISION,
          },
        }),
      );

    let thrown: unknown;
    try {
      await verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: 'PREVIEW_RESPONSE_TOO_LARGE' });
    expect(String((thrown as Error).message)).not.toContain(PREVIEW_API_ORIGIN);
  });

  it('caps streamed preview responses when Content-Length is absent', async () => {
    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_PREVIEW_BODY_BYTES + 1));
        controller.close();
      },
    });
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        new Response(oversizedStream, {
          status: 200,
          headers: {
            'content-type': 'application/json',
            [DEPLOYMENT_REVISION_HEADER]: REVISION,
          },
        }),
      );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_RESPONSE_TOO_LARGE' });
  });

  it('applies the 15-second timeout to a stalled response body', async () => {
    jest.useFakeTimers();
    try {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            schema: 'gogocash.deployment-revision.v1',
            environment: 'preview',
            revision: REVISION,
          }),
        )
        .mockImplementationOnce(
          async (_url: string, init?: RequestInit) =>
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  init?.signal?.addEventListener(
                    'abort',
                    () =>
                      controller.error(
                        new DOMException('aborted', 'AbortError'),
                      ),
                    { once: true },
                  );
                },
              }),
              {
                status: 200,
                headers: {
                  'content-type': 'application/json',
                  [DEPLOYMENT_REVISION_HEADER]: REVISION,
                },
              },
            ),
        );
      const pending = verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      });
      const observed = pending.then(
        () => undefined,
        (error: unknown) => error,
      );
      while (fetchImpl.mock.calls.length < 2) {
        await Promise.resolve();
      }
      await jest.advanceTimersByTimeAsync(PREVIEW_REQUEST_TIMEOUT_MS);
      await expect(observed).resolves.toMatchObject({
        code: 'PREVIEW_REQUEST_TIMEOUT',
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'non-success status',
      status: 503,
      headers: {
        'content-type': 'application/json',
        [DEPLOYMENT_REVISION_HEADER]: REVISION,
      },
      code: 'PREVIEW_HTTP_FAILURE',
    },
    {
      name: 'mismatched deployment revision',
      status: 200,
      headers: {
        'content-type': 'application/json',
        [DEPLOYMENT_REVISION_HEADER]: 'b'.repeat(40),
      },
      code: 'DEPLOYMENT_PROOF_MISMATCH',
    },
    {
      name: 'invalid media type',
      status: 200,
      headers: {
        'content-type': 'text/plain',
        [DEPLOYMENT_REVISION_HEADER]: REVISION,
      },
      code: 'PREVIEW_INVALID_JSON',
    },
  ])(
    'aborts and cancels a stalled response body after an early $name rejection',
    async ({ status, headers, code }) => {
      let aborted = false;
      let cancelled = false;
      const fetchImpl = jest.fn(async (_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
          },
          { once: true },
        );
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([123]));
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status, headers },
        );
      });

      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code });
      await Promise.resolve();

      expect(aborted).toBe(true);
      expect(cancelled).toBe(true);
    },
  );

  it('fails when runtime and source route sets differ', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    delete runtimeDocument.paths['/health'];
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(runtimeDocument));

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'RUNTIME_ROUTE_SET_MISMATCH' });
  });

  it('fails when a runtime operationId differs at an unchanged method and path', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    const healthOperation = runtimeDocument.paths['/health']?.get as Record<
      string,
      unknown
    >;
    healthOperation.operationId = 'WrongController_wrongHandler';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(jsonResponse(runtimeDocument));

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'RUNTIME_ROUTE_SET_MISMATCH' });
  });

  it('fails when the OpenAPI response is served by a different deployment revision', async () => {
    const runtimeDocument = openApiDocumentFor(inventory);
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(runtimeDocument, {
          headers: {
            'content-type': 'application/json',
            [DEPLOYMENT_REVISION_HEADER]: 'b'.repeat(40),
          },
        }),
      );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'DEPLOYMENT_PROOF_MISMATCH' });
  });

  it('fails closed on missing or duplicate runtime operation IDs', async () => {
    for (const mutation of ['missing', 'duplicate'] as const) {
      const runtimeDocument = openApiDocumentFor(inventory);
      const healthOperation = runtimeDocument.paths['/health']?.get as Record<
        string,
        unknown
      >;
      if (mutation === 'missing') {
        delete healthOperation.operationId;
      } else {
        const rootOperation = runtimeDocument.paths['/']?.get as Record<
          string,
          unknown
        >;
        healthOperation.operationId = rootOperation.operationId;
      }
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({
            schema: 'gogocash.deployment-revision.v1',
            environment: 'preview',
            revision: REVISION,
          }),
        )
        .mockResolvedValueOnce(jsonResponse(runtimeDocument));

      await expect(
        verifyPreviewRouteInventory({
          sourceInventory: inventory,
          previewOrigin: PREVIEW_API_ORIGIN,
          expectedRevision: REVISION,
          fetchImpl,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_OPENAPI_DOCUMENT' });
    }
  });

  it('rejects JSON-like media types that are neither JSON nor +json', async () => {
    const fetchImpl = jest.fn(async () =>
      jsonResponse(
        {
          schema: 'gogocash.deployment-revision.v1',
          environment: 'preview',
          revision: REVISION,
        },
        { headers: { 'content-type': 'application/jsonp' } },
      ),
    );

    await expect(
      verifyPreviewRouteInventory({
        sourceInventory: inventory,
        previewOrigin: PREVIEW_API_ORIGIN,
        expectedRevision: REVISION,
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_INVALID_JSON' });
  });
});
