// The invalid-body corpus: what Nest answers to request bodies that its body
// parsers refuse, or that parse before routing (design S2b, D1 and D10). It is
// recorded from the real Nest app before any port exists, so the Worker's
// answers are checked against Nest's own, not against a reading of its source.
// Every request reaches the body parsers before routing, guards and handlers,
// so no request carries a token and no row touches the database. Edit it only
// together with a fresh recording:
//   node packages/api-contract-golden/bin/record.ts --suite apps/admin-api/test/golden/body-parser.suite.ts --out apps/admin-api/test/golden/body-parser.golden.json
import type { GoldenRequestBody, GoldenSuite, GoldenSuiteRequest } from "../../../../packages/api-contract-golden/src/index.ts";

const NOW = "2026-09-21T13:33:20.000Z";
/** Always in the API's CORS allowlist (apps/api/src/common/cors-origins.ts API_PREVIEW_CORS_ORIGINS). */
const ORIGIN = "https://admin-preview.gogocash.co";
const JSON_TYPE = "application/json";
const FORM_TYPE = "application/x-www-form-urlencoded";
const PREFLIGHT = { "access-control-request-method": "PUT" };
const FLASH_SALE = "/admin/flash-sales/64f0c0ffee0000000000f001";
/** A path the API serves no op for, for any method (manifest check: see body-parser.golden.spec.ts). */
const NO_ROUTE = "/admin/__golden/no-route";

/** `{"a":"` + 262137 x + `"}`: 262145 bytes, one more than the 256 KiB limit. */
const OVER_LIMIT: GoldenRequestBody = { parts: [{ text: '{"a":"' }, { repeat: "x", count: 262_137 }, { text: '"}' }] };
/** The same shape at 262144 bytes, the limit itself. */
const AT_LIMIT: GoldenRequestBody = { parts: [{ text: '{"a":"' }, { repeat: "x", count: 262_136 }, { text: '"}' }] };

/** A request with the origin every row sends, the given headers, and an optional body. */
function request(method: string, path: string, headers: Record<string, string>, body?: GoldenRequestBody): GoldenSuiteRequest {
  return { method, path, headers: { origin: ORIGIN, ...headers }, ...(body === undefined ? {} : { body }) };
}

const suite: GoldenSuite = {
  op: "PUT /admin/home-layout",
  scenarios: [
    {
      name: "invalid request bodies: the body parsers answer before routing, guards and handlers",
      now: NOW,
      collections: {},
      requests: [
        // JSON syntax the parser refuses: 400, with no cors headers.
        request("PUT", "/admin/home-layout", { "content-type": JSON_TYPE }, { text: '{"layout":' }),
        request("PUT", "/admin/home-layout", { "content-type": JSON_TYPE }, { text: '"published"' }),
        request("PUT", "/admin/home-layout", { "content-type": JSON_TYPE }, { text: " \t\n" }),
        // A charset or a content-encoding the parsers do not accept: 415.
        request("PATCH", "/admin/app-chrome", { "content-type": "application/json; charset=latin1" }, { text: "{}" }),
        request("PATCH", "/admin/auth-provider-availability", { "content-type": "application/json; charset=utf-9" }, { text: "{}" }),
        request("PUT", "/admin/landing-rails", { "content-type": JSON_TYPE, "content-encoding": "compress" }, { text: "{}" }),
        request("PUT", "/admin/home-layout", { "content-type": "application/json; charset=latin1", "content-encoding": "gzip" }, { text: "{}" }),
        // A body over the limit: 413, whether it is declared by Content-Length or streamed in chunks.
        request("POST", "/admin/countries", { "content-type": JSON_TYPE }, OVER_LIMIT),
        request("PUT", "/admin/app-open-popups", { "content-type": JSON_TYPE, "transfer-encoding": "chunked" }, OVER_LIMIT),
        // urlencoded with a charset it does not accept (415), and more than 1000 parameters (413).
        request("POST", "/admin/flash-sales", { "content-type": `${FORM_TYPE}; charset=utf-16` }, { text: "a=1" }),
        request("PUT", FLASH_SALE, { "content-type": FORM_TYPE }, { parts: [{ repeat: "a=1&", count: 1000 }, { text: "a=1" }] }),
        // A key nested deeper than 32 brackets: 400 (the qs range error), not 413.
        request("DELETE", FLASH_SALE, { "content-type": FORM_TYPE }, { parts: [{ text: "a" }, { repeat: "[b]", count: 33 }, { text: "=1" }] }),
        // A Content-Type that is only parameters: the type check throws, a 500 with no cors headers.
        request("PUT", "/admin/floating-widget/TH", { "content-type": "; charset=utf-8" }, { text: "{}" }),
        // A preflight whose body does not parse: the body answers first, so no cors headers.
        request("OPTIONS", "/admin/home-layout", { "content-type": JSON_TYPE, ...PREFLIGHT }, { text: "{" }),
        // A path parameter that does not decode: a malformed body answers first; a valid body reaches the router.
        request("PUT", "/admin/flash-sales/%E0%A4%A", { "content-type": JSON_TYPE }, { text: "{" }),
        request("PUT", "/admin/flash-sales/%E0%A4%A", { "content-type": JSON_TYPE }, { text: "{}" }),
        // A preflight: a body at the limit parses; an empty body and a text body are not parsed at all.
        request("OPTIONS", "/admin/home-layout", { "content-type": JSON_TYPE, ...PREFLIGHT }, AT_LIMIT),
        request("OPTIONS", "/admin/home-layout", { "content-type": JSON_TYPE, ...PREFLIGHT }, { text: "" }),
        request("OPTIONS", "/admin/home-layout", { "content-type": "text/plain", ...PREFLIGHT }, { text: "{not json" }),
        // A path with no op: the body parses first, so a malformed body would be 400; these are well formed and answer 404.
        request("POST", NO_ROUTE, { "content-type": JSON_TYPE }, { text: '{"a":[1,{"b":null}]}' }),
        request("POST", NO_ROUTE, { "content-type": FORM_TYPE }, { text: "a[b]=1&a[c][]=2&d=%E2%9C%93" }),
        // No Content-Type: the body is not parsed, so a malformed one still answers 404.
        request("DELETE", NO_ROUTE, {}, { text: "{" }),
        // A UTF-8 byte order mark, written as base64 so the fixture carries no invisible character.
        request("POST", NO_ROUTE, { "content-type": "application/json; charset=utf-8" }, { base64: "77u/e30=" }),
        request("PATCH", NO_ROUTE, { "content-type": JSON_TYPE, "content-encoding": "identity" }, { text: "{}" }),
      ],
    },
  ],
};

export default suite;
