import { normalizeRouteParam } from "@mobile/navigation/routeParams";

/**
 * Smart links — `/q/<quest>`, `/s/<shop>`, `/i/<code>` — are what the share
 * sheet sends. On the web, nginx hands them to the API, which serves a link
 * preview page and redirects to the real screen. With the app installed, the
 * AASA / assetlinks `*` claim opens the app on the smart link itself instead,
 * so `app/q`, `app/s` and `app/i` redirect to the same screens here.
 *
 * Every query parameter the link carried rides along, `ref` above all: the
 * app's launch capture (`pendingReferral`) has already read it off the
 * incoming URL, and the target screen keeps any other parameter it reads.
 */

type RouteParams = Record<string, string | string[] | undefined>;

function queryString(params: RouteParams, without: string): string {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (key === without || value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(item)}`);
    }
  }
  return pairs.length ? `?${pairs.join("&")}` : "";
}

function onto(path: string, params: RouteParams, pathParam: string): string {
  return `${path}${queryString(params, pathParam)}`;
}

/** `/q/<questId>?…` → `/quest/<questId>?…`; no id → home, query kept. */
export function questSmartLinkHref(params: RouteParams): string {
  const id = normalizeRouteParam(params.questId);
  return onto(id ? `/quest/${encodeURIComponent(id)}` : "/", params, "questId");
}

/** `/s/<shop>?…` → `/shop/<shop>?…`; no id → home, query kept. */
export function shopSmartLinkHref(params: RouteParams): string {
  const id = normalizeRouteParam(params.shop);
  return onto(id ? `/shop/${encodeURIComponent(id)}` : "/", params, "shop");
}

/**
 * `/i/<code>?…` → `/?ref=<code>&…`. The code travels in the PATH, where the
 * launch capture (which reads `ref=` off the URL) cannot see it, so the route
 * hands `captureUrl` — the same `?ref=` shape the web flow lands on — to the
 * capture itself, and goes to `homeHref` instead when the code is refused.
 * The path code replaces any `ref` the link also carried.
 */
export function inviteSmartLink(params: RouteParams): {
  captureUrl: string | null;
  href: string;
  homeHref: string;
} {
  const rest: RouteParams = { ...params, ref: undefined };
  const homeHref = onto("/", rest, "code");
  const code = normalizeRouteParam(params.code, "", 32).replace(/[^0-9A-Za-z]/g, "");
  if (!code) return { captureUrl: null, href: homeHref, homeHref };
  const captureUrl = `/?ref=${encodeURIComponent(code)}`;
  const others = queryString(rest, "code").replace(/^\?/, "&");
  return { captureUrl, href: `${captureUrl}${others}`, homeHref };
}
