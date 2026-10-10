import type { RouteManifest, RouteManifestRow } from "./manifest.ts";

/**
 * Resolves a request to its op the way the API's Express 5 router does
 * (router 2.x over path-to-regexp 8), so the gateway and Nest always agree
 * on which handler a request reaches:
 *
 * - routes are tried in registration order, and the first match wins;
 * - literal segments compare case-insensitively against the raw, still
 *   percent-encoded path (`/Auth/Register` matches; `/%61uth/register` does
 *   not);
 * - a `{param}` matches one non-empty segment, and its value is
 *   percent-decoded;
 * - the path is matched before the method: when a route's path matches but
 *   a parameter fails to decode, no later route can match and Express ends
 *   the request with 400, whatever the method (router/index.js `layerError`);
 * - one trailing slash is optional; two are not;
 * - HEAD falls back to the first matching GET route.
 *
 * test/express-equivalence.spec.ts replays a corpus through a real Express
 * app built from the committed manifest and requires identical answers.
 */
export type RouteMatch =
  | {
      readonly kind: "op";
      readonly route: RouteManifestRow;
      readonly params: Readonly<Record<string, string>>;
    }
  /** Express answers 400: a matching path carried an undecodable parameter. */
  | { readonly kind: "bad-request" }
  /** No route: Express falls through to its 404. */
  | { readonly kind: "none" };

export type RouteMatcher = (method: string, pathname: string) => RouteMatch;

interface CompiledRoute {
  readonly route: RouteManifestRow;
  readonly pattern: RegExp;
  readonly names: readonly string[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

function compile(route: RouteManifestRow): CompiledRoute {
  const names: string[] = [];
  const source =
    route.path === "/"
      ? // The root's own slash plus the optional trailing one: "/" and "//".
        "\\/"
      : route.path
          .slice(1)
          .split("/")
          .map((segment) => {
            const param = /^\{([A-Za-z0-9_]+)\}$/.exec(segment);
            if (!param) return `\\/${escapeRegExp(segment)}`;
            names.push(param[1]);
            return "\\/([^\\/]+)";
          })
          .join("");
  // The "i" flag without "u", as path-to-regexp builds it.
  return { route, names, pattern: new RegExp(`^${source}(?:\\/$)?$`, "i") };
}

function decodeParams(names: readonly string[], values: readonly string[]): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (const [index, name] of names.entries()) {
    try {
      params[name] = decodeURIComponent(values[index]);
    } catch {
      return null;
    }
  }
  return params;
}

export function createRouteMatcher(manifest: RouteManifest): RouteMatcher {
  const compiled = [...manifest.routes]
    .sort((a, b) => a.registration_index - b.registration_index)
    .map(compile);
  return (method, pathname) => {
    for (const { route, pattern, names } of compiled) {
      const match = pattern.exec(pathname);
      if (!match) continue;
      const params = decodeParams(names, match.slice(1));
      if (!params) return { kind: "bad-request" };
      if (route.method === method || (method === "HEAD" && route.method === "GET")) {
        return { kind: "op", route, params };
      }
    }
    return { kind: "none" };
  };
}
