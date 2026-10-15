// A golden HTTP fixture: what the real Nest app answered to requests made
// against known Mongo documents, recorded by bin/record.ts and replayed
// against a Worker by src/replay.ts. Values only: no token, no secret and no
// clock-dependent text a frozen clock cannot fix (README.md, "Determinism").

import { GoldenFixtureError } from "./errors.ts";
import { goldenRequestBodyBytes, normaliseGoldenRequestBody, type GoldenRequestBody } from "./request-body.ts";

export { GoldenFixtureError };

export const GOLDEN_FIXTURE_SCHEMA = "gogocash.golden-http.v1";

export type GoldenHeaders = Readonly<Record<string, string>>;

/** A body as UTF-8 text, or base64 when its bytes are not valid UTF-8. */
export type GoldenBody = { readonly text: string } | { readonly base64: string };

/**
 * An admin access token, minted identically at record and replay time
 * (src/tokens.ts). The fixture stores this spec, never a token.
 */
export interface GoldenAdminAuth {
  readonly sub: string;
  readonly role?: string;
  readonly email?: string;
  readonly username?: string;
  /** Defaults to 0, as AdminSessionService.issueTokens signs a row without one. */
  readonly session_version?: number;
  readonly session_channel?: "web" | "native" | "mcp";
  readonly session_generation?: string;
  /** Seconds before the scenario clock the token was issued; 60 by default. */
  readonly issuedSecondsAgo?: number;
  /** exp minus iat; ADMIN_ACCESS_TTL (900) by default. */
  readonly ttlSeconds?: number;
  /** "golden": the fixed public test secret; "other": another public test secret, for a bad signature. */
  readonly secret?: "golden" | "other";
}

export interface GoldenRequest {
  readonly method: string;
  /** The request target as sent: path and query, still percent-encoded. */
  readonly path: string;
  /** Request headers as sent, an `{{etag:N}}` placeholder already resolved, and the framing header the body needs; never Authorization for `auth`. */
  readonly headers: GoldenHeaders;
  readonly auth?: { readonly admin: GoldenAdminAuth };
  /** The body as sent, in canonical form (src/request-body.ts). The key is absent when there is no body. */
  readonly body?: GoldenRequestBody;
}

export interface GoldenResponse {
  readonly status: number;
  /** Every response header except the transport ones (src/headers.ts), lowercase, sorted by name. */
  readonly headers: GoldenHeaders;
  readonly body: GoldenBody;
}

export interface GoldenExchange {
  readonly request: GoldenRequest;
  readonly response: GoldenResponse;
}

export interface GoldenScenario {
  readonly name: string;
  /** The one clock both stacks read: Nest's frozen Date, the Worker's createApp({ now }). ISO 8601, UTC. */
  readonly now: string;
  /** Each collection's documents as canonical EJSON, in insertion order. Every other collection is empty. */
  readonly collections: Readonly<Record<string, readonly unknown[]>>;
  readonly exchanges: readonly GoldenExchange[];
}

export interface GoldenFixture {
  readonly schema: typeof GOLDEN_FIXTURE_SCHEMA;
  /** The manifest op the fixture proves; other paths may appear in it (a 404, a preflight). */
  readonly op: string;
  /** Nest's environment beyond the recorder's base (src/record/nest.ts), such as a kill switch. */
  readonly env: Readonly<Record<string, string>>;
  readonly scenarios: readonly GoldenScenario[];
}

/** One request as a suite author writes it. A header value may hold `{{etag:N}}`: exchange N's ETag. */
export interface GoldenSuiteRequest {
  readonly method: string;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly auth?: { readonly admin: GoldenAdminAuth };
  /** The request body, in any key order; the recorder normalises it (src/request-body.ts). */
  readonly body?: GoldenRequestBody;
}

/** What bin/record.ts records: a module whose default export is a GoldenSuite. */
export interface GoldenSuite {
  readonly op: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly scenarios: readonly {
    readonly name: string;
    readonly now: string;
    readonly collections: Readonly<Record<string, readonly unknown[]>>;
    readonly requests: readonly GoldenSuiteRequest[];
  }[];
}

const fail = (message: string): never => {
  throw new GoldenFixtureError(message);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function stringMap(value: unknown, where: string): Record<string, string> {
  if (!isRecord(value)) return fail(`${where}: expected an object`);
  for (const [name, item] of Object.entries(value)) if (typeof item !== "string") fail(`${where}.${name}: expected a string`);
  return value as Record<string, string>;
}

function body(value: unknown, where: string): GoldenBody {
  if (isRecord(value) && Object.keys(value).length === 1 && typeof value.text === "string") return { text: value.text };
  if (isRecord(value) && Object.keys(value).length === 1 && typeof value.base64 === "string") return { base64: value.base64 };
  return fail(`${where}: expected { text } or { base64 }`);
}

const FRAMING_HEADERS: ReadonlySet<string> = new Set(["content-length", "transfer-encoding"]);

/**
 * A request's framing must say what its body is (design D7). A body has exactly one
 * of content-length (its byte length) or transfer-encoding: chunked. A bodiless request
 * has neither, or content-length 0. No body goes with GET or HEAD. A body must not carry
 * a Bearer token or a JWT shape: a token is minted at replay, never stored. Messages
 * never name the body's bytes.
 */
function checkFraming(method: string, headers: Readonly<Record<string, string>>, body: GoldenRequestBody | undefined, where: string): void {
  for (const name of Object.keys(headers)) {
    if (FRAMING_HEADERS.has(name.toLowerCase()) && name !== name.toLowerCase()) fail(`${where}.headers: framing header names are lowercase`);
  }
  const length = headers["content-length"];
  const chunked = headers["transfer-encoding"];
  if (body === undefined) {
    if (chunked !== undefined) fail(`${where}: a bodiless request has no transfer-encoding`);
    if (length !== undefined && length !== "0") fail(`${where}: a bodiless request has content-length 0 or none`);
    return;
  }
  if (method === "GET" || method === "HEAD") fail(`${where}: ${method} has no body`);
  const bytes = goldenRequestBodyBytes(body);
  if (chunked !== undefined) {
    if (chunked !== "chunked" || length !== undefined) fail(`${where}: a body needs exactly one of content-length or transfer-encoding: chunked`);
  } else if (length !== String(bytes.length)) {
    fail(`${where}: a body needs content-length equal to its byte length, or transfer-encoding: chunked`);
  }
  const text = new TextDecoder().decode(bytes);
  if (/bearer /i.test(text) || /eyJ[\w-]+\.[\w-]+\./.test(text)) fail(`${where}.body: a body must not hold a Bearer or JWT token`);
}

/** Validates an untrusted fixture (the committed JSON) and refuses one that could carry a credential. */
export function parseGoldenFixture(value: unknown): GoldenFixture {
  if (!isRecord(value) || value.schema !== GOLDEN_FIXTURE_SCHEMA) return fail(`schema: expected ${GOLDEN_FIXTURE_SCHEMA}`);
  if (typeof value.op !== "string" || !/^[A-Z]+ \/\S*$/.test(value.op)) return fail("op: expected \"METHOD /path\"");
  const env = stringMap(value.env, "env");
  if (!Array.isArray(value.scenarios) || value.scenarios.length === 0) return fail("scenarios: expected a non-empty array");
  const scenarios = value.scenarios.map((scenario: unknown, s): GoldenScenario => {
    const at = `scenarios[${s}]`;
    if (!isRecord(scenario) || typeof scenario.name !== "string" || typeof scenario.now !== "string") return fail(`${at}: expected name and now`);
    if (Number.isNaN(Date.parse(scenario.now)) || new Date(scenario.now).toISOString() !== scenario.now) return fail(`${at}.now: expected an ISO 8601 UTC instant`);
    if (!isRecord(scenario.collections)) return fail(`${at}.collections: expected an object`);
    for (const [name, docs] of Object.entries(scenario.collections)) if (!Array.isArray(docs)) fail(`${at}.collections.${name}: expected an array`);
    if (!Array.isArray(scenario.exchanges) || scenario.exchanges.length === 0) return fail(`${at}.exchanges: expected a non-empty array`);
    const exchanges = scenario.exchanges.map((exchange: unknown, e): GoldenExchange => {
      const where = `${at}.exchanges[${e}]`;
      if (!isRecord(exchange) || !isRecord(exchange.request) || !isRecord(exchange.response)) return fail(`${where}: expected request and response`);
      const { request, response } = exchange;
      if (typeof request.method !== "string" || typeof request.path !== "string" || !request.path.startsWith("/")) return fail(`${where}.request: expected method and path`);
      const headers = stringMap(request.headers, `${where}.request.headers`);
      // A token is minted from `auth` at replay; a stored one would be a credential in the repository.
      if (Object.keys(headers).some((name) => name.toLowerCase() === "authorization" && /^bearer\s/i.test(headers[name]!))) {
        fail(`${where}.request.headers: a Bearer token must be an auth spec, never stored`);
      }
      const requestBody = request.body === undefined ? undefined : normaliseGoldenRequestBody(request.body, `${where}.request.body`);
      checkFraming(request.method, headers, requestBody, `${where}.request`);
      if (typeof response.status !== "number" || !Number.isInteger(response.status)) return fail(`${where}.response.status: expected an integer`);
      return {
        request: {
          method: request.method,
          path: request.path,
          headers,
          ...(request.auth === undefined ? {} : { auth: request.auth as { admin: GoldenAdminAuth } }),
          ...(requestBody === undefined ? {} : { body: requestBody }),
        },
        response: { status: response.status, headers: stringMap(response.headers, `${where}.response.headers`), body: body(response.body, `${where}.response.body`) },
      };
    });
    return { name: scenario.name, now: scenario.now, collections: scenario.collections as Record<string, unknown[]>, exchanges };
  });
  return { schema: GOLDEN_FIXTURE_SCHEMA, op: value.op, env, scenarios };
}

/**
 * Fails when the fixture was not recorded from `suite` as it stands: the same
 * op, environment, scenarios, clocks, documents and requests. A suite edited
 * without re-recording is caught here, before any replay.
 */
export function assertRecordedFrom(fixture: GoldenFixture, suite: GoldenSuite): void {
  const problems: string[] = [];
  if (fixture.op !== suite.op) problems.push(`op ${fixture.op} != ${suite.op}`);
  if (JSON.stringify(fixture.env) !== JSON.stringify(suite.env ?? {})) problems.push("env differs");
  if (fixture.scenarios.length !== suite.scenarios.length) problems.push("scenario count differs");
  suite.scenarios.forEach((scenario, s) => {
    const recorded = fixture.scenarios[s];
    if (!recorded) return;
    if (recorded.name !== scenario.name || recorded.now !== scenario.now) problems.push(`scenario ${s}: name or now differs`);
    if (JSON.stringify(recorded.collections) !== JSON.stringify(scenario.collections)) problems.push(`scenario ${s}: documents differ`);
    if (recorded.exchanges.length !== scenario.requests.length) problems.push(`scenario ${s}: request count differs`);
    scenario.requests.forEach((request, r) => {
      const sent = recorded.exchanges[r]?.request;
      if (!sent) return;
      const same =
        sent.method === request.method &&
        sent.path === request.path &&
        JSON.stringify(sent.auth ?? null) === JSON.stringify(request.auth ?? null) &&
        JSON.stringify(sent.body ?? null) === JSON.stringify(request.body === undefined ? null : normaliseGoldenRequestBody(request.body, `${scenario.name} request ${r}`)) &&
        Object.keys(request.headers ?? {}).every((name) => (request.headers![name]!.includes("{{etag:") ? name in sent.headers : sent.headers[name] === request.headers![name]));
      if (!same) problems.push(`scenario ${s} request ${r}: differs from the suite`);
    });
  });
  if (problems.length > 0) throw new GoldenFixtureError(`the fixture is not this suite's recording; re-record it:\n${problems.join("\n")}`);
}
