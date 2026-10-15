# gogocash-customer-api

The customer-facing API ops moved off Nest onto a Cloudflare Worker ([approved program](../../docs/migration/approved-program.md), Route A, P3/W1 onward). Hono 4, Postgres through Hyperdrive. The gateway sends an op here only when `packages/api-contract/owners.json` says so, and today every op is on Nest everywhere. The Worker is not deployable yet: the Hyperdrive binding comes with the W1 tables on the preview database (A1.19).

## What it serves

The seven W1 public reads, in Nest's registration order. Each answers with the same status, body bytes and headers as the Nest handler it replaces.

| Op | Port of | Notes |
| --- | --- | --- |
| `GET /countries` | `CountriesController.list` | The compiled seed list while the table is empty. |
| `GET /app-open-popups` | `AppOpenPopupController.listActive` | Active window in the market's timezone, on the request clock. |
| `GET /auth/provider-availability` | `AuthProviderAvailabilityController.read` | Read before sign-in; needs the uncached Hyperdrive config. |
| `GET /app-chrome` | `AppChromeController.read` | |
| `GET /home-layout` | `HomeLayoutController.read` | |
| `GET /flash-sale/current` | `FlashSaleController.current` | `Cache-Control: no-store`; `FLASH_SALE_ENABLED`. Not flippable yet (see the gaps). |
| `GET /floating-widget` | `FloatingWidgetController.getActive` | `FLOATING_WIDGET_ENABLED` and the media host vars. Not flippable yet (see the gaps). |

`src/app.ts` lists them. Each op is one module under `src/w1/` that exports a route: its manifest op, any `@Header` the controller sets, and a handler that returns the JSON body.

## The parity layer

`packages/workers-kernel/src/http/` is Express 5 and Nest's bootstrap (`apps/api/src/main.ts`), once for every route. It holds nothing W1-specific: it moved from this Worker into the kernel in W1 S2, and the admin API Worker shares it.

- **Matching** (`router.ts`): every request is resolved against the API's whole route manifest with `createRouteMatcher`, the matcher the gateway uses. Literal segments match case-insensitively against the raw, percent-encoded path, one trailing slash is optional, and HEAD reaches a GET route. `/APP-CHROME/` is served; `/app%2Dchrome` and `/app-chrome//` get Nest's 404 envelope (`Cannot GET <url>`). A parameter Express cannot decode gets its 400. An op the API has but this Worker does not serve also gets the 404 envelope: the gateway sends this Worker only the ops `owners.json` gives it.
- **Responses** (`response.ts`): Express's `res.json` for every answer, error envelopes included: the JSON bytes, `application/json; charset=utf-8`, `Content-Length`, a weak ETag (etag 1.8.1), and a 304 for a fresh conditional GET or HEAD (fresh 2.0.0).
- **Errors**: SanitisedExceptionFilter's `{statusCode, message, timestamp, path}` with every query value redacted (`sanitiseLogUrl`). An `HttpError` keeps its status and message; anything else is a 500 that never shows its own text. Each error logs one `console.error` line: the method, the URL through `redactUrl` (query values and `/bot<id>:<secret>` path segments redacted), the status, and the 500's message or the `HttpError`'s log detail.
- **Query** (`query.ts`): a port of `node:querystring.parse` (Express 5's "simple" parser), `String()` for a `@Query` param with no DTO, and the ValidationPipe over an `@IsOptional @IsString @MaxLength` DTO (whitelist, forbidNonWhitelisted, class-validator's message order).
- **Headers** (`app-headers.ts`): helmet 8 with the API's CSP, and `enableCors` (the main.ts allowlist plus `CORS_EXTRA_ORIGINS`, credentials, the allowed headers, the preflight). There is no `X-Powered-By` and no `X-GoGoCash-Deployment-Revision`: Nest sets the second only on a Railway deploy.
- **One clock**: `createApp({ now })` drives both the routes' "now" and the envelopes' timestamps, as Nest's `new Date()` does.

`packages/workers-kernel/src/bson/` reads what the sync bridge kept for a field no typed column holds: canonical EJSON text (`<field>_ejson`, `_extra_ejson`) or the verbatim BSON bytes of the `_extra_bson` envelope. It decodes them as the Node driver hands them to Mongoose's `lean()` (bson 7.3.1, the driver's defaults): a symbol becomes a string, a Long within ±2^53 a number, the last of a repeated name wins, a document shaped like a DBRef becomes a DBRef. It throws where the driver throws (invalid UTF-8 in a value, a regex JavaScript cannot compile, a malformed subtype-2 binary), so a port answers Nest's 500 there. Matching on bytes (Mongo's equality, first occurrence) reads the raw bytes and decodes nothing else.

`packages/workers-kernel/src/sql.ts` connects on the first query. An answer that needs no database never connects, and a refused connection is the route's 500 envelope, not Cloudflare's error page. A connect that takes longer than 10 s (Mongoose's `bufferTimeoutMS`) gets the same 500.

## Configuration

| Binding | Read by | Default |
| --- | --- | --- |
| `HYPERDRIVE` | `src/worker.ts` | None: every request is 503 until it exists. Its config connects as `customer_rw`, with caching disabled. |
| `FLASH_SALE_ENABLED` | `GET /flash-sale/current` | `"0"` in `wrangler.preview.jsonc`. Only `"1"` serves a campaign. |
| `FLOATING_WIDGET_ENABLED` | `GET /floating-widget` | `"0"` in `wrangler.preview.jsonc`. Only `"1"` serves a widget. |
| `R2_PUBLIC_BASE_URL`, `GCS_MEDIA_PREFIX_FLOATING_WIDGET` | `GET /floating-widget` | Unset: Nest's defaults (`https://media.gogocash.co`, `floating-widget`). |
| `CORS_EXTRA_ORIGINS` | every response | Unset. Set it to Nest's value for the environment before an op flips. |

Set each flag to Nest's value for the environment before its op flips. The Hyperdrive config for these reads must have caching disabled: Nest reads Mongo live, and the auth read must reflect an admin's save at once. It connects as `customer_rw`, which may only call the definer functions (W1 S4b).

## How the tests prove parity

Each spec loads Mongo documents through the sync bridge's own write path (`packages/data-model` `toPg`, then the `apps/sync-bridge` binder) into the approved draft DDL on PGlite, and asks the Worker's app. The expected answers come from Nest's side, not from the port:

- Nest's own pure code: the `@gogocash/contracts` resolvers Nest calls, and `apps/api` modules (`strict-cms-market.ts`, the app-open popup mapping, `sanitise-log-url.ts`, `api-csp.ts`, `cors-origins.ts`, the CORS allowlist read from `main.ts`).
- bson's `BSON.deserialize`, for what `lean()` hands Nest, including the documents the driver refuses.
- `node:querystring`, Express's `etag` and `fresh`, and helmet and cors run against a stand-in response.
- The route manifest, for which paths Express routes where.
- Every statement a route sends is a SECURITY DEFINER call (`test/definer-calls.spec.ts`), and `test/customer-rw.spec.ts` serves every route as `customer_rw` with the bytes a superuser gets (W1 S4b).

CI's `packages` job and the pre-push `PACKAGES` lane run the specs and the typecheck when this workspace changes, and when a file outside it that the workspace imports or reads changes: the `apps/api` sources above, `market.ts` and, through it, `country.ts`, the sync bridge's binder and SQL port, and `packages/**`. `scripts/ci-workflows.test.mjs` walks those imports and reads, and fails when either trigger list misses one.

Run one spec at a time, and the typecheck:

```bash
cd apps/customer-api
npx vitest run test/http.spec.ts
npx tsc
```

## Remaining gaps

1. **RateLimitGuard is not ported.** `GET /flash-sale/current` and `GET /floating-widget` allow 60 requests a minute per client in Nest (`rate_limit` in the route manifest), answering 429 `RATE_LIMITED` with `Retry-After` before the pipe runs. Neither op may flip until the gateway enforces that limit. The guard also writes to Mongo before the flag, the query and the market are checked, so with Mongo down Nest answers every such request with the 500 envelope and no `Cache-Control`, whatever the flag or the query. The Worker makes no such write, so with the database down it answers `GET /flash-sale/current` (flag off or an unknown market) with 200 `{"status":"none",…}`, `GET /floating-widget` (flag off) with 200 `{"widget":null}`, and an extra query key on either with 400. The gateway's limit would not restore this. Before a flip, either the Worker makes the same write or the difference is accepted.
2. **Flash Sale's live catalogue re-check is a later wave.** A live campaign with item refs needs `catalog.coupons`, `catalog.offers` and `catalog.brands`. Until a catalogue reader is injected, `CATALOG_NOT_PORTED` answers 503, so the op stays on Nest while `FLASH_SALE_ENABLED` is `"1"`. Nest's 30-second per-market cache is not reproduced either: every read is fresh.
3. **Mongo's natural order is approximated by `_id` order.** It decides which of two rows wins in app chrome and provider availability, and which document an unsorted `findOne` returns. The two differ only for client-chosen `_id`s or inserts within the same second from different processes.
4. **WHATWG URL normalisation.** The Worker sees a URL the runtime has already parsed: dot segments are resolved, a backslash becomes a slash, and some raw characters are percent-encoded. Express reads the raw target, so `/x/../app-chrome` is a 404 in Nest but served here, and the envelope's `path` can spell such a URL differently. Through the gateway this is not a difference: the runtime parses the URL before the gateway runs, and the gateway sends that same `url.pathname` to Nest (`originUrl`) and to the Worker (the owner call). Only traffic that reaches the origin directly keeps the raw target.
5. **Documents the bridge refuses** (malformed BSON, an `_id` the key cells cannot hold) never reach Postgres, while Nest would read or fail on them.
6. **Values kept only as BSON bytes that some ops still refuse.** `packages/workers-kernel/src/bson/` can now decode them, but each refusal is pinned by its spec, so lifting one is its own change: app-open popups held as bytes, a registry iso2, name or timezone held as bytes that is not a string, a repeated market or key where only some occurrences match (500); Flash Sale's appearance or items held as bytes, and a repeated filter field, title or subtitle (503). Home layout matches a repeated market on its first occurrence, as Mongo's matcher reads it.
7. **A document shaped like a DBRef at its root** is read as a DBRef by app chrome, home layout and provider availability (its row counts as having no platform, so it is dropped). The other ops read its fields. Mongoose cannot write such a document.
8. **`GET /countries` fails closed where it cannot print what Nest prints** (since W1 S4a). It reads a value held in the extras as the driver does, symbols promoted, and answers 503 `countries_unportable` for a non-string `iso2` (`iso2-held`), a root DBRef (`root-dbref`), or a `name` or `timezone` whose `String()` it cannot reproduce (`name-not-printable`, `timezone-not-printable`). It decodes every row before mapping any, so a value the driver refuses in any extras or structured cell is a 500, as Nest's read fails. The 503 logs the reason code only.
9. **A Decimal128 read from bytes has no text.** Its `String()` prints `[object Object]`, where the driver prints the number. No W1 answer depends on it.
10. **Request bodies are not read.** The kernel's `readBody` step (W1 S3) ports Nest's body parsers, but this app does not set it, so no body is read. Nest would parse a GET's body, but the gateway forwards a GET without one (design D2). The first non-GET op opts in, with the fail-closed set in `packages/workers-kernel/README.md`.
11. **`express.static` over `apps/api/uploads`** (main.ts) is not ported. A file there named like a W1 path would be served by Nest.
12. **RegExp syntax follows the runtime's V8.** A pattern one V8 accepts and the other refuses answers 200 on one stack and 500 on the other.
13. **Logging** is one `console.error` line per error, without Nest Logger's stack or format.
14. **The W1 reads run as SECURITY DEFINER calls** (closed in W1 S4b). Each route sends only calls of the ten functions in `packages/db/src/ddl/w1-public-reads.ts` (`ddl/draft/w1-public-reads.sql`), one per statement, passed through the readers' statement seams. The readers keep each statement as the seam's default, and `packages/db/test/w1-public-reads.pglite.spec.ts` fails if a default and its function body drift. `customer_rw` holds `EXECUTE` on those ten functions and no table, column or `sync` privilege. `public_fn_owner` (NOLOGIN, `domain_usage` only) owns them, with `SELECT` on exactly the columns they read. Eight are twins of admin-api's functions (the same statements): neither Worker's role may call the other's functions, and no admin function's body can widen what `customer_rw` reads. `test/definer-calls.spec.ts` pins each route's calls; `test/customer-rw.spec.ts` serves the seven routes as `customer_rw` over `roles.sql` and the ownership hand-off. W1 S5 applies the grants on preview after the W1 risk-4 review.

## Follow-ups

Each is a change of its own.

1. **Rate limiting before a flip** (gap 1). The gateway enforces Nest's limit for `GET /flash-sale/current` and `GET /floating-widget`, and the owner chooses between the Worker making the guard's Mongo write and accepting the outage difference, before either op flips.
2. **Lift the bytes-held refusals** (gap 6), one per change. `packages/workers-kernel/src/bson/` already decodes those values, so each lift replaces a pinned 500 or 503 with Nest's answer.
3. **Root DBRefs** (gap 7). App-open popups, Flash Sale and the floating widget can read a root DBRef with `isRootDbRef`; `/countries` already refuses one with a 503 (gap 8). Do it only if a census of the W1 collections finds such a document.
