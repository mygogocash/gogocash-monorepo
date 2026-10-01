import type { ApiRouteInventory } from './api-route-inventory';
import { PREVIEW_API_ORIGIN } from './api-route-inventory';

/**
 * Rehearsal check for the maintenance window (#3040, plan §9.2): every
 * customer GET must answer 2xx, a client error, or 503 MAINTENANCE while the
 * switch is on, never a 500. Crawls the GET routes that take no path
 * parameters and are not staff-only, against localhost or the preview API
 * only. Reports status codes, never bodies. Authenticated routes answer 401
 * unless the operator supplies a tagged synthetic member token.
 */
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1):\d{2,5}$/;

export interface CrawlFinding {
  readonly path: string;
  readonly status: number;
}

export interface CrawlResult {
  readonly crawled: number;
  readonly statuses: Record<string, number>;
  readonly failures: CrawlFinding[];
}

type FetchLike = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ status: number; json(): Promise<unknown> }>;

export function allowedCrawlOrigin(origin: string): boolean {
  return origin === PREVIEW_API_ORIGIN || LOCAL_ORIGIN.test(origin);
}

async function isMaintenance(response: {
  json(): Promise<unknown>;
}): Promise<boolean> {
  try {
    const body = (await response.json()) as { code?: unknown } | null;
    return body?.code === 'MAINTENANCE';
  } catch {
    return false;
  }
}

export async function crawlCustomerGets(input: {
  inventory: ApiRouteInventory;
  origin: string;
  fetchImpl: FetchLike;
  memberToken?: string;
}): Promise<CrawlResult> {
  if (!allowedCrawlOrigin(input.origin)) {
    throw new Error('MAINTENANCE_CRAWL_ORIGIN_NOT_ALLOWED');
  }
  const routes = input.inventory.routes.filter(
    (route) =>
      route.method === 'GET' &&
      !route.path.includes('{') &&
      route.classification !== 'role-gated' &&
      route.classification !== 'internal',
  );
  const statuses: Record<string, number> = {};
  const failures: CrawlFinding[] = [];
  for (const route of routes) {
    const headers: Record<string, string> = {};
    if (input.memberToken)
      headers.authorization = `Bearer ${input.memberToken}`;
    const response = await input.fetchImpl(`${input.origin}${route.path}`, {
      headers,
    });
    const key = String(response.status);
    statuses[key] = (statuses[key] ?? 0) + 1;
    const allowed =
      response.status < 500 ||
      (response.status === 503 && (await isMaintenance(response)));
    if (!allowed) failures.push({ path: route.path, status: response.status });
  }
  return { crawled: routes.length, statuses, failures };
}
