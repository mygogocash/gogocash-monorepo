import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  ForbiddenException,
  HttpException,
  RequestMethod,
  type CanActivate,
  type DynamicModule,
  type Type,
} from '@nestjs/common';
import {
  EXCEPTION_FILTERS_METADATA,
  FILTER_CATCH_EXCEPTIONS,
  GLOBAL_MODULE_METADATA,
  GUARDS_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  OPTIONAL_DEPS_METADATA,
  PARAMTYPES_METADATA,
  PATH_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
import { APP_FILTER, APP_GUARD, Reflector } from '@nestjs/core';
import { ExceptionsHandler } from '@nestjs/core/exceptions/exceptions-handler';
import {
  ExecutionContextHost,
  FORBIDDEN_MESSAGE,
  GuardsConsumer,
} from '@nestjs/core/internal';
import { JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Error as MongooseError, Mongoose, Types } from 'mongoose';

import { MaintenanceGuard } from '../common/maintenance.guard';
import { SanitisedExceptionFilter } from '../common/sanitised-exception.filter';
import {
  ADMIN_AUTHZ_MATRIX_GENERATED_FROM,
  ADMIN_AUTHZ_MATRIX_SCHEMA,
  MATRIX_ENV_KEYS,
  MATRIX_NOW,
  MATRIX_SECRET_ENV_KEY,
  MATRIX_TEST_SECRET,
  planAdminAuthzCases,
  type AdminAuthzMatrix,
  type AdminAuthzMatrixCase,
  type MatrixAdminRow,
  type MatrixExpectation,
  type PlannedCase,
} from './admin-authz-matrix.plan';
import { AuthAdminGuard } from './jwt-auth-admin.guard';
import { PERMISSIONS_KEY } from './permissions.decorator';
import { RolesGuard } from './roles.guard';
import {
  AdminRoleRecord,
  AdminRoleRecordSchema,
} from './roles/admin-role.schema';
import { AdminRoleService } from './roles/admin-role.service';
import { USER_ADMIN_COLLECTION } from './user-admin/schemas/user-admin.schema';

/**
 * Golden authorization matrix for the role-gated W1 admin ops (migration S1,
 * W1 admin-api plan "Auth & authorization"). The Workers admin API must
 * answer every case exactly as Nest does, so the expectations here are not
 * written by hand: each case runs through Nest's REAL guards (the global
 * MaintenanceGuard, then the route's own AuthAdminGuard/RolesGuard chain in
 * Nest's order) with the real Reflector over the real controller classes and
 * handlers, and a refusal goes through the real SanitisedExceptionFilter.
 *
 * Only I/O is stubbed: the raw-driver `useradmins.findOne` the auth guard
 * makes, the `admin_roles` read behind AdminRoleService, process.env and the
 * clock. The admin_roles filter is still cast by mongoose itself (Query#cast
 * over the real AdminRoleRecord schema, on a model that never connects), so a
 * padded or uncastable role id behaves as it does in production. Which guard
 * instances a route gets, and whether RolesGuard receives AdminRoleService, is
 * resolved from the module graph with Nest's own lookup rules
 * (injector.lookupComponentInImports), so a module that stops importing
 * AdminRoleModule changes the matrix.
 *
 * packages/workers-kernel/test/fixtures/admin-authz-matrix.json is the
 * committed output; admin-authz-matrix.golden.spec.ts fails when it is stale.
 * Regenerate with `npm run audit:admin-authz-matrix -w gogocash-api`. The
 * inputs (contract, test identity, dimension plan) live in
 * admin-authz-matrix.plan.ts.
 */

type ManifestRoute = {
  op: string;
  method: string;
  path: string;
  registration_index: number;
  controller: string;
  handler: string;
  classification: string;
  guards: string[];
  /** The v2 admin facts Nest's booted container recorded; null without AuthAdminGuard. */
  admin: { money_approval: string | null; role_service: boolean | null } | null;
};

function fail(code: string): never {
  throw new Error(code);
}

const REPO_ROOT = path.resolve(__dirname, '../../../..');

function readRepoJson<T>(relativePath: string): T {
  return JSON.parse(
    readFileSync(path.join(REPO_ROOT, relativePath), 'utf8'),
  ) as T;
}

/** The W1 ops the route manifest classifies role-gated, in manifest order. */
export function readW1RoleGatedRoutes(): ManifestRoute[] {
  const waves = readRepoJson<{ waves: Record<string, { ops: string[] }> }>(
    'packages/api-contract/waves.json',
  );
  const manifest = readRepoJson<{ routes: ManifestRoute[] }>(
    'packages/api-contract/route-manifest.json',
  );
  const w1 = waves.waves.W1?.ops ?? fail('W1_WAVE_MISSING');
  for (const op of w1) {
    if (manifest.routes.filter((route) => route.op === op).length !== 1) {
      fail('W1_OP_NOT_IN_MANIFEST');
    }
  }
  const ops = new Set(w1);
  return manifest.routes.filter(
    (route) => ops.has(route.op) && route.classification === 'role-gated',
  );
}

// ---------------------------------------------------------------------------
// Module graph: Nest's provider visibility, read from decorator metadata.
// ---------------------------------------------------------------------------

type ModuleNode = {
  metatype: Type<unknown>;
  providers: Map<unknown, unknown>;
  /** Every `{ provide: APP_GUARD | APP_FILTER }`; Nest keys each uniquely. */
  appEnhancers: { token: unknown; provider: unknown }[];
  exports: Set<unknown>;
  imports: ModuleNode[];
  controllers: Type<unknown>[];
  global: boolean;
};

function providerToken(provider: unknown): unknown {
  return typeof provider === 'object' && provider !== null
    ? (provider as { provide: unknown }).provide
    : provider;
}

function exportToken(exported: unknown): unknown {
  if (typeof exported === 'object' && exported !== null) {
    if ('module' in exported) return (exported as DynamicModule).module;
    if ('provide' in exported)
      return (exported as { provide: unknown }).provide;
  }
  return exported;
}

async function scanModuleGraph(root: Type<unknown>): Promise<ModuleNode[]> {
  const byKey = new Map<unknown, ModuleNode>();
  const order: ModuleNode[] = [];

  const visit = async (entry: unknown): Promise<ModuleNode> => {
    let resolved = await entry;
    if (
      typeof resolved === 'object' &&
      resolved !== null &&
      'forwardRef' in resolved
    ) {
      resolved = (resolved as { forwardRef: () => unknown }).forwardRef();
    }
    if (!resolved) fail('UNDEFINED_MODULE_IMPORT');
    const dynamic =
      typeof resolved === 'function' ? undefined : (resolved as DynamicModule);
    const metatype = (dynamic ? dynamic.module : resolved) as Type<unknown>;
    const key = dynamic ?? metatype;
    const known = byKey.get(key);
    if (known) return known;

    const node: ModuleNode = {
      metatype,
      providers: new Map(),
      appEnhancers: [],
      exports: new Set(),
      imports: [],
      controllers: [],
      global:
        Reflect.getMetadata(GLOBAL_MODULE_METADATA, metatype) === true ||
        dynamic?.global === true,
    };
    byKey.set(key, node);
    order.push(node);
    // Nest concatenates the class metadata with the dynamic module's own.
    const read = (property: string): unknown[] => [
      ...((Reflect.getMetadata(property, metatype) as unknown[]) ?? []),
      ...(((dynamic as unknown as Record<string, unknown> | undefined)?.[
        property
      ] as unknown[]) ?? []),
    ];
    for (const provider of read(MODULE_METADATA.PROVIDERS)) {
      const token = providerToken(provider);
      if (token === APP_GUARD || token === APP_FILTER) {
        node.appEnhancers.push({ token, provider });
      } else {
        node.providers.set(token, provider);
      }
    }
    for (const exported of read(MODULE_METADATA.EXPORTS)) {
      node.exports.add(exportToken(exported));
    }
    node.controllers.push(
      ...(read(MODULE_METADATA.CONTROLLERS) as Type<unknown>[]),
    );
    for (const imported of read(MODULE_METADATA.IMPORTS)) {
      node.imports.push(await visit(imported));
    }
    return node;
  };

  await visit(root);
  // DependenciesScanner.bindGlobalScope: every global module is appended to
  // every other module's imports.
  const globals = order.filter((node) => node.global);
  for (const node of order) {
    for (const global of globals) {
      if (global !== node && !node.imports.includes(global)) {
        node.imports.push(global);
      }
    }
  }
  return order;
}

/**
 * Injector.lookupComponent + lookupComponentInImports: own providers first,
 * then imported modules that both provide and export the token; below the
 * first level only through modules the parent re-exports.
 */
function lookupProvider(
  scope: ModuleNode,
  token: unknown,
): { node: ModuleNode; provider: unknown } | undefined {
  if (scope.providers.has(token)) {
    return { node: scope, provider: scope.providers.get(token) };
  }
  const registry = new Set<ModuleNode>();
  const inImports = (
    moduleRef: ModuleNode,
    traversing: boolean,
  ): ModuleNode | undefined => {
    const children = traversing
      ? moduleRef.imports.filter((child) =>
          moduleRef.exports.has(child.metatype),
        )
      : moduleRef.imports;
    for (const child of children) {
      if (registry.has(child)) continue;
      registry.add(child);
      if (!child.exports.has(token) || !child.providers.has(token)) {
        const found = inImports(child, true);
        if (found) return found;
        continue;
      }
      return child;
    }
    return undefined;
  };
  const node = inImports(scope, false);
  return node ? { node, provider: node.providers.get(token) } : undefined;
}

// ---------------------------------------------------------------------------
// I/O stubs. Each case swaps `state.db`; the guard instances stay per route,
// as Nest keeps them per module.
// ---------------------------------------------------------------------------

type IoState = { db: AdminAuthzMatrixCase['db']; fault?: string };

/**
 * A stub met input it does not model. It throws inside a guard, which could
 * turn the error into a refusal, so the fault is also recorded and runCase
 * fails the run instead of writing that refusal into the matrix.
 */
function harnessFault(state: IoState, code: string): never {
  state.fault = code;
  throw new Error(code);
}

/**
 * A read the case says fails. The stubs throw it where the database would reject:
 * the useradmins read (the guard answers 503) and the admin_roles read (no guard
 * catches it, so the filter answers 500).
 */
class SimulatedReadFailure extends Error {
  override readonly name = 'SimulatedReadFailure';
}

/**
 * Wraps an object the guards or the filter reach through. It answers only the
 * members the matrix models. Reading, writing or testing for any other member
 * (`in`, hasOwnProperty, a property descriptor) is a harness fault, and so is
 * listing the keys at all: the real object has members the matrix does not
 * record (a real request always carries `host`). The run then fails instead of
 * recording whatever a stub happens to answer. Symbols (inspection, iteration)
 * pass through.
 */
function modelled<T extends object>(
  state: IoState,
  name: string,
  target: T,
  members: readonly string[],
): T {
  const allowed = new Set<PropertyKey>(members);
  const check = (property: string | symbol): void => {
    if (typeof property !== 'symbol' && !allowed.has(property)) {
      harnessFault(state, `UNMODELLED_${name}.${property}`);
    }
  };
  return new Proxy(target, {
    get(object, property, receiver) {
      check(property);
      return Reflect.get(object, property, receiver);
    },
    set(object, property, value, receiver) {
      check(property);
      return Reflect.set(object, property, value, receiver);
    },
    has(object, property) {
      check(property);
      return Reflect.has(object, property);
    },
    getOwnPropertyDescriptor(object, property) {
      check(property);
      return Reflect.getOwnPropertyDescriptor(object, property);
    },
    ownKeys() {
      return harnessFault(state, `UNMODELLED_${name}.(keys)`);
    },
  });
}

function useradminConnection(state: IoState) {
  return modelled(
    state,
    'CONNECTION',
    {
      collection(name: string) {
        if (name !== USER_ADMIN_COLLECTION) {
          harnessFault(state, 'UNEXPECTED_COLLECTION');
        }
        return modelled(
          state,
          'USERADMIN_COLLECTION',
          {
            // Mongo semantics for the guard's call: match on `_id`, inclusion
            // projection, `_id` always returned.
            async findOne(
              filter: { _id: Types.ObjectId },
              options: { projection: Record<string, 1> },
            ) {
              // The guard asks by an ObjectId `_id`, with an inclusion projection, and nothing else.
              if (
                Object.keys(filter).join() !== '_id' ||
                !(filter._id instanceof Types.ObjectId)
              ) {
                harnessFault(state, 'UNMODELLED_USERADMIN_FILTER');
              }
              if (
                Object.keys(options).join() !== 'projection' ||
                Object.values(options.projection).some((value) => value !== 1)
              ) {
                harnessFault(state, 'UNMODELLED_USERADMIN_PROJECTION');
              }
              const row = state.db.useradmin;
              if (row === 'read-error') {
                throw new SimulatedReadFailure(
                  'matrix: simulated useradmins read failure',
                );
              }
              if (row === 'missing') return null;
              const id = new Types.ObjectId(row._id);
              if (!id.equals(filter._id)) return null;
              const projected: Record<string, unknown> = { _id: id };
              for (const field of Object.keys(options.projection)) {
                if (field in row) {
                  projected[field] = row[field as keyof MatrixAdminRow];
                }
              }
              return projected;
            },
          },
          ['findOne'],
        );
      },
    },
    ['collection'],
  );
}

/**
 * The admin_roles model AdminRoleService reads through. Mongoose casts a
 * query's filter before anything reaches the server, and that cast is
 * behaviour, not I/O: `roleId` is a trimmed String path, so a padded id is
 * trimmed, and a value mongoose cannot cast (a role named `__proto__` looks up
 * Object.prototype) rejects the read. So the filter goes through mongoose's own
 * Query#cast over the real AdminRoleRecord schema, on a model that never
 * connects; only the read itself answers from the case's rows.
 */
function adminRoleModel(state: IoState) {
  const offline = new Mongoose().model(
    AdminRoleRecord.name,
    AdminRoleRecordSchema,
  );
  return modelled(
    state,
    'ADMIN_ROLE_MODEL',
    {
      // AdminRoleService.permissionsForRole: findOne({ roleId, system: false })
      // .lean().exec(). Equality on both cast fields, first row in array order.
      findOne(filter: Record<string, unknown>) {
        if (Object.keys(filter).sort().join() !== 'roleId,system') {
          harnessFault(state, 'UNMODELLED_ADMIN_ROLES_FILTER');
        }
        const query = offline.findOne(filter);
        return modelled(
          state,
          'ADMIN_ROLE_QUERY',
          {
            lean: () =>
              modelled(
                state,
                'ADMIN_ROLE_LEAN',
                {
                  exec: async () => {
                    const cast = query.cast(offline) as {
                      roleId?: unknown;
                      system?: unknown;
                    };
                    if (
                      typeof cast.roleId !== 'string' ||
                      typeof cast.system !== 'boolean'
                    ) {
                      harnessFault(state, 'UNSUPPORTED_ADMIN_ROLES_FILTER');
                    }
                    const roles = state.db.adminRoles;
                    if (roles === 'read-error') {
                      throw new SimulatedReadFailure(
                        'matrix: simulated admin_roles read failure',
                      );
                    }
                    const row = roles.find(
                      (entry) =>
                        entry.roleId === cast.roleId &&
                        entry.system === cast.system,
                    );
                    return row
                      ? { ...row, permissions: [...row.permissions] }
                      : null;
                  },
                },
                ['exec'],
              ),
          },
          ['lean'],
        );
      },
    },
    ['findOne'],
  );
}

/**
 * Builds a guard the way Nest's injector would in `scope`: constructor
 * tokens from design/self-declared metadata, @Optional() honoured, I/O
 * tokens swapped for stubs. Only the classes the admin guards depend on are
 * constructible, and any other class or provider shape fails loudly so a new
 * dependency is reviewed. Two paths pass through as Nest itself would: a
 * value provider (JwtModule.register's JWT_MODULE_OPTIONS, for one) and an
 * @Optional() dependency that nothing provides (RolesGuard's
 * AdminRoleService in modules that do not import it), which resolves to
 * undefined.
 */
function createInjector(state: IoState) {
  const reflector = new Reflector();
  const stubs = new Map<unknown, unknown>([
    [getConnectionToken(), useradminConnection(state)],
    [getModelToken(AdminRoleRecord.name), adminRoleModel(state)],
  ]);
  const constructible = new Set<unknown>([
    MaintenanceGuard,
    AuthAdminGuard,
    RolesGuard,
    JwtService,
    AdminRoleService,
  ]);

  const construct = (metatype: Type<unknown>, scope: ModuleNode): unknown => {
    if (!constructible.has(metatype)) fail('UNSUPPORTED_GUARD_DEPENDENCY');
    const designTypes =
      (Reflect.getMetadata(PARAMTYPES_METADATA, metatype) as unknown[]) ?? [];
    const declared =
      (Reflect.getMetadata(SELF_DECLARED_DEPS_METADATA, metatype) as {
        index: number;
        param: unknown;
      }[]) ?? [];
    const optional =
      (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, metatype) as number[]) ?? [];
    const length = Math.max(
      designTypes.length,
      ...declared.map((entry) => entry.index + 1),
    );
    const args = Array.from({ length }, (_, index) => {
      const token =
        declared.find((entry) => entry.index === index)?.param ??
        designTypes[index];
      return resolve(token, scope, optional.includes(index));
    });
    return new metatype(...args);
  };

  const resolve = (
    token: unknown,
    scope: ModuleNode,
    optional: boolean,
  ): unknown => {
    // InternalCoreModule (global) provides the Reflector everywhere.
    if (token === Reflector) return reflector;
    if (stubs.has(token)) return stubs.get(token);
    const found = lookupProvider(scope, token);
    if (!found) {
      if (optional) return undefined;
      fail('UNRESOLVED_GUARD_DEPENDENCY');
    }
    const provider = found.provider as {
      useValue?: unknown;
      useClass?: Type<unknown>;
    };
    if (typeof provider === 'function') {
      return construct(provider as Type<unknown>, found.node);
    }
    if (provider && 'useValue' in provider) return provider.useValue;
    if (provider?.useClass) return construct(provider.useClass, found.node);
    return fail('UNSUPPORTED_GUARD_DEPENDENCY');
  };

  return { construct, reflector };
}

// ---------------------------------------------------------------------------
// Routes: controller class, handler and guard chain, checked against the
// manifest so a stale manifest cannot silently mis-target a case.
// ---------------------------------------------------------------------------

type PreparedRoute = {
  route: ManifestRoute;
  controller: Type<unknown>;
  handler: (...args: unknown[]) => unknown;
  guards: CanActivate[];
  permissions: string[];
};

function joinRoutePath(controllerPath: unknown, methodPath: unknown): string {
  const segments = [controllerPath, methodPath]
    .map((value) => (Array.isArray(value) ? value[0] : value))
    .map((value) => String(value ?? ''))
    .join('/')
    .split('/')
    .filter(Boolean)
    .map((segment) =>
      segment.startsWith(':') ? `{${segment.slice(1)}}` : segment,
    );
  return `/${segments.join('/')}`;
}

function prepareRoutes(
  routes: ManifestRoute[],
  modules: ModuleNode[],
  injector: ReturnType<typeof createInjector>,
): PreparedRoute[] {
  const enhancers = modules.flatMap((node) =>
    node.appEnhancers.map((entry) => ({ ...entry, node })),
  );
  if (enhancers.some((entry) => entry.token === APP_FILTER)) {
    fail('UNSUPPORTED_APP_FILTER');
  }
  const appGuards = enhancers.filter((entry) => entry.token === APP_GUARD);
  // One global guard today (MaintenanceGuard). A second one needs its order
  // modelled before this matrix can claim Nest's order.
  if (appGuards.length !== 1) fail('UNSUPPORTED_APP_GUARDS');
  const globalGuards = appGuards.map((entry) => {
    const provider = entry.provider as { useClass?: Type<unknown> };
    if (!provider.useClass) fail('UNSUPPORTED_APP_GUARDS');
    return injector.construct(provider.useClass, entry.node) as CanActivate;
  });

  return routes.map((route) => {
    const hosts = modules.filter((node) =>
      node.controllers.some(
        (controller) => controller?.name === route.controller,
      ),
    );
    if (hosts.length !== 1) fail('CONTROLLER_HOST_NOT_UNIQUE');
    const host = hosts[0];
    const controller = host.controllers.find(
      (candidate) => candidate?.name === route.controller,
    );
    const handler = controller.prototype[route.handler] as
      ((...args: unknown[]) => unknown) | undefined;
    if (typeof handler !== 'function') fail('MANIFEST_HANDLER_MISSING');
    const method = Reflect.getMetadata(METHOD_METADATA, handler) as number;
    if (RequestMethod[method] !== route.method) {
      fail('MANIFEST_HANDLER_MISMATCH');
    }
    if (
      joinRoutePath(
        Reflect.getMetadata(PATH_METADATA, controller),
        Reflect.getMetadata(PATH_METADATA, handler),
      ) !== route.path
    ) {
      fail('MANIFEST_HANDLER_MISMATCH');
    }
    if (
      Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, controller) ||
      Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, handler)
    ) {
      fail('UNSUPPORTED_ROUTE_FILTER');
    }
    // GuardsContextCreator: global, then class, then method guards.
    const routeGuardTypes = [
      ...((Reflect.getMetadata(GUARDS_METADATA, controller) as unknown[]) ??
        []),
      ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[]) ?? []),
    ];
    if (
      JSON.stringify(
        routeGuardTypes.map((guard) => (guard as { name?: string }).name),
      ) !== JSON.stringify(route.guards)
    ) {
      fail('MANIFEST_GUARDS_MISMATCH');
    }
    // One instance per guard class per route. These guards hold no per-request
    // state, so this behaves as Nest's per-module instances do for them.
    const instances = new Map<unknown, CanActivate>();
    const routeGuards = routeGuardTypes.map((guard) => {
      if (typeof guard !== 'function') fail('UNSUPPORTED_GUARD_INSTANCE');
      if (!instances.has(guard)) {
        instances.set(
          guard,
          injector.construct(guard as Type<unknown>, host) as CanActivate,
        );
      }
      return instances.get(guard);
    });
    // The harness does not model @MoneyApproval: a route that gains it must fail here, not record an answer without it.
    if (!route.admin) fail('MANIFEST_ADMIN_FACTS_MISSING');
    if (route.admin.money_approval !== null)
      fail('MONEY_APPROVAL_NOT_MODELLED');
    // Whether RolesGuard got AdminRoleService is this harness's own copy of Nest's
    // injection (lookupProvider above). Nest's booted container recorded it in the
    // manifest, so the two must agree for every route.
    const rolesGuard = routeGuards.find(
      (guard) => guard instanceof RolesGuard,
    ) as RolesGuard | undefined;
    const roleServiceInjected = rolesGuard
      ? (rolesGuard as unknown as { adminRoles?: unknown })
          .adminRoles instanceof AdminRoleService
      : null;
    if (roleServiceInjected !== route.admin.role_service)
      fail('ROLE_SERVICE_MISMATCH');
    const permissions =
      injector.reflector.getAllAndOverride<string[] | undefined>(
        PERMISSIONS_KEY,
        [handler, controller],
      ) ?? [];
    return {
      route,
      controller,
      handler,
      guards: [...globalGuards, ...routeGuards],
      permissions,
    };
  });
}

// ---------------------------------------------------------------------------
// Running one case through Nest's guard consumer and exception handler.
// ---------------------------------------------------------------------------

class RecordingResponse {
  statusCode = 200;
  headers: Record<string, string> = {};
  body: Record<string, unknown> | undefined;

  setHeader(name: string, value: unknown): this {
    this.headers[name.toLowerCase()] = String(value);
    return this;
  }

  status(code: number): this {
    this.statusCode = code;
    return this;
  }

  json(body: Record<string, unknown>): this {
    this.body = body;
    return this;
  }
}

/** The request object the guards read: method, url, the headers, and request.user once a guard sets it. */
type RecordedRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  user?: unknown;
};

/**
 * The failures a guard may raise into the filter: Nest's HTTP exceptions, the
 * stubs' read failures, and mongoose's cast of a role id it cannot cast (the
 * API answers that 500, as the matrix records).
 */
function isModelledFailure(error: unknown): boolean {
  return (
    error instanceof HttpException ||
    error instanceof SimulatedReadFailure ||
    error instanceof MongooseError.CastError
  );
}

async function runCase(
  prepared: PreparedRoute,
  input: PlannedCase,
  state: IoState,
  consumer: GuardsConsumer,
  exceptions: ExceptionsHandler,
): Promise<MatrixExpectation> {
  state.db = input.db;
  delete state.fault;
  for (const key of MATRIX_ENV_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(input.env)) {
    process.env[key] = value;
  }
  // The request URL is the manifest path template itself, so a refusal's
  // `path` is reproducible from `op.path` alone (README).
  const headers: Record<string, string> =
    input.request.authorization === null
      ? {}
      : { authorization: input.request.authorization };
  // Only Authorization is modelled. Any other header read (host, cookie, ...)
  // is a fault: a real request carries headers the matrix does not record.
  const request: RecordedRequest = modelled(
    state,
    'REQUEST',
    {
      method: input.request.method,
      url: prepared.route.path,
      headers: modelled(state, 'REQUEST_HEADERS', headers, ['authorization']),
    },
    ['method', 'url', 'headers', 'user'],
  );
  const response = modelled(state, 'RESPONSE', new RecordingResponse(), [
    'statusCode',
    'headers',
    'body',
    'setHeader',
    'status',
    'json',
  ]);
  const args = [request, response, () => undefined];
  let refusal: MatrixExpectation | undefined;
  try {
    // RouterExecutionContext.createGuardsFn.
    const allowed = await consumer.tryActivate(
      prepared.guards,
      args,
      Object.create(prepared.controller.prototype as object),
      prepared.handler,
      'http',
    );
    if (!allowed) throw new ForbiddenException(FORBIDDEN_MESSAGE);
  } catch (error: unknown) {
    // Only an HTTP exception from Nest's guards, or a failure the stubs model,
    // may be recorded as a refusal. Anything else is a status no guard decided.
    if (state.fault) fail(state.fault);
    if (!isModelledFailure(error)) {
      fail(
        `UNEXPECTED_GUARD_ERROR:${error instanceof Error ? error.name : typeof error}`,
      );
    }
    // RouterProxy.createProxy.
    // The filter takes anything thrown (bare @Catch()); the type is nominal.
    exceptions.next(error as Error, new ExecutionContextHost(args));
    if (!response.body) fail('FILTER_DID_NOT_RESPOND');
    const { timestamp: _timestamp, ...body } = response.body;
    refusal = {
      outcome: 'deny',
      status: response.statusCode,
      body,
      headers: response.headers,
    };
  }
  // A stub fault is the harness's error, not Nest's answer.
  if (state.fault) fail(state.fault);
  return (
    refusal ?? {
      outcome: 'allow',
      user: JSON.parse(JSON.stringify(request.user)) as Record<string, unknown>,
    }
  );
}

// ---------------------------------------------------------------------------
// Entry points.
// ---------------------------------------------------------------------------

/**
 * Loads AppModule (no providers are instantiated, nothing connects), then
 * runs every planned case. Callers silence Nest's Logger first: the filter
 * logs every refusal.
 */
export async function buildAdminAuthzMatrix(): Promise<AdminAuthzMatrix> {
  const { AppModule } = require('../app.module') as {
    AppModule: Type<unknown>;
  };
  const modules = await scanModuleGraph(AppModule);
  const state: IoState = { db: { useradmin: 'missing', adminRoles: [] } };
  const injector = createInjector(state);
  const prepared = prepareRoutes(readW1RoleGatedRoutes(), modules, injector);
  const allW1Permissions = [
    ...new Set(prepared.flatMap((entry) => entry.permissions)),
  ].sort();

  const consumer = new GuardsConsumer();
  const filter = new SanitisedExceptionFilter();
  const exceptions = new ExceptionsHandler();
  // BaseExceptionFilterContext: a filter with bare @Catch() takes everything.
  exceptions.setCustomFilters([
    {
      func: filter.catch.bind(filter),
      exceptionMetatypes:
        (Reflect.getMetadata(
          FILTER_CATCH_EXCEPTIONS,
          SanitisedExceptionFilter,
        ) as Type<unknown>[]) ?? [],
    },
  ]);

  const savedEnv = new Map<string, string | undefined>(
    [...MATRIX_ENV_KEYS, MATRIX_SECRET_ENV_KEY].map((key) => [
      key,
      process.env[key],
    ]),
  );
  const realNow = Date.now;
  const cases: AdminAuthzMatrixCase[] = [];
  const ids = new Set<string>();
  const inputs = new Set<string>();
  try {
    process.env[MATRIX_SECRET_ENV_KEY] = MATRIX_TEST_SECRET;
    // jsonwebtoken reads the clock as Math.floor(Date.now() / 1000).
    Date.now = () => MATRIX_NOW * 1000;
    for (const entry of prepared) {
      const op = {
        method: entry.route.method,
        path: entry.route.path,
        index: entry.route.registration_index,
      };
      for (const input of planAdminAuthzCases(
        { ...entry.route, permissions: entry.permissions },
        allW1Permissions,
      )) {
        const fingerprint = JSON.stringify([
          op.index,
          input.request,
          input.env,
          input.db,
        ]);
        if (inputs.has(fingerprint)) continue;
        inputs.add(fingerprint);
        if (ids.has(input.id)) fail('DUPLICATE_CASE_ID');
        ids.add(input.id);
        const expectation = await runCase(
          entry,
          input,
          state,
          consumer,
          exceptions,
        );
        cases.push({
          id: input.id,
          op,
          request: input.request,
          env: input.env,
          db: input.db,
          expect: expectation,
        });
      }
    }
  } finally {
    Date.now = realNow;
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return {
    schema: ADMIN_AUTHZ_MATRIX_SCHEMA,
    generatedFrom: ADMIN_AUTHZ_MATRIX_GENERATED_FROM,
    cases,
  };
}

/** One case per line, like route-manifest.json, so a diff names the case. */
export function formatAdminAuthzMatrix(matrix: AdminAuthzMatrix): string {
  const rows = matrix.cases.map((entry) => `    ${JSON.stringify(entry)}`);
  return `{\n  "schema": ${JSON.stringify(matrix.schema)},\n  "generatedFrom": ${JSON.stringify(matrix.generatedFrom)},\n  "cases": [\n${rows.join(',\n')}\n  ]\n}\n`;
}

export const ADMIN_AUTHZ_MATRIX_FIXTURE = path.join(
  REPO_ROOT,
  'packages/workers-kernel/test/fixtures/admin-authz-matrix.json',
);
