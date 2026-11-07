/**
 * Whether a page really drew what the width harness measures (#5705 S8): the
 * HTTP status it answered, the mock reads that failed, and how those compare
 * with the route's declared gaps. Pure, so the vitest pins can test them.
 */

const MOCK_PREFIX = "/api/mock/";

/**
 * `GET /admin/brand-grouping` for a request to this admin's mock
 * (`/api/mock/admin/brand-grouping?country=TH`); null for anything else.
 */
export function mockCallOf(
  requestUrl: string,
  method: string,
  origin: string,
): string | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.origin !== origin || !url.pathname.startsWith(MOCK_PREFIX)) {
    return null;
  }
  return `${method.toUpperCase()} /${url.pathname.slice(MOCK_PREFIX.length)}`;
}

/**
 * The mock's "Mock endpoint not found: GET /brand" messages a page shows, as
 * `GET /brand`. Catches a read made on the server, which the browser never
 * sees as a request.
 */
export function mockCallsInText(text: string): string[] {
  return [
    ...text.matchAll(
      /Mock endpoint not found: (GET|POST|PUT|PATCH|DELETE) (\/[^\s?"'<>]*)/g,
    ),
  ].map((m) => `${m[1]} ${m[2]}`);
}

/**
 * Failed mock reads the route does not declare (`undeclared`: the page did
 * not draw that part, and nobody said so), and declared gaps that did not
 * fail (`answered`: the mock now has the endpoint, so the gap is stale).
 */
export function compareMockGaps(
  declared: readonly string[],
  seen: Iterable<string>,
): { undeclared: string[]; answered: string[] } {
  const seenSet = new Set(seen);
  const declaredSet = new Set(declared);
  return {
    undeclared: [...seenSet].filter((call) => !declaredSet.has(call)).sort(),
    answered: [...declaredSet].filter((call) => !seenSet.has(call)).sort(),
  };
}

/**
 * Why the page's HTTP answer means it was not drawn, or null when it is the
 * one expected: below 400, or exactly `expectStatus` (the 404 page).
 */
export function statusProblem(
  status: number | null,
  expectStatus?: number,
): string | null {
  if (status === null) return "the page gave no HTTP answer";
  if (expectStatus !== undefined) {
    return status === expectStatus
      ? null
      : `the page answered HTTP ${status}, not ${expectStatus}`;
  }
  return status < 400 ? null : `the page answered HTTP ${status}`;
}
