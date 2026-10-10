import {
  RequestMethod,
  type INestApplication,
  type Type,
} from '@nestjs/common';
import {
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_PATH,
  PATH_METADATA,
  VERSION_METADATA,
} from '@nestjs/common/constants';
import { MetadataScanner, ModulesContainer, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

import { AccesstradePostbackTokenGuard } from '../accesstrade/accesstrade-postback-token.guard';
import {
  ADMIN_WRITE_OPERATION_KEY,
  AuthAdminGuard,
} from '../admin/jwt-auth-admin.guard';
import { IS_PUBLIC_KEY } from '../admin/public.decorator';
import { ROLES_KEY } from '../admin/roles.decorator';
import { RolesGuard } from '../admin/roles.guard';
import { ApiKeyGuard } from '../common/api-key.guard';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { CrossmintAuthGuard } from '../auth/jwt-auth.guard';
import { DailyCheckinEnabledGuard } from '../daily-checkin/daily-checkin-enabled.guard';
import { GoLinkPreviewSignInGuard } from '../golink/golink-preview-sign-in.guard';
import { OptionalFirebaseAuthGuard } from '../auth/optional-firebase-auth.guard';
import {
  RateLimitGuard,
  RATE_LIMIT_DEFAULTS,
  RATE_LIMIT_KEY,
  type RateLimitOptions,
} from '../auth/rate-limit.guard';
import { InvolvePostbackTokenGuard } from '../involve/involve-postback-token.guard';
import { TermsAcceptanceGuard } from '../legal-documents/terms-acceptance.guard';
import { OptimisePostbackTokenGuard } from '../optimise/optimise-postback-token.guard';
import { PartnerCredentialGuard } from '../partner/partner-credential.guard';
import { MyCashbackLinkingClosedGuard } from '../user/mycashback-linking-closed.guard';
import { CategoryIntegrityReadinessGuard } from '../policy/category-integrity-readiness.guard';
import { PolicyQaFailureInjectionGuard } from '../policy/policy-qa-failure-injection.guard';
import { PolicyTransactionCapabilityGuard } from '../policy/policy-transaction-capability.guard';
import { PlayIntegrityGuard } from '../play-integrity/play-integrity.guard';
import { RAW_BODY_ROUTE_KEY } from '../common/consumes-raw-body.decorator';
import {
  MAINTENANCE_CLICKOUT_KEY,
  MAINTENANCE_EXEMPT_KEY,
  WRITES_ON_GET_KEY,
} from '../common/maintenance.decorators';
import {
  DEPLOYMENT_REVISION_HEADER,
  DEPLOYMENT_REVISION_SCHEMA,
} from '../offer/deployment-proof';

// v2 (#3039): every row carries raw_body.
// v3 (migration P2/W0 route manifest): every row carries rate_limit (the
// budget RateLimitGuard applies) and registration_index (its position in
// Express's router stack, which is the order overlapping paths match in).
export const API_ROUTE_INVENTORY_SCHEMA =
  'gogocash.api-route-inventory.v3' as const;
export const PREVIEW_API_ORIGIN = 'https://api-preview.gogocash.co' as const;
export const PREVIEW_REQUEST_TIMEOUT_MS = 15_000;
export const MAX_PREVIEW_BODY_BYTES = 2 * 1024 * 1024;
export const API_ROUTE_BUILD_INPUT_PATHS = [
  'apps/api',
  'packages',
  'package.json',
  'package-lock.json',
  '.npmrc',
] as const;

const PREVIEW_ORIGIN_ALLOWLIST = new Set<string>([PREVIEW_API_ORIGIN]);
const FULL_GIT_REVISION = /^[0-9a-f]{40}$/;
const OPENAPI_DOCUMENT_PATH = '/doc_68bf99fed9667685c1637607-json';
const DEPLOYMENT_PROOF_PATH = '/offer/deployment-proof';
const ADMIN_ROLES = new Set(['viewer', 'support', 'approver', 'superadmin']);
const OPENAPI_METHODS = [
  'delete',
  'get',
  'head',
  'options',
  'patch',
  'post',
  'put',
  'search',
  'trace',
] as const;
const OPENAPI_PATH_ITEM_FIELDS = new Set([
  '$ref',
  'description',
  'parameters',
  'servers',
  'summary',
  ...OPENAPI_METHODS,
]);
const ALL_REQUEST_METHODS = [
  RequestMethod.GET,
  RequestMethod.POST,
  RequestMethod.PUT,
  RequestMethod.DELETE,
  RequestMethod.PATCH,
  RequestMethod.OPTIONS,
  RequestMethod.HEAD,
  RequestMethod.SEARCH,
] as const;

type GuardConstructor = Type<unknown>;

const GUARD_NAMES = new Map<GuardConstructor, string>([
  [AccesstradePostbackTokenGuard, 'AccesstradePostbackTokenGuard'],
  [ApiKeyGuard, 'ApiKeyGuard'],
  [AuthAdminGuard, 'AuthAdminGuard'],
  [CategoryIntegrityReadinessGuard, 'CategoryIntegrityReadinessGuard'],
  [CrossmintAuthGuard, 'CrossmintAuthGuard'],
  [DailyCheckinEnabledGuard, 'DailyCheckinEnabledGuard'],
  [FirebaseAuthGuard, 'FirebaseAuthGuard'],
  [GoLinkPreviewSignInGuard, 'GoLinkPreviewSignInGuard'],
  [InvolvePostbackTokenGuard, 'InvolvePostbackTokenGuard'],
  [MyCashbackLinkingClosedGuard, 'MyCashbackLinkingClosedGuard'],
  [OptimisePostbackTokenGuard, 'OptimisePostbackTokenGuard'],
  [OptionalFirebaseAuthGuard, 'OptionalFirebaseAuthGuard'],
  [PartnerCredentialGuard, 'PartnerCredentialGuard'],
  [PlayIntegrityGuard, 'PlayIntegrityGuard'],
  [PolicyQaFailureInjectionGuard, 'PolicyQaFailureInjectionGuard'],
  [PolicyTransactionCapabilityGuard, 'PolicyTransactionCapabilityGuard'],
  [RateLimitGuard, 'RateLimitGuard'],
  [RolesGuard, 'RolesGuard'],
  [TermsAcceptanceGuard, 'TermsAcceptanceGuard'],
]);

const MEMBER_AUTH_GUARDS = new Set<GuardConstructor>([
  CrossmintAuthGuard,
  FirebaseAuthGuard,
]);
const ADMIN_AUTH_GUARDS = new Set<GuardConstructor>([AuthAdminGuard]);
const PARTNER_AUTH_GUARDS = new Set<GuardConstructor>([PartnerCredentialGuard]);
const INTERNAL_AUTH_GUARDS = new Set<GuardConstructor>([
  AccesstradePostbackTokenGuard,
  ApiKeyGuard,
  InvolvePostbackTokenGuard,
  OptimisePostbackTokenGuard,
]);
/**
 * Guards that may let a guest through. GoLinkPreviewSignInGuard (#2587) runs
 * FirebaseAuthGuard + TermsAcceptanceGuard only while
 * GOLINK_PREVIEW_REQUIRE_SIGNIN is the literal `1`, a runtime flag this static
 * inventory cannot read, so it counts as optional: a route behind it stays
 * `public`, its default and the conservative answer.
 */
const OPTIONAL_AUTH_GUARDS = new Set<GuardConstructor>([
  GoLinkPreviewSignInGuard,
  OptionalFirebaseAuthGuard,
]);
const SUPPLEMENTAL_GUARDS = new Set<GuardConstructor>([
  CategoryIntegrityReadinessGuard,
  DailyCheckinEnabledGuard,
  MyCashbackLinkingClosedGuard,
  PlayIntegrityGuard,
  PolicyQaFailureInjectionGuard,
  PolicyTransactionCapabilityGuard,
  RateLimitGuard,
  RolesGuard,
  TermsAcceptanceGuard,
]);

export type ApiRouteClassification =
  'public' | 'authenticated' | 'role-gated' | 'partner-scoped' | 'internal';

export interface ApiRouteInventoryRow {
  method: string;
  path: string;
  controller: string;
  handler: string;
  classification: ApiRouteClassification;
  guards: string[];
  roles: string[];
  /** The handler verifies a signature over `req.rawBody` (@ConsumesRawBody). */
  raw_body: boolean;
  /** What MaintenanceGuard does to the route while MAINTENANCE_MODE_ENABLED=1 (#3040). */
  maintenance: RouteMaintenance;
  /** The budget RateLimitGuard applies, or null when the route has no RateLimitGuard. */
  rate_limit: ApiRouteRateLimit | null;
  /** Position in Express's router stack: the first matching route handles a request. */
  registration_index: number;
}

export interface ApiRouteRateLimit {
  window_ms: number;
  max: number;
  /** An explicit shared bucket (`@RateLimit({ key })`), else per route. */
  bucket: string | null;
  /** The per-client ceiling for a principal-keyed budget, if any. */
  max_per_client: number | null;
}

function routeRateLimit(
  guards: readonly string[],
  methodTarget: object,
): ApiRouteRateLimit | null {
  if (!guards.includes('RateLimitGuard')) return null;
  // Handler-level only, exactly as RateLimitGuard reads it.
  const options =
    (Reflect.getMetadata(RATE_LIMIT_KEY, methodTarget) as
      RateLimitOptions | undefined) ?? RATE_LIMIT_DEFAULTS;
  return {
    window_ms: options.windowMs,
    max: options.max,
    bucket: options.key ?? null,
    max_per_client: options.authenticatedPrincipal?.maxPerClient ?? null,
  };
}

export type RouteMaintenance = 'allow' | 'refuse' | 'clickout' | 'exempt';

export interface ApiRouteInventory {
  schema: typeof API_ROUTE_INVENTORY_SCHEMA;
  source_revision: string;
  counts: {
    total: number;
    controllers: number;
    paths: number;
    public: number;
    authenticated: number;
    role_gated: number;
    partner_scoped: number;
    internal: number;
  };
  routes: ApiRouteInventoryRow[];
}

export interface PreviewRouteVerification {
  environment: 'preview';
  revision: string;
  runtime_route_count: number;
  route_sets_match: true;
}

export type RouteInventoryErrorCode =
  | 'BROKEN_ROLE_CONTRACT'
  | 'CONFLICTING_GUARDS'
  | 'DEPLOYMENT_PROOF_MISMATCH'
  | 'DIRTY_API_TREE'
  | 'INVALID_OPENAPI_DOCUMENT'
  | 'INVALID_SOURCE_REVISION'
  | 'PREVIEW_HTTP_FAILURE'
  | 'PREVIEW_INVALID_JSON'
  | 'PREVIEW_NETWORK_FAILURE'
  | 'PREVIEW_ORIGIN_NOT_ALLOWED'
  | 'PREVIEW_REQUEST_TIMEOUT'
  | 'PREVIEW_RESPONSE_TOO_LARGE'
  | 'RUNTIME_ROUTE_SET_MISMATCH'
  | 'SOURCE_ROUTE_SET_MISMATCH'
  | 'UNGATED_ADMIN_ROUTE'
  | 'UNKNOWN_GUARD'
  | 'UNSUPPORTED_ROUTE_METADATA';

const ERROR_MESSAGES: Record<RouteInventoryErrorCode, string> = {
  BROKEN_ROLE_CONTRACT: 'Route role metadata is not enforceable.',
  CONFLICTING_GUARDS: 'Route authentication guards conflict.',
  DEPLOYMENT_PROOF_MISMATCH: 'Preview deployment proof does not match.',
  DIRTY_API_TREE: 'API source tree is not clean.',
  INVALID_OPENAPI_DOCUMENT: 'OpenAPI route document is invalid.',
  INVALID_SOURCE_REVISION: 'Source revision is not a full Git SHA.',
  PREVIEW_HTTP_FAILURE: 'Preview audit endpoint did not return success.',
  PREVIEW_INVALID_JSON: 'Preview audit endpoint returned invalid JSON.',
  PREVIEW_NETWORK_FAILURE: 'Preview audit request failed.',
  PREVIEW_ORIGIN_NOT_ALLOWED: 'Preview origin is not allowlisted.',
  PREVIEW_REQUEST_TIMEOUT: 'Preview audit request timed out.',
  PREVIEW_RESPONSE_TOO_LARGE: 'Preview audit response exceeded the limit.',
  RUNTIME_ROUTE_SET_MISMATCH: 'Runtime and source route sets differ.',
  SOURCE_ROUTE_SET_MISMATCH: 'Swagger and Nest metadata route sets differ.',
  UNGATED_ADMIN_ROUTE:
    'Admin route authenticates but declares no role to authorize against.',
  UNKNOWN_GUARD: 'Route uses an unclassified guard.',
  UNSUPPORTED_ROUTE_METADATA: 'Route metadata shape is unsupported.',
};

export class RouteInventoryError extends Error {
  constructor(public readonly code: RouteInventoryErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'RouteInventoryError';
  }
}

function fail(code: RouteInventoryErrorCode): never {
  throw new RouteInventoryError(code);
}

function guardConstructor(metadata: unknown): GuardConstructor {
  if (typeof metadata === 'function') {
    return metadata as GuardConstructor;
  }
  if (
    metadata !== null &&
    typeof metadata === 'object' &&
    typeof (metadata as { constructor?: unknown }).constructor === 'function'
  ) {
    return (metadata as { constructor: GuardConstructor }).constructor;
  }
  return fail('UNKNOWN_GUARD');
}

function guardKind(
  guard: GuardConstructor,
): 'member' | 'admin' | 'partner' | 'internal' | null {
  if (MEMBER_AUTH_GUARDS.has(guard)) return 'member';
  if (ADMIN_AUTH_GUARDS.has(guard)) return 'admin';
  if (PARTNER_AUTH_GUARDS.has(guard)) return 'partner';
  if (INTERNAL_AUTH_GUARDS.has(guard)) return 'internal';
  return null;
}

function normalizeRoles(metadata: unknown): string[] {
  if (metadata === undefined) return [];
  if (
    !Array.isArray(metadata) ||
    metadata.length === 0 ||
    metadata.some((role) => typeof role !== 'string' || !ADMIN_ROLES.has(role))
  ) {
    return fail('BROKEN_ROLE_CONTRACT');
  }
  return [...new Set(metadata)].sort();
}

export function classifyRouteSecurity(input: {
  guardMetadata: readonly unknown[];
  rolesMetadata: unknown;
  isPublic: boolean;
}): {
  classification: ApiRouteClassification;
  guards: string[];
  roles: string[];
} {
  const constructors = input.guardMetadata.map(guardConstructor);
  const guards = constructors.map((guard) => {
    const name = GUARD_NAMES.get(guard);
    return name ?? fail('UNKNOWN_GUARD');
  });
  const roles = normalizeRoles(input.rolesMetadata);
  const hasAdminAuth = constructors.some((guard) =>
    ADMIN_AUTH_GUARDS.has(guard),
  );
  const hasRolesGuard = constructors.includes(RolesGuard);

  if (roles.length > 0 && (!hasAdminAuth || !hasRolesGuard || input.isPublic)) {
    return fail('BROKEN_ROLE_CONTRACT');
  }
  if (hasRolesGuard && !hasAdminAuth) {
    return fail('BROKEN_ROLE_CONTRACT');
  }

  // An admin guard authenticates; it does not authorize. `RolesGuard` fails
  // OPEN (roles.guard.ts:33 returns true when no `@Roles()` metadata exists),
  // so `AuthAdminGuard` with no declared role lets EVERY admin through —
  // `viewer` included — while classifying as a benign 'authenticated' below.
  //
  // The two checks above catch a declared role with the wrong guards. This
  // catches the inverse, which is the one that reads as safe in the inventory.
  // `@Public()` admin routes are exempt: they are unauthenticated by design and
  // are already constrained by the isPublic branch that follows.
  if (hasAdminAuth && !input.isPublic && roles.length === 0) {
    return fail('UNGATED_ADMIN_ROUTE');
  }

  const primaryKinds = new Set(
    constructors
      .map((guard) => {
        if (SUPPLEMENTAL_GUARDS.has(guard) || OPTIONAL_AUTH_GUARDS.has(guard)) {
          return null;
        }
        return guardKind(guard);
      })
      .filter((kind): kind is NonNullable<typeof kind> => kind !== null),
  );

  if (input.isPublic) {
    if (
      [...primaryKinds].some((kind) => kind !== 'admin') ||
      roles.length > 0
    ) {
      return fail('CONFLICTING_GUARDS');
    }
    return { classification: 'public', guards, roles };
  }
  if (primaryKinds.size > 1) {
    return fail('CONFLICTING_GUARDS');
  }
  if (roles.length > 0) {
    return { classification: 'role-gated', guards, roles };
  }

  const [kind] = primaryKinds;
  if (kind === 'partner') {
    return { classification: 'partner-scoped', guards, roles };
  }
  if (kind === 'internal') {
    return { classification: 'internal', guards, roles };
  }
  if (kind === 'member' || kind === 'admin') {
    return { classification: 'authenticated', guards, roles };
  }
  return { classification: 'public', guards, roles };
}

function metadataArray(target: object, key: string): unknown[] {
  const value = Reflect.getMetadata(key, target);
  if (value === undefined) return [];
  if (!Array.isArray(value)) return fail('UNSUPPORTED_ROUTE_METADATA');
  return value;
}

function pathValues(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((part) => typeof part === 'string')
  ) {
    return value;
  }
  return fail('UNSUPPORTED_ROUTE_METADATA');
}

function routeMethodValues(value: unknown): string[] {
  if (typeof value !== 'number') return fail('UNSUPPORTED_ROUTE_METADATA');
  const methods =
    value === RequestMethod.ALL
      ? ALL_REQUEST_METHODS
      : [value as RequestMethod];
  return methods.map((method) => {
    const name = RequestMethod[method];
    if (typeof name !== 'string') return fail('UNSUPPORTED_ROUTE_METADATA');
    return name.toUpperCase();
  });
}

function hasControlCharacters(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0);
    return codePoint !== undefined && (codePoint < 0x20 || codePoint === 0x7f);
  });
}

function normalizeRoutePath(
  controllerPath: string,
  methodPath: string,
): string {
  const raw = [controllerPath, methodPath]
    .flatMap((part) => part.split('/'))
    .filter(Boolean)
    .join('/');
  const withParameters = raw.replace(
    /(^|\/):([A-Za-z0-9_]+)(?=\/|$)/g,
    '$1{$2}',
  );
  if (
    withParameters.includes(':') ||
    /[*?()[\]+]/.test(withParameters) ||
    hasControlCharacters(withParameters)
  ) {
    return fail('UNSUPPORTED_ROUTE_METADATA');
  }
  return withParameters ? `/${withParameters}` : '/';
}

function readOverrideMetadata(
  methodTarget: object,
  classTarget: object,
  key: string,
): unknown {
  const methodValue = Reflect.getMetadata(key, methodTarget);
  return methodValue === undefined
    ? Reflect.getMetadata(key, classTarget)
    : methodValue;
}

/** Mirrors MaintenanceGuard: method and metadata decide, never the path. */
function routeMaintenance(
  method: string,
  methodTarget: object,
  controller: object,
): RouteMaintenance {
  const marked = (key: string) =>
    readOverrideMetadata(methodTarget, controller, key) === true;
  if (marked(MAINTENANCE_EXEMPT_KEY)) return 'exempt';
  const write =
    !['GET', 'HEAD', 'OPTIONS'].includes(method) ||
    marked(WRITES_ON_GET_KEY) ||
    marked(ADMIN_WRITE_OPERATION_KEY);
  if (!write) return 'allow';
  return marked(MAINTENANCE_CLICKOUT_KEY) ? 'clickout' : 'refuse';
}

type MetadataRow = Omit<ApiRouteInventoryRow, 'registration_index'>;

function extractMetadataRows(app: INestApplication): Map<string, MetadataRow> {
  const modules = app.get(ModulesContainer);
  const scanner = new MetadataScanner();
  const rows = new Map<string, MetadataRow>();

  for (const moduleRef of modules.values()) {
    const moduleType = moduleRef.metatype;
    if (
      moduleType &&
      (Reflect.getMetadata(MODULE_PATH, moduleType) !== undefined ||
        Reflect.getMetadata(
          `${MODULE_PATH}${modules.applicationId}`,
          moduleType,
        ) !== undefined)
    ) {
      fail('UNSUPPORTED_ROUTE_METADATA');
    }

    for (const wrapper of moduleRef.controllers.values()) {
      const controller = wrapper.metatype;
      if (!controller) continue;
      if (Reflect.getMetadata(VERSION_METADATA, controller) !== undefined) {
        fail('UNSUPPORTED_ROUTE_METADATA');
      }
      const controllerPaths = pathValues(
        Reflect.getMetadata(PATH_METADATA, controller),
      );
      const classGuards = metadataArray(controller, GUARDS_METADATA);

      for (const handler of scanner.getAllMethodNames(controller.prototype)) {
        const methodTarget = controller.prototype[handler] as object;
        const methodPathMetadata = Reflect.getMetadata(
          PATH_METADATA,
          methodTarget,
        );
        if (methodPathMetadata === undefined) continue;
        if (Reflect.getMetadata(VERSION_METADATA, methodTarget) !== undefined) {
          fail('UNSUPPORTED_ROUTE_METADATA');
        }
        const methodPaths = pathValues(methodPathMetadata);
        const methods = routeMethodValues(
          Reflect.getMetadata(METHOD_METADATA, methodTarget),
        );
        const methodGuards = metadataArray(methodTarget, GUARDS_METADATA);
        const publicMetadata = readOverrideMetadata(
          methodTarget,
          controller,
          IS_PUBLIC_KEY,
        );
        if (
          publicMetadata !== undefined &&
          typeof publicMetadata !== 'boolean'
        ) {
          fail('UNSUPPORTED_ROUTE_METADATA');
        }
        const security = classifyRouteSecurity({
          guardMetadata: [...classGuards, ...methodGuards],
          rolesMetadata: readOverrideMetadata(
            methodTarget,
            controller,
            ROLES_KEY,
          ),
          isPublic: publicMetadata === true,
        });

        for (const controllerPath of controllerPaths) {
          for (const methodPath of methodPaths) {
            const path = normalizeRoutePath(controllerPath, methodPath);
            for (const method of methods) {
              const key = `${method} ${path}`;
              if (rows.has(key)) fail('SOURCE_ROUTE_SET_MISMATCH');
              rows.set(key, {
                method,
                path,
                controller: controller.name,
                handler,
                classification: security.classification,
                guards: [...security.guards],
                roles: [...security.roles],
                raw_body:
                  Reflect.getMetadata(RAW_BODY_ROUTE_KEY, methodTarget) ===
                  true,
                maintenance: routeMaintenance(method, methodTarget, controller),
                rate_limit: routeRateLimit(security.guards, methodTarget),
              });
            }
          }
        }
      }
    }
  }
  if (rows.size === 0) fail('SOURCE_ROUTE_SET_MISMATCH');
  return rows;
}

/**
 * The order Express tries routes in, read from the initialised router: Nest
 * registers each route as one layer, and the first layer whose path and method
 * match handles the request. Keyed "METHOD /path" like the metadata rows.
 */
function expressRouteOrder(app: INestApplication): Map<string, number> {
  const instance = app.getHttpAdapter().getInstance() as {
    router?: { stack?: unknown };
  };
  const stack = instance.router?.stack;
  if (!Array.isArray(stack)) return fail('RUNTIME_ROUTE_SET_MISMATCH');
  const order = new Map<string, number>();
  for (const layer of stack as Array<{ route?: unknown }>) {
    if (layer.route === undefined) continue;
    const route = layer.route as { path?: unknown; methods?: unknown };
    if (typeof route.path !== 'string') fail('UNSUPPORTED_ROUTE_METADATA');
    const path = normalizeRoutePath(route.path as string, '');
    for (const [method, enabled] of Object.entries(asRecord(route.methods))) {
      // `_all` (router.all) would match every method at one position; the
      // API registers none, and the matcher does not model it.
      if (enabled !== true || method === '_all') {
        fail('UNSUPPORTED_ROUTE_METADATA');
      }
      const key = `${method.toUpperCase()} ${path}`;
      if (order.has(key)) fail('RUNTIME_ROUTE_SET_MISMATCH');
      order.set(key, order.size);
    }
  }
  return order;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return fail('INVALID_OPENAPI_DOCUMENT');
  }
  return value as Record<string, unknown>;
}

function extractOpenApiRouteKeys(document: unknown): string[] {
  const root = asRecord(document);
  const paths = asRecord(root.paths);
  const keys: string[] = [];
  const operationIds = new Set<string>();

  for (const [path, rawPathItem] of Object.entries(paths)) {
    if (
      !path.startsWith('/') ||
      path.includes('?') ||
      path.includes('#') ||
      hasControlCharacters(path)
    ) {
      fail('INVALID_OPENAPI_DOCUMENT');
    }
    const pathItem = asRecord(rawPathItem);
    for (const field of Object.keys(pathItem)) {
      if (
        !OPENAPI_PATH_ITEM_FIELDS.has(field as (typeof OPENAPI_METHODS)[number])
      ) {
        fail('INVALID_OPENAPI_DOCUMENT');
      }
    }
    for (const method of OPENAPI_METHODS) {
      if (pathItem[method] === undefined) continue;
      const operation = asRecord(pathItem[method]);
      const operationId = operation.operationId;
      if (
        typeof operationId !== 'string' ||
        operationId.length === 0 ||
        hasControlCharacters(operationId) ||
        operationIds.has(operationId)
      ) {
        fail('INVALID_OPENAPI_DOCUMENT');
      }
      operationIds.add(operationId);
      keys.push(routeContractKey(method.toUpperCase(), path, operationId));
    }
  }
  if (keys.length === 0 || new Set(keys).size !== keys.length) {
    fail('INVALID_OPENAPI_DOCUMENT');
  }
  return keys.sort();
}

function routeContractKey(
  method: string,
  path: string,
  operationId: string,
): string {
  return JSON.stringify([method, path, operationId]);
}

function inventoryRouteContractKey(
  route: Pick<
    ApiRouteInventoryRow,
    'method' | 'path' | 'controller' | 'handler'
  >,
): string {
  return routeContractKey(
    route.method,
    route.path,
    `${route.controller}_${route.handler}`,
  );
}

function sourceSwaggerDocument(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('GoGoCash API')
    .setDescription('GoGoCash customer, affiliate, and operations API')
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'Authorization',
        in: 'header',
      },
      'access-token',
    )
    .build();
  return SwaggerModule.createDocument(app, config);
}

function assertExactRouteKeys(
  expected: readonly string[],
  actual: readonly string[],
  code: 'RUNTIME_ROUTE_SET_MISMATCH' | 'SOURCE_ROUTE_SET_MISMATCH',
): void {
  if (
    expected.length !== actual.length ||
    expected.some((key, index) => key !== actual[index])
  ) {
    fail(code);
  }
}

function buildApiRouteInventory(
  app: INestApplication,
  sourceRevision: string,
): ApiRouteInventory {
  const revision = sourceRevision.trim().toLowerCase();
  if (!FULL_GIT_REVISION.test(revision)) fail('INVALID_SOURCE_REVISION');

  const metadataRows = extractMetadataRows(app);
  const metadataKeys = [...metadataRows.keys()].sort();
  const metadataContracts = metadataKeys
    .map((key) => inventoryRouteContractKey(metadataRows.get(key)!))
    .sort();
  const swaggerKeys = extractOpenApiRouteKeys(sourceSwaggerDocument(app));
  assertExactRouteKeys(
    metadataContracts,
    swaggerKeys,
    'SOURCE_ROUTE_SET_MISMATCH',
  );
  const order = expressRouteOrder(app);
  assertExactRouteKeys(
    metadataKeys,
    [...order.keys()].sort(),
    'RUNTIME_ROUTE_SET_MISMATCH',
  );
  const routes: ApiRouteInventoryRow[] = metadataKeys.map((key) => ({
    ...metadataRows.get(key)!,
    registration_index: order.get(key)!,
  }));
  const count = (classification: ApiRouteClassification) =>
    routes.filter((route) => route.classification === classification).length;

  return {
    schema: API_ROUTE_INVENTORY_SCHEMA,
    source_revision: revision,
    counts: {
      total: routes.length,
      controllers: new Set(routes.map((route) => route.controller)).size,
      paths: new Set(routes.map((route) => route.path)).size,
      public: count('public'),
      authenticated: count('authenticated'),
      role_gated: count('role-gated'),
      partner_scoped: count('partner-scoped'),
      internal: count('internal'),
    },
    routes,
  };
}

export async function createApiRouteInventory(
  sourceRevision: string,
): Promise<ApiRouteInventory> {
  // AppModule selects Telegram routes during module evaluation. Pin the
  // production-safe preview graph before its first load so ambient developer
  // variables cannot alter evidence for the same source revision. A runtime
  // that exposes any additional route still fails the exact route-set check.
  const routeEnvironment = {
    NODE_ENV: process.env.NODE_ENV,
    APP_ENV: process.env.APP_ENV,
    TELEGRAM_BOT_TOKEN: process.env.TELEGRAM_BOT_TOKEN,
    TELEGRAM_POLLER_ENABLED: process.env.TELEGRAM_POLLER_ENABLED,
    TELEGRAM_INSECURE_LOGIN_PAGES: process.env.TELEGRAM_INSECURE_LOGIN_PAGES,
  };
  let app: INestApplication;
  try {
    process.env.NODE_ENV = 'production';
    process.env.APP_ENV = 'preview';
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_POLLER_ENABLED;
    process.env.TELEGRAM_INSECURE_LOGIN_PAGES = 'false';
    const { AppModule } = require('../app.module') as {
      AppModule: Type<unknown>;
    };
    app = await NestFactory.create(AppModule, {
      preview: true,
      snapshot: true,
      logger: false,
      abortOnError: false,
    });
  } finally {
    for (const [key, value] of Object.entries(routeEnvironment)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
  try {
    // Preview mode instantiates no providers, so init only registers the
    // routes on Express: the registration order is read from the router.
    await app.init();
    return buildApiRouteInventory(app, sourceRevision);
  } finally {
    await app.close();
  }
}

export function assertCleanApiTree(porcelainOutput: string): void {
  if (porcelainOutput.trim() !== '') fail('DIRTY_API_TREE');
}

function allowlistedPreviewOrigin(candidate: string): string {
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return fail('PREVIEW_ORIGIN_NOT_ALLOWED');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== '/' ||
    parsed.search ||
    parsed.hash ||
    !PREVIEW_ORIGIN_ALLOWLIST.has(parsed.origin)
  ) {
    return fail('PREVIEW_ORIGIN_NOT_ALLOWED');
  }
  return parsed.origin;
}

async function readBoundedBody(response: Response): Promise<string> {
  const rawLength = response.headers.get('content-length');
  if (rawLength !== null) {
    if (!/^\d+$/.test(rawLength)) fail('PREVIEW_RESPONSE_TOO_LARGE');
    const contentLength = Number(rawLength);
    if (
      !Number.isSafeInteger(contentLength) ||
      contentLength > MAX_PREVIEW_BODY_BYTES
    ) {
      fail('PREVIEW_RESPONSE_TOO_LARGE');
    }
  }
  if (!response.body) return '';

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      length += value.byteLength;
      if (length > MAX_PREVIEW_BODY_BYTES) {
        await reader.cancel();
        fail('PREVIEW_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    return fail('PREVIEW_INVALID_JSON');
  }
}

type FetchImplementation = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

async function fetchPreviewJson(
  origin: string,
  path: string,
  expectedRevision: string,
  fetchImpl: FetchImplementation,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    PREVIEW_REQUEST_TIMEOUT_MS,
  );
  let response: Response | undefined;
  try {
    try {
      response = await fetchImpl(`${origin}${path}`, {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          accept: 'application/json',
          'cache-control': 'no-cache',
          pragma: 'no-cache',
        },
      });
    } catch {
      if (controller.signal.aborted) fail('PREVIEW_REQUEST_TIMEOUT');
      fail('PREVIEW_NETWORK_FAILURE');
    }
    if (!response.ok) fail('PREVIEW_HTTP_FAILURE');
    const responseRevision = response.headers
      .get(DEPLOYMENT_REVISION_HEADER)
      ?.trim()
      .toLowerCase();
    if (
      !responseRevision ||
      !FULL_GIT_REVISION.test(responseRevision) ||
      responseRevision !== expectedRevision
    ) {
      fail('DEPLOYMENT_PROOF_MISMATCH');
    }
    const contentType = response.headers
      .get('content-type')
      ?.toLowerCase()
      .split(';', 1)[0]
      ?.trim();
    if (
      !contentType ||
      (contentType !== 'application/json' &&
        !/^application\/[a-z0-9!#$&^_.+-]+\+json$/.test(contentType))
    ) {
      fail('PREVIEW_INVALID_JSON');
    }
    let body: string;
    try {
      body = await readBoundedBody(response);
    } catch (error) {
      if (error instanceof RouteInventoryError) throw error;
      if (controller.signal.aborted) fail('PREVIEW_REQUEST_TIMEOUT');
      fail('PREVIEW_NETWORK_FAILURE');
    }
    try {
      return JSON.parse(body) as unknown;
    } catch {
      return fail('PREVIEW_INVALID_JSON');
    }
  } finally {
    if (response && !response.bodyUsed) {
      controller.abort();
      void response.body?.cancel().catch(() => undefined);
    }
    clearTimeout(timeout);
  }
}

function assertDeploymentProof(proof: unknown, expectedRevision: string): void {
  const record = asRecord(proof);
  if (
    record.schema !== DEPLOYMENT_REVISION_SCHEMA ||
    record.environment !== 'preview' ||
    typeof record.revision !== 'string' ||
    !FULL_GIT_REVISION.test(record.revision) ||
    record.revision !== expectedRevision
  ) {
    fail('DEPLOYMENT_PROOF_MISMATCH');
  }
}

export async function verifyPreviewRouteInventory(input: {
  sourceInventory: ApiRouteInventory;
  previewOrigin: string;
  expectedRevision: string;
  fetchImpl?: FetchImplementation;
}): Promise<PreviewRouteVerification> {
  const origin = allowlistedPreviewOrigin(input.previewOrigin);
  const revision = input.expectedRevision.trim().toLowerCase();
  if (
    !FULL_GIT_REVISION.test(revision) ||
    input.sourceInventory.source_revision !== revision
  ) {
    fail('DEPLOYMENT_PROOF_MISMATCH');
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const proof = await fetchPreviewJson(
    origin,
    DEPLOYMENT_PROOF_PATH,
    revision,
    fetchImpl,
  );
  assertDeploymentProof(proof, revision);
  const runtimeDocument = await fetchPreviewJson(
    origin,
    OPENAPI_DOCUMENT_PATH,
    revision,
    fetchImpl,
  );
  const sourceKeys = input.sourceInventory.routes
    .map(inventoryRouteContractKey)
    .sort();
  const runtimeKeys = extractOpenApiRouteKeys(runtimeDocument);
  assertExactRouteKeys(sourceKeys, runtimeKeys, 'RUNTIME_ROUTE_SET_MISMATCH');
  return {
    environment: 'preview',
    revision,
    runtime_route_count: runtimeKeys.length,
    route_sets_match: true,
  };
}
