// A role-gated admin op, served in Nest's order (W1 S2):
//   the body parsers (src/admin/body.ts: none read until S3)
//   -> MaintenanceGuard -> AuthAdminGuard's token checks (verifyAdminAccess)
//   -> the session snapshot (one read) -> the guard's post-read checks
//   -> the read model's freshness gate -> assertOperationAllowed
//   -> RolesGuard -> the handler -> SanitisedExceptionFilter's envelope.
// authorizeAdminRequest (packages/workers-kernel) runs everything from
// maintenance to RolesGuard; this module gives it the snapshot and the gate.
import { RouteAnswer, type Route, type RouteContext } from "../../../../packages/workers-kernel/src/http/router.ts";
import { requestTarget, sanitiseLogUrl } from "../../../../packages/workers-kernel/src/http/url.ts";
import {
  authorizeAdminRequest,
  resolveAccessFromUser,
  type AdminGeoAccess,
} from "../../../../packages/workers-kernel/src/index.ts";
import type { AdminBindings } from "../env.ts";
import { readNestBody } from "./body.ts";
import { assertBridgeFresh } from "./freshness.ts";
import { adminOpMeta } from "./op-meta.ts";
import { readModelSessionSource, type AdminSession, type AdminSessionSource } from "./session-snapshot.ts";

export type AdminRouteContext = RouteContext<AdminBindings> & {
  /** request.user after AuthAdminGuard and RolesGuard, JSON-serialised (the controller's @Req().user). */
  readonly user: Readonly<Record<string, unknown>>;
  /** req.body after Nest's body parsers; always undefined until S3 ports them (src/admin/body.ts). */
  readonly body: unknown;
  /**
   * AdminScopeService.resolveFromRequest over this request's snapshot: the
   * row's scope (request.user.scope, or the same row's when the user has
   * none) against admin_regions. Throws (a 500) when a region cannot be decoded.
   */
  access(): AdminGeoAccess;
};

export type AdminHandler = (context: AdminRouteContext) => Promise<unknown>;

export type AdminRouteOptions = {
  /** The controller's @Header headers, on every answer of the route. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Where the session is read; the read model over the request's SqlClient
   * unless the founder picks a Nest callback (Gate-1 Q5). A spec passes
   * readModelSessionSource(bindings.sql, clock) to move the Worker clock that
   * the freshness gate compares the database clock with.
   */
  readonly source?: (bindings: AdminBindings) => AdminSessionSource;
};

const readModel = (bindings: AdminBindings): AdminSessionSource => readModelSessionSource(bindings.sql);

/**
 * The routes adminRoute built, each frozen. Only adminRoute adds to this set,
 * and the set is module-private, so no other object can join it. A plain
 * route, a spread or Object.assign copy, and an Object.create copy with a
 * swapped op or handle are different objects, so createAdminApp refuses them,
 * and every op it serves runs the guard pipeline.
 */
const BUILT = new WeakSet<Route<AdminBindings>>();

/** Whether adminRoute built this route. */
export function isAdminRoute(route: Route<AdminBindings>): boolean {
  return BUILT.has(route);
}

export function adminRoute(op: string, handler: AdminHandler, options: AdminRouteOptions = {}): Route<AdminBindings> {
  const meta = adminOpMeta(op);
  const sourceFor = options.source ?? readModel;
  const route: Route<AdminBindings> = {
    op,
    headers: options.headers,
    async handle(context) {
      const { request, env, now } = context;
      const target = requestTarget(request.url);
      const body = await readNestBody(request);
      let session: AdminSession | undefined;
      const result = await authorizeAdminRequest({
        method: request.method,
        url: target,
        authorization: request.headers.get("authorization"),
        op: meta,
        env,
        adminSecret: env.JWT_ADMIN_SECRET ?? "",
        nowMs: now.getTime(),
        timestamp: now.toISOString(),
        readAdmin: async (adminId) => {
          session = await sourceFor(env).load(adminId);
          return session.admin;
        },
        readCustomRole: async (roleId) => {
          if (session === undefined) throw new Error("adminRoute: a custom role was read before the admin row");
          return session.customRole(roleId);
        },
        afterSession: () => {
          if (session?.bridge) assertBridgeFresh(session.bridge);
        },
      });
      if (result.outcome === "deny") {
        console.error(`${request.method} ${sanitiseLogUrl(target)} → ${result.status}: ${String(result.body.message)}`);
        return new RouteAnswer(result.status, result.body, result.headers);
      }
      const loaded = session;
      if (loaded === undefined) throw new Error("adminRoute: allowed without reading the admin row");
      return handler({
        ...context,
        user: result.user,
        body,
        access: () => resolveAccessFromUser({ scope: loaded.admin?.scope }, loaded.regions()),
      });
    },
  };
  const built = Object.freeze(route);
  BUILT.add(built);
  return built;
}
