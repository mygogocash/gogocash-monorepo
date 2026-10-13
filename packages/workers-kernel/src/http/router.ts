// One Hono app that answers like the Nest API's Express 5 stack, for any set
// of ported routes (the customer API now, the admin API later):
//
// - Matching: every request is resolved against the API's whole route
//   manifest with createRouteMatcher (packages/api-contract), the matcher the
//   gateway uses: registration order, case-insensitive literal segments
//   against the raw percent-encoded path, one optional trailing slash, HEAD on
//   a GET route. So /APP-CHROME/ reaches GET /app-chrome and /app%2Dchrome
//   reaches nothing, exactly as in Express.
// - Unmatched, or an op this app does not serve (the gateway sends only the
//   ops it owns): Nest's 404 envelope, from the app's notFound handler. A path
//   that matched a parameter Express cannot decode: Express's 400.
// - Responses: Express's res.json for a route's return value, the
//   SanitisedExceptionFilter envelope for anything thrown, and helmet's and
//   cors's headers on every answer, preflights included.
import { Hono } from "hono";

import manifestJson from "../../../api-contract/route-manifest.json" with { type: "json" };
import { parseRouteManifest } from "../../../api-contract/src/manifest.ts";
import { createRouteMatcher } from "../../../api-contract/src/matcher.ts";
import { isBodyParserRefusal } from "../admin/envelope.ts";
import { corsAllowSet, preflightResponse, withAppHeaders } from "./app-headers.ts";
import { HttpError } from "./errors.ts";
import { parseExpressQuery, type ExpressQuery } from "./query.ts";
import { exceptionResponse, expressEmpty, expressJson, notFoundResponse } from "./response.ts";
import { requestTarget, targetPathname, targetQuery } from "./url.ts";

const MANIFEST = parseRouteManifest(manifestJson);
const matchRoute = createRouteMatcher(MANIFEST);

/** The bindings the HTTP layer itself reads, beside each app's own. */
export type HttpBindings = {
  /** Nest's CORS_EXTRA_ORIGINS: extra exact origins, comma-separated. */
  CORS_EXTRA_ORIGINS?: string;
};

/** What a route's handler receives: the request as the Nest controller would see it. */
export type RouteContext<B> = {
  /** The request itself; its method is HEAD for a HEAD request. */
  readonly request: Request;
  readonly env: B;
  /** Express 5's req.query. */
  readonly query: ExpressQuery;
  /** Express's req.params: each `{param}` of the op's path, percent-decoded as createRouteMatcher decodes it. */
  readonly params: Readonly<Record<string, string>>;
  /** The app clock, read once as the route starts (the service's new Date()). */
  readonly now: Date;
};

/**
 * A handler's answer with its own status and headers, where res.json with
 * the op's default status will not do: a guard refusal the filter rendered,
 * or a handler that sets its own status. `headers` go after the route's.
 */
export class RouteAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;

  constructor(status: number, body: unknown, headers: Readonly<Record<string, string>> = {}) {
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

/** A ported route: its manifest op and the handler that returns the JSON body. */
export type Route<B> = {
  /** "METHOD /path", as packages/api-contract/route-manifest.json names it. */
  readonly op: string;
  /** Headers the controller sets before its pipes run (Nest's @Header), so on every answer of the route. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The JSON body to answer with, at the op's default status (the manifest's
   * default_status: @HttpCode, else 201 for POST and 200 otherwise), or a
   * RouteAnswer. A throw becomes the filter's envelope.
   */
  handle(context: RouteContext<B>): Promise<unknown>;
};

export type ExpressAppOptions = {
  /** The clock for routes and envelope timestamps; new Date() by default. */
  readonly now?: () => Date;
};

/** Express's 400 names the first parameter that fails to decode; no literal segment holds a '%'. */
function undecodableSegment(pathname: string): string {
  for (const segment of pathname.split("/")) {
    try {
      decodeURIComponent(segment);
    } catch {
      return segment;
    }
  }
  return "";
}

/**
 * The app for these routes. Each op must be in the route manifest and be
 * listed once; createApp lists them in Nest's registration order.
 */
export function createExpressApp<B extends HttpBindings>(
  routes: readonly Route<B>[],
  options: ExpressAppOptions = {},
): Hono<{ Bindings: B }> {
  const clock = options.now ?? (() => new Date());
  const served = new Map<string, Route<B>>();
  for (const route of routes) {
    if (!MANIFEST.routes.some((row) => row.op === route.op)) throw new Error(`${route.op} is not in the route manifest`);
    if (served.has(route.op)) throw new Error(`${route.op} is listed twice`);
    served.set(route.op, route);
  }

  // Hono routes on the raw, percent-encoded pathname, as Express does. Its
  // default getPath decodes %0A and its kin, and the catch-all's `.*` cannot
  // match the line break that decoding leaves, so such a path would skip the
  // dispatcher below (no helmet, no CORS, no preflight).
  const app = new Hono<{ Bindings: B }>({ getPath: (request) => targetPathname(requestTarget(request.url)) });
  app.notFound((c) => notFoundResponse(c.req.raw, clock()));
  app.onError((error, c) => exceptionResponse(c.req.raw, error, clock()));
  app.all("*", async (c, next) => {
    const request = c.req.raw;
    const env = (c.env ?? {}) as B;
    const target = requestTarget(request.url);
    const pathname = targetPathname(target);
    const allow = corsAllowSet(env.CORS_EXTRA_ORIGINS);
    if (request.method === "OPTIONS") {
      const preflight = preflightResponse(request, pathname, allow);
      if (preflight !== null) return preflight;
    }
    const match = matchRoute(request.method, pathname);
    let answer: Response;
    let cors = true;
    if (match.kind === "bad-request") {
      const message = `Failed to decode param '${undecodableSegment(pathname)}'`;
      answer = await exceptionResponse(request, new HttpError(400, message), clock());
    } else {
      const route = match.kind === "op" ? served.get(match.route.op) : undefined;
      if (match.kind !== "op" || route === undefined) {
        // Not ours: Hono's next handler answers, which here is notFound.
        await next();
        answer = c.res;
      } else {
        try {
          const result = await route.handle({
            request,
            env,
            query: parseExpressQuery(targetQuery(target)),
            params: match.params,
            now: clock(),
          });
          // A null or undefined result is Nest's res.send() with no body; anything else is res.json.
          answer =
            result instanceof RouteAnswer
              ? await expressJson(request, result.body, result.status, { ...route.headers, ...result.headers })
              : result === null || result === undefined
                ? expressEmpty(request, match.route.default_status ?? 200, route.headers)
                : await expressJson(request, result, match.route.default_status ?? 200, route.headers);
        } catch (error) {
          answer = await exceptionResponse(request, error, clock(), route.headers);
          // body-parser refuses before Nest's cors middleware runs (main.ts registers the parsers first).
          cors = !isBodyParserRefusal(error);
        }
      }
    }
    return withAppHeaders(answer, request, pathname, allow, cors);
  });
  return app;
}
