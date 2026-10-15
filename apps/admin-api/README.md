# gogocash-admin-api

This Worker takes over the API's role-gated admin ops from Nest, one wave at a time ([approved program](../../docs/migration/approved-program.md), Route A, from W1). It runs Hono 4 and reaches Postgres through Hyperdrive as `admin_rw`. It has no route of its own: the gateway's service binding calls the `AdminUpstream` entrypoint (`src/worker.ts`). That entrypoint takes the same `forward(request, clientIp)` call as the gateway's own `AdminUpstream` (`infra/cloudflare/gateway/worker.mjs`, `gateway.mjs` `forwardForAdmin`).

The Worker cannot be deployed yet. Its Hyperdrive binding to the `admin_rw` preview role (A1.19) and its `JWT_ADMIN_SECRET` secret arrive in W1 S5.

## What it serves

The eight W1 S2 reads, each one `adminRoute(op, handler)` in `src/w1/`, registered in `src/app.ts` in Nest's registration order (`test/routes.spec.ts` pins the list). Each answers with the same status, body bytes and headers as the Nest handler it replaces: its PGlite specs and its golden replay (`test/<op>.golden.spec.ts`, recorded from the real Nest app) prove it. None applies a geo-scope Nest does not apply.

| Op | Manifest index | Port of | Module |
| --- | --- | --- | --- |
| `GET /admin/countries` | 78 | `AdminCountriesController.list` | `src/w1/countries.ts` (customer-api's `listCountries`) |
| `GET /admin/app-open-popups` | 279 | `AppOpenPopupAdminController.list` | `src/w1/app-open-popups.ts` |
| `GET /admin/auth-provider-availability` | 282 | `AdminAuthProviderAvailabilityController.read` | `src/w1/auth-provider-availability.ts` |
| `GET /admin/app-chrome` | 285 | `AdminAppChromeController.read` | `src/w1/app-chrome.ts` |
| `GET /admin/home-layout` | 288 | `AdminHomeLayoutController.read` | `src/w1/home-layout.ts` |
| `GET /admin/landing-rails` | 307 | `AdminController.getLandingRails` | `src/w1/landing-rails.ts`; found Offers print through `src/w1/offer-row.ts` and `src/w1/offer-json.ts` (W1 S2b) |
| `GET /admin/flash-sales` | 583 | `FlashSaleAdminController.list` | `src/w1/flash-sales.ts` |
| `GET /admin/floating-widget/{market}` | 589 | `FloatingWidgetAdminController.getSet` | `src/w1/floating-widget.ts` |

The shared readers stay in `apps/customer-api/src/w1/`, which both Workers import, so one SQL and one row mapping serve the public and the admin route.

## How a request is served

`AdminUpstream.forward` (`src/serve.ts`) refuses a call with 503 before anything else in three cases:

- The call has no literal client IP. The gateway refuses the same calls (`src/client-ip.ts` copies its rule).
- `HYPERDRIVE` is missing. The 503 carries Nest's envelope and no connection is opened.
- `JWT_ADMIN_SECRET` is missing. Same 503.

Before the app sees the request, the Worker rebuilds its headers as the gateway's `forwardForAdmin` does, minus the edge secret (`src/forwarded-headers.ts`). It removes `cookie`, `cf-*`, `x-middleware-*`, the hop-by-hop headers, the client-forgeable proxy headers (`x-real-ip`, `x-forwarded-for` and six more) and `x-edge-auth`. It then pins `x-real-ip` and `x-forwarded-for` to the staff member's IP. It never adds an edge header, because the Worker holds no edge secret. One pg client serves the request. It opens on the first query, and the Worker closes it after the response.

Every op is an `adminRoute` (`src/admin/pipeline.ts`): `createAdminApp` refuses, when it is built, any route that `adminRoute` did not build. An `adminRoute` runs these steps in Nest's order:

1. **Body parsers** (the kernel's `readBody` step, `packages/workers-kernel/src/http/body.ts`, set in `src/app.ts`). They run before routing, as Nest's do: body-parser 2.3.0's json and urlencoded parsers with the 256 KiB limit, in its order, and its 400, 413 and 415 answers without cors headers. GET and HEAD read no body. A refusal comes before any guard or statement. A body the port does not yet implement fails closed (gap 16).
2. **MaintenanceGuard, then AuthAdminGuard's token checks.** These are the kernel's `authorizeAdminRequest` (`packages/workers-kernel/src/admin/authorize.ts`). An answer at this step reads nothing.
3. **The session snapshot (v2 since W1 S4a).** One statement calls `identity.admin_session_snapshot(text)` (`packages/db/src/ddl/admin-session.ts`). Its text names `now()`, so Hyperdrive never caches it. It returns everything the guards read, from one MVCC snapshot:
   - the `useradmins` row as AuthAdminGuard projects it, with its codec cells and never its password;
   - the bridge's state, the age of its caught-up heartbeat, and which auth collections it withholds;
   - the database clock it was read at (`db_now_ms`);
   - `admin_regions`;
   - the custom `admin_roles`.

   `src/admin/session-snapshot.ts` rebuilds the row as the Node driver hands it to Nest, `session_version`'s BSON type included.
4. **AuthAdminGuard's post-read checks**: a missing row, the session version, the session channel.
5. **The freshness gate** (`src/admin/freshness.ts`). The read is trusted only when all four conditions hold:
   - the bridge is `STREAMING`;
   - no auth collection (`useradmins`, `admin_roles`, `admin_regions`) has a forward pause or an ownership row (item 7 of the remaining gaps);
   - the bridge's caught-up heartbeat is at most `ADMIN_FRESHNESS_MS` (5 s) old and at most `ADMIN_CLOCK_SKEW_MS` (1 s) ahead, both on the database clock;
   - the snapshot's database clock is within `ADMIN_DB_CLOCK_SKEW_MS` (2 s) of the Worker's own clock, read just before the query and just after its answer. A cached or replayed snapshot carries its old clock and is refused. The clock is the source's seam: `readModelSessionSource(sql, clock = Date.now)`.

   Anything else gets AuthAdminGuard's own 503. The bridge writes the heartbeat about once a second while it is caught up with Mongo (`apps/sync-bridge`, stamped with `statement_timestamp()`), so a quiet database stays fresh. A stopped or crashed bridge writes none, so it is refused 5 s after its last heartbeat and from then on. A revoked or demoted admin is therefore refused within about 8 s, whatever Mongo's clock says: the 5 s age, plus under 3 s between a Mongo write and the heartbeat that attests the bridge applied it. The gate runs in the kernel's `afterSession` hook.
6. **`assertOperationAllowed`, then RolesGuard.** RolesGuard reads custom roles from the same snapshot.
7. **The handler.** It gets `request.user` as the guards leave it, `body` (Nest's `req.body`, parsed by step 1; undefined for GET and HEAD) and `access()`. `access()` is AdminScopeService's `resolveFromRequest`, computed over the same snapshot.
8. **SanitisedExceptionFilter's envelope.** The kernel's HTTP layer (`packages/workers-kernel/src/http/`) provides it, together with matching, `res.json`, helmet and CORS.

## Founder decisions behind seams

- **Admin auth source (W1 Gate-1 Q5).** This code builds the recommended answer: the read model, behind a fail-closed gate with N = 5 s. If the founder picks a Nest callback instead, it is one more `AdminSessionSource` (`src/admin/session-snapshot.ts`), passed as `adminRoute(op, handler, { source })`. A callback source reports `bridge: null`, so no gate applies to it.
- **Codec columns (Q8).** Every admin read is a SECURITY DEFINER call: the session snapshot and the fifteen W1 read functions (`packages/db/src/ddl/w1-reads.ts`). `admin_rw` holds `EXECUTE` on those entry points only, and no grant on any table, on `sync.*`, or on any codec or fidelity column. `admin_fn_owner` (NOLOGIN) owns the functions and holds `SELECT` on exactly the columns they read: the declarations in `packages/db/src/roles/definers.ts`, the generated block in `packages/db/roles/roles.sql`, and the ownership hand-off in `packages/db/roles/admin-definer-owner.sql` (all generated by `packages/db/src/cli/generate-admin-definers.ts`). customer-api's public reads are separate functions (W1 S4b, `packages/db/src/ddl/w1-public-reads.ts`) owned by `public_fn_owner`; `admin_rw` holds no `EXECUTE` on them, and `customer_rw` none on these.
- **Validation (Q6).** Validators are hand-ported, as in `packages/workers-kernel/src/http/query.ts`, and class-validator is never imported. Using class-validator instead would add a new runtime dependency, which needs its own Gate 1.

## Configuration

`env-parity.json` lists every setting the Worker reads, and the Nest source that reads the same name. `test/env-parity.spec.ts` pins that file both to `src/env.ts` and to those Nest sources. Before an op flips, set each var to Nest's value for the environment.

| Binding | Kind | Without it |
| --- | --- | --- |
| `HYPERDRIVE` | Hyperdrive, `admin_rw`, caching disabled | Every call is a 503. |
| `JWT_ADMIN_SECRET` | Worker secret, applied over stdin in S5 | Every call is a 503. |
| `MAINTENANCE_MODE_ENABLED`, `MAINTENANCE_RETRY_AFTER_SECONDS` | var | Nest's default: off. |
| `ADMIN_NATIVE_SESSION_*`, `ADMIN_NATIVE_WRITE*`, `ADMIN_MCP_*` | var | Nest's default: off. |
| `CORS_EXTRA_ORIGINS` | var | Unset. |

`wrangler.preview.jsonc` has no route, no `workers.dev`, no preview URLs, no Hyperdrive yet and no observability.

## How the tests prove parity

- `test/authz-matrix.http.spec.ts` replays the S1 golden authorization matrix over HTTP and SQL for every W1 role-gated GET op. That matrix was recorded from Nest's real guards (`packages/workers-kernel/test/fixtures/admin-authz-matrix.json`). Each case's rows are written the bridge's way, read back by the snapshot function, decoded and judged behind a fresh bridge. Every case must get Nest's answer.
- `test/golden.spec.ts` replays what the real Nest app answered to GET `/admin/home-layout` requests that its guards refuse (`packages/api-contract-golden`). The CORS preflight and the cors headers on each answer are included.
- `test/body-parser.golden.spec.ts` replays what the real Nest app answered to 24 requests with invalid bodies (`test/golden/body-parser.suite.ts`) through this app, with its real routes and an SQL stub that must record no statement. Each answer must match Nest's status, headers and body. Two manifest guards derive from the recording, so a route change fails here. `test/body-parser.golden.spec.ts` is also where the corpus is checked against its suite.
- `test/pipeline.spec.ts` covers the rest of the pipeline:
  - what is read, and when;
  - the gate's bound and its place in the order;
  - what a handler gets, including the parsed body of a valid request;
  - a malformed body, refused before any guard or statement.
- `test/session-snapshot.spec.ts` covers the decoder against rows the bridge wrote, including an explicit null, extras, the type of each `session_version`, and rows whose extras are held as bytes.
- Hydrated Offers on `GET /admin/landing-rails` (W1 S2b) are proven three ways:
  - `test/golden/landing-rails-offers.suite.ts` is recorded from the real Nest app: the op's T group, eight offers written by Mongoose itself (`landing-rails-offers.data.json`) and 96 seeded offers of every shape the serializer prints. `test/landing-rails.golden.spec.ts` replays it byte for byte.
  - `test/offer-json.spec.ts` holds what Mongoose 9.9.5 printed for one document per rule, and each reason the serializer answers 503 for. `test/offer-row.spec.ts` reads 240 seeded rows back as bson's own deserialize reads the stored bytes, and refuses rows the bridge could not have written.
  - `src/w1/offer-schema.json` describes the compiled `OfferSchema`. apps/api's `offer-json-schema.golden.spec.ts` rebuilds it from the schema and fails when it differs, so a schema change or a Mongoose upgrade cannot reach this Worker unseen. Regenerate it with `npm run audit:offer-json-schema -w gogocash-api`, then re-record the offers suite.

Run one spec at a time, and the typecheck:

```bash
cd apps/admin-api
npx vitest run test/pipeline.spec.ts
npx tsc -p tsconfig.json --noEmit
```

## Remaining gaps

The security review of this pipeline (PR #3456, 2026-10-13) found no Critical or High issue. Its findings L1, L2 and L5 are fixed. Items 4 and 6 to 9 record the others, each with the slice that owns its fix. Item 10 records what the L1 bound does not cover.

1. **The bridge writes no idle heartbeat** (closed in W1 S4a). The bridge now writes a caught-up heartbeat to `sync.checkpoint` (`caught_up_at`, `caught_up_through`) about once a second while it is caught up with Mongo, stamped with the database clock, fenced by the writer epoch, written only while `STREAMING`, and cleared on every state change (`apps/sync-bridge/src/state/store.ts`). The snapshot ages that heartbeat, so a quiet database reads as fresh.
2. **Request bodies** (closed in W1 S3). Step 1 reads them as Nest's parsers do (`packages/workers-kernel/src/http/body.ts`, `content-type.ts`, `qs-parse.ts`). `test/body-parser.golden.spec.ts` replays Nest's recorded answers to 24 invalid bodies through this app, with the real routes and no statement.
3. **One statement, one failure.** A failed snapshot is AuthAdminGuard's 503, even when only the `admin_roles` or `admin_regions` part could not be read. Nest reads those later, and only when it needs them. There, the same failure is a 500 when RolesGuard or `listRegions` needs the read, and is no failure at all when neither does. A custom role or region that cannot be decoded still fails where Nest fails, with a 500.
4. **The snapshot function's owner is whichever role applies the draft DDL** (security review L4; built in W1 S4a). `admin_fn_owner` (NOLOGIN, `domain_usage` only) now owns all 17 functions: the snapshot, its helper and the fifteen W1 reads. It holds `SELECT` on exactly the columns they read, never `password`, `_migrated_at` or `_row_hash` (`packages/db/src/roles/definers.ts`; the generated block in `packages/db/roles/roles.sql`; the hand-off in `packages/db/roles/admin-definer-owner.sql`). `packages/db/test/definer-reads.pglite.spec.ts` proves each declaration exact, and `test/admin-rw.spec.ts` checks every function's `proowner`. It changes the security model, so it goes to the W1 risk-4 review before W1 S5 applies it on preview. S5's apply order upgrades the bridge schema (which adds `caught_up_at`) before the first `roles.sql`, then runs the hand-off and checks `proowner`, because the hand-off skips a function that does not exist yet (it commits with a WARNING naming each one). The hand-off itself revokes PUBLIC's `EXECUTE` on every declared function each time it runs, then ends with a check that rolls the whole file back unless every function that exists is owned by `admin_fn_owner`, has no PUBLIC `EXECUTE`, and has the declared `SECURITY DEFINER` flag and `search_path` (security review L2). Its temporary membership is `INHERIT TRUE, SET TRUE`, which revoking on functions the owner already owns requires; it is revoked again before COMMIT. The W1 S4a security review adds four S5 apply notes: Since W1 S4b the same hand-off also hands the ten W1 public reads to `public_fn_owner`, and its closing check covers all 27 functions, each with its own read model's owner.
   - Apply the generated draft files with `psql --single-transaction`. Each SECURITY DEFINER function is otherwise executable by PUBLIC for the moment between its `CREATE` and its `REVOKE`.
   - With `createrole_self_grant` set, the hand-off removes the applier's self-granted INHERIT and SET membership. That only removes privilege. Check PlanetScale's setting.
   - Fixed: `etl-load-close.sql`'s `GRANT ... ADMIN TRUE` failed with 0LP01 for a CREATEROLE non-superuser applier, so `REASSIGN OWNED` never ran, and `etl-load-defaults.sql` failed the same way (`permission denied to change default privileges`). Both now take a temporary INHERIT (and, for the close, SET) grant on `etl_loader` that they revoke before COMMIT, never ADMIN. `packages/db/test/etl-load-privileges.spec.ts` runs the whole window as such a creator.
   - "Never `password`" holds per column: the owner can read all of `useradmins`' `_extra_ejson` and `_extra_bson`. The snapshot filters the extras by field name and returns the bytes only as a flag, so nothing leaves the function. This goes to the risk-4 review.
5. **WHATWG URL normalisation.** This works as in the customer API (gap 4): through the gateway, Nest and this Worker see the same parsed path, and only direct-to-origin traffic keeps the raw target.
6. **A cached snapshot would pass the freshness gate** (security review M1; built in W1 S4a). The snapshot now returns the database clock, and its query text names `now()`, so Hyperdrive never caches it. The gate refuses a snapshot whose database clock falls outside the Worker's own clock reads around the query by more than 2 s, so a cached or replayed snapshot is refused. The fifteen read calls name no clock function, so a cached read could serve data up to Hyperdrive's `max_age` old. That is why W1 S5 still checks that the `admin_rw` Hyperdrive config has caching disabled before any shadow read.
7. **The gate measures the whole bridge, not the three tables the snapshot reads** (security review L3; built in W1 S4a). The snapshot reports every auth collection (`useradmins`, `admin_roles`, `admin_regions`) that has a `sync.forward_pause` row or a `sync.ownership` row, each lookup guarded with `to_regclass`, and the gate refuses while any is withheld. This any-row rule fails closed and is exact through S6. It would turn every admin call into a 503 once W1a-4 flips `admin_regions` to Postgres ownership, so W1 S7 must replace it before that flip.
8. **Client forwarding headers reach handlers** (security review L6; closed in the W1 S3 prerequisites). `src/serve.ts` now passes the app the headers `src/forwarded-headers.ts` rebuilds, as the gateway's `forwardForAdmin` does (`infra/cloudflare/gateway/gateway.mjs:152-161`, `:256-283`, `:317-332`). A client's `x-forwarded-for` never reaches a handler, and the staff member's IP is pinned to `x-real-ip` and `x-forwarded-for`. No handler reads these headers today: in Nest only RateLimitGuard does, and the kernel answers 500 for any op that carries it (`packages/workers-kernel/src/admin/authorize.ts:44-53`).
9. **Revocation settings live on both Nest and the Worker** (security review L7). The Worker reads `JWT_ADMIN_SECRET` and the `ADMIN_NATIVE_SESSION_*` and `ADMIN_MCP_SESSION_*` settings from its own bindings (`src/serve.ts:60`, `packages/workers-kernel/src/nest-claims.ts:165-178`). Nest reads the same names from `process.env` (`apps/api/src/admin/jwt-auth-admin.guard.ts:102-104`, `:138-162`). Rotating the secret, or bumping a session generation, on one side only leaves the other side accepting the tokens the change was meant to revoke. Today the Worker's vars are empty (`wrangler.preview.jsonc`), so its native and MCP sessions are off and fail closed. Owner: W1 S5's rotation runbook changes `JWT_ADMIN_SECRET` and each session generation on Nest and on the Worker in one step, then runs a smoke check that a token issued before the change is refused by both.
10. **A stopped bridge whose last group runs ahead of the database clock can reopen the gate** (found while fixing L1; closed in W1 S4a). The gate no longer reads a group's cluster time. It ages the caught-up heartbeat, which the bridge stamps with the database clock and clears on every state change, so neither Mongo's clock nor a crash that left the state `STREAMING` can keep or reopen it.
11. **Natural order.** Every `find()` with no sort reads in `_id` order (`ORDER BY id COLLATE "C"`), which equals Mongo's natural order for server-generated ids (customer-api README gap 3). A census before each flip confirms it (W1 design risk 13).
12. **Fidelity columns (W1 Gate-1 Q8)** (closed in W1 S4a). Every one of the eight reads now runs as a SECURITY DEFINER call (`packages/db/src/ddl/w1-reads.ts`, fifteen functions including the `catalog.offers` lookup landing-rails makes). Each returns exactly the rows, types and order the inline statement returned, so every golden replays byte for byte. `admin_rw` holds `EXECUTE` only. The `catalog.offers` read landing-rails makes is `OFFERS_BY_IDS_SQL` in `packages/db/src/ddl/offers-by-ids.ts` (every column of `OFFER_ROW_COLUMNS`, granted as `OFFERS_BY_IDS_READS`), sent as `W1_READS.offersByIds.call` (W1 S2b).
13. **Values Nest prints but the port cannot reproduce answer 503, never a guess:** flash-sale starts that are not dates, repeated sort or filter fields and opaque item values (`src/w1/flash-sales-rows.ts`), and, on landing rails, a found Offer holding a value `src/w1/offer-json.ts` cannot print exactly. Its reasons: a Date in a String path or a non-ISO string in a Date path (both read the process's time zone), a Decimal128 the bridge kept as bytes, a Long past ±2^53, a Binary, regex, Timestamp, Code, DBRef, MinKey, MaxKey or undefined, an ObjectId where a Number, Date or subdocument belongs or directly in `commissions`, a plain object or array in `brand_id`, a `$`-name or another name Mongoose reads specially, a dotted root name, a DBRef-shaped root and a repeated `_id`. Mongoose writes none of them; a census before each flip confirms it.
14. **Inherited from customer-api's readers** (its README gaps 5–8; closed for the countries reader in W1 S4a). The countries reader (`apps/customer-api/src/w1/countries.ts`, used by `GET /admin/countries` and `GET /admin/app-chrome`) now reads a value held in the extras as the driver does, and answers 503 `countries_unportable` (reasons `iso2-held`, `root-dbref`, `name-not-printable`, `timezone-not-printable`) where it cannot print what Nest prints. It no longer guesses. The other readers keep the behaviour their specs pin.
15. **The hydrated-Offer serializer reproduces Mongoose 9.9.5 on V8** (W1 S2b). `src/w1/offer-schema.json` pins the schema and the Mongoose version ("How the tests prove parity"); a bump of either fails apps/api's descriptor spec until the descriptor is regenerated and the offers suite re-recorded. The date strings it accepts in a Date path (`YYYY-MM-DD`, or a date-time with `Z` or an offset) parse the same in every time zone, and the same V8 parser runs on both sides: Nest's Node and workerd. Nest's items expose admin-only Offer fields to any viewer whose scope shows the rail; the port keeps that parity, and data minimisation is a post-flip follow-up.
16. **Body parsing outside the ported set fails closed** (W1 S3). Each case answers a 500 with no body text, before any guard or statement: `deflate`, `gzip` and `br` request bodies; JSON in utf-16, utf-32 or utf-7 (Nest parses them); a Content-Length that is not digits, or Transfer-Encoding with Content-Length (Node refuses both before Express); and a `raw_body: true` op that is not GET or HEAD, which the app refuses when it is built (no W1 op is one). Nothing sends these today: the BFF sends identity-encoded UTF-8 JSON. Porting the compressed encodings needs a workerd-verified harness (design follow-up 1). One validation-order exception has port-only coverage: an unknown JSON charset combined with compression answers 415 before reading the stream, avoiding an unhandled decompression error in the in-process Nest oracle. It is excluded from golden parity claims and needs explicit acceptance at the F1 activation review before traffic switches.
