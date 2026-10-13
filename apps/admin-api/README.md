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
| `GET /admin/landing-rails` | 307 | `AdminController.getLandingRails` | `src/w1/landing-rails.ts` (a found Offer answers 503 until lane 17b) |
| `GET /admin/flash-sales` | 583 | `FlashSaleAdminController.list` | `src/w1/flash-sales.ts` |
| `GET /admin/floating-widget/{market}` | 589 | `FloatingWidgetAdminController.getSet` | `src/w1/floating-widget.ts` |

The shared readers stay in `apps/customer-api/src/w1/`, which both Workers import, so one SQL and one row mapping serve the public and the admin route.

## How a request is served

`AdminUpstream.forward` (`src/serve.ts`) refuses a call with 503 before anything else in three cases:

- The call has no literal client IP. The gateway refuses the same calls (`src/client-ip.ts` copies its rule).
- `HYPERDRIVE` is missing. The 503 carries Nest's envelope and no connection is opened.
- `JWT_ADMIN_SECRET` is missing. Same 503.

Before the request reaches the app, the Worker removes the headers that no admin call forwards: `cookie`, `cf-*` and `x-middleware-*`. One pg client serves the request. It opens on the first query, and the Worker closes it after the response.

Every op is an `adminRoute` (`src/admin/pipeline.ts`): `createAdminApp` refuses, when it is built, any route that `adminRoute` did not build. An `adminRoute` runs these steps in Nest's order:

1. **Body parsers** (`src/admin/body.ts`). GET and HEAD read no body. Any other method is refused with a 500 until W1 S3 ports body-parser 2.3.0 exactly: the 256 KiB limits, and the 400, 413 and 415 answers without cors headers. That refusal comes before any guard or statement.
2. **MaintenanceGuard, then AuthAdminGuard's token checks.** These are the kernel's `authorizeAdminRequest` (`packages/workers-kernel/src/admin/authorize.ts`). An answer at this step reads nothing.
3. **The session snapshot.** One statement calls `identity.admin_session_snapshot(text)` (`packages/db/src/ddl/admin-session.ts`). It returns everything the guards read, from one MVCC snapshot:
   - the `useradmins` row as AuthAdminGuard projects it, with its codec cells and never its password;
   - the forward bridge's freshness;
   - `admin_regions`;
   - the custom `admin_roles`.

   `src/admin/session-snapshot.ts` rebuilds the row as the Node driver hands it to Nest, `session_version`'s BSON type included.
4. **AuthAdminGuard's post-read checks**: a missing row, the session version, the session channel.
5. **The freshness gate** (`src/admin/freshness.ts`). The read is trusted only when two things hold:
   - the bridge is `STREAMING`;
   - its last applied group is at most `ADMIN_FRESHNESS_MS` (5 s) behind the database clock, and at most `ADMIN_CLOCK_SKEW_MS` (1 s) ahead of it. A group stamped further ahead would otherwise keep the gate open after the bridge stops.

   Anything else gets AuthAdminGuard's own 503. If the bridge stops, a revoked or demoted admin is refused once the database clock is more than 5 s past the last applied group's cluster time. While the Mongo clock runs at most 1 s ahead of Postgres's, that is within 6 s of the revocation. A larger lead is item 10 of the remaining gaps. The gate runs in the kernel's `afterSession` hook.
6. **`assertOperationAllowed`, then RolesGuard.** RolesGuard reads custom roles from the same snapshot.
7. **The handler.** It gets `request.user` as the guards leave it, `body` (always `undefined` until S3) and `access()`. `access()` is AdminScopeService's `resolveFromRequest`, computed over the same snapshot.
8. **SanitisedExceptionFilter's envelope.** The kernel's HTTP layer (`packages/workers-kernel/src/http/`) provides it, together with matching, `res.json`, helmet and CORS.

## Founder decisions behind seams

- **Admin auth source (W1 Gate-1 Q5).** This code builds the recommended answer: the read model, behind a fail-closed gate with N = 5 s. If the founder picks a Nest callback instead, it is one more `AdminSessionSource` (`src/admin/session-snapshot.ts`), passed as `adminRoute(op, handler, { source })`. A callback source reports `bridge: null`, so no gate applies to it.
- **Codec columns (Q8).** `admin_rw` gets `EXECUTE` on the snapshot function only. It has no grant on the tables, on `sync.*` or on any codec or fidelity column (`packages/db/roles/roles.sql`).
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
- `test/pipeline.spec.ts` covers the rest of the pipeline:
  - what is read, and when;
  - the gate's bound and its place in the order;
  - what a handler gets;
  - the body refusal.
- `test/session-snapshot.spec.ts` covers the decoder against rows the bridge wrote, including an explicit null, extras, the type of each `session_version`, and rows whose extras are held as bytes.

Run one spec at a time, and the typecheck:

```bash
cd apps/admin-api
npx vitest run test/pipeline.spec.ts
npx tsc -p tsconfig.json --noEmit
```

## Remaining gaps

The security review of this pipeline (PR #3456, 2026-10-13) found no Critical or High issue. Its findings L1, L2 and L5 are fixed. Items 4 and 6 to 9 record the others, each with the slice that owns its fix. Item 10 records what the L1 bound does not cover.

1. **The bridge writes no idle heartbeat.** `sync.checkpoint_history` gains a row only when a group commits. On a quiet database the gate therefore reads the bridge as stale and answers 503. W1 S4's bridge heartbeat must persist a caught-up watermark that the snapshot function reads, before S5 shadows any read.
2. **Request bodies are not read** (step 1). The exact port lands with the first write op (S3).
3. **One statement, one failure.** A failed snapshot is AuthAdminGuard's 503, even when only the `admin_roles` or `admin_regions` part could not be read. Nest reads those later, and only when it needs them. There, the same failure is a 500 when RolesGuard or `listRegions` needs the read, and is no failure at all when neither does. A custom role or region that cannot be decoded still fails where Nest fails, with a 500.
4. **The snapshot function's owner is whichever role applies the draft DDL** (security review L4). `identity.admin_session_snapshot` is `SECURITY DEFINER`, so it reads with its owner's privileges. As written it is not exploitable: its `search_path` is pinned, every name is schema-qualified, it builds no dynamic SQL, the id must be 24 lowercase hexadecimal digits, and `PUBLIC` has no `EXECUTE` (`packages/db/src/ddl/admin-session.ts:161-176`, `:238`). Owner: W1 S4 adds a dedicated `NOLOGIN` owner role with `SELECT` on exactly the columns the function reads, with the `admin_rw` column-grant manifest, and a spec that pins the function's `proowner`. W1 S5 applies it on preview with the DDL and grants (W1 risk 4).
5. **WHATWG URL normalisation.** This works as in the customer API: the gateway should forward only exact paths.
6. **A cached snapshot would pass the freshness gate** (security review M1). The gate's only evidence is the lag that the snapshot function computes in SQL (`packages/db/src/ddl/admin-session.ts:230-233`), which the Worker checks as it arrives (`src/admin/session-snapshot.ts:142`, `assertBridgeFresh` in `src/admin/freshness.ts`). A cached result therefore passes as if it were fresh. That the `admin_rw` Hyperdrive config has caching disabled is stated only in prose (`src/env.ts:13`, `env-parity.json:10`), and the approved program also plans a cached Hyperdrive config, for catalog reads (`docs/migration/approved-program.md:102`, `:683`). Hyperdrive caches read queries by default (`max_age` 60 s, `stale_while_revalidate` 15 s), and it detects a volatile or stable function only by its name in the query text, so it cannot tell that the snapshot query (`ADMIN_SESSION_SNAPSHOT_QUERY`, `admin-session.ts:28`) must not be cached. If the `admin_rw` config were created without `--caching-disabled`, a snapshot read while the bridge was fresh could be served for about 75 s, and a demoted or deleted admin's token would be accepted for that long. Nest re-reads Mongo on every request (`apps/api/src/admin/jwt-auth-admin.guard.ts:182-229`). Owners: in W1 S4 (bridge heartbeat and freshness function), the snapshot also returns the database clock (`statement_timestamp()`), the query text names `now()` so that Hyperdrive never caches it, and `assertBridgeFresh` requires the database clock to be within about 2 s of the request clock; frozen-clock specs then need a database-clock seam. In W1 S5, a check that the `admin_rw` Hyperdrive config has caching disabled runs before any shadow read.
7. **The gate measures the whole bridge, not the three tables the snapshot reads** (security review L3). The function reads only `sync.checkpoint` and the last `sync.checkpoint_history` row (`packages/db/src/ddl/admin-session.ts:193-200`). While `sync.forward_pause` pauses a namespace, or `sync.ownership` withholds it, the bridge still commits groups: that namespace's events are skipped while the checkpoint advances (`apps/sync-bridge/src/apply/applier.ts:417`, `:619`, `:646`; `apps/sync-bridge/src/apply/ownership.ts:22-27`). The gate would then pass while `useradmins`, `admin_roles` or `admin_regions` no longer follow Mongo. Owner: W1 S4's freshness function treats the read as stale while `sync.forward_pause` holds, or `sync.ownership` withholds, any of those three namespaces. It guards each lookup with `to_regclass`, because `applyForwardPauseSchema` and `applyReverseSchema` create those tables apart from the checkpoint.
8. **Client forwarding headers reach handlers** (security review L6). Before the app sees a request, `src/serve.ts:40-49` removes only `cookie`, `cf-*` and `x-middleware-*`. On the way to Nest, the gateway also drops hop-by-hop headers and the proxy headers a client can forge (`SPOOFABLE_HEADERS`: `x-real-ip`, `x-forwarded-for`, `forwarded`, `true-client-ip` and four more), then pins `x-real-ip` and `x-forwarded-for` to the staff member's IP (`infra/cloudflare/gateway/gateway.mjs:59-69`, `:173-177`, `:210-226`). No handler reads these headers today: in Nest only RateLimitGuard does, and the kernel answers 500 for any op that carries it (`packages/workers-kernel/src/admin/authorize.ts:44-53`). Owner: W1 S3 makes `serve.ts` rebuild the headers as the gateway's `rebuildHeaders` does, before any handler reads a request header.
9. **Revocation settings live on both Nest and the Worker** (security review L7). The Worker reads `JWT_ADMIN_SECRET` and the `ADMIN_NATIVE_SESSION_*` and `ADMIN_MCP_SESSION_*` settings from its own bindings (`src/serve.ts:60`, `packages/workers-kernel/src/nest-claims.ts:165-178`). Nest reads the same names from `process.env` (`apps/api/src/admin/jwt-auth-admin.guard.ts:102-104`, `:138-162`). Rotating the secret, or bumping a session generation, on one side only leaves the other side accepting the tokens the change was meant to revoke. Today the Worker's vars are empty (`wrangler.preview.jsonc`), so its native and MCP sessions are off and fail closed. Owner: W1 S5's rotation runbook changes `JWT_ADMIN_SECRET` and each session generation on Nest and on the Worker in one step, then runs a smoke check that a token issued before the change is refused by both.
10. **A stopped bridge whose last group runs ahead of the database clock can reopen the gate** (found while fixing L1; not in the security review). Once the bridge stops, the gate passes only while the lag is between -1 s and 5 s. With the last group stamped `s` ahead of the database clock, that window runs from `s` - 1 s to `s` + 5 s after the group was written, each bound to within the one-second cut of the stamp. For `s` above 1 s, a revocation the bridge never applied is therefore refused for the first `s` - 1 s, then served for 6 s (`packages/db/src/ddl/admin-session.ts:230-233`, `apps/admin-api/src/admin/freshness.ts:38`). A crash that writes no halt leaves the state `STREAMING`, so the gate cannot see the stop. Owner: W1 S4. Either the bridge halts (a `HALTED` store, as its other halts do) when it commits a group stamped more than `ADMIN_CLOCK_SKEW_MS` ahead of the database clock, or the heartbeat in item 1 is stamped on the database clock, so the gate ages it without Mongo's clock.
11. **Natural order.** Every `find()` with no sort reads in `_id` order (`ORDER BY id COLLATE "C"`), which equals Mongo's natural order for server-generated ids (customer-api README gap 3). A census before each flip confirms it (W1 design risk 13).
12. **Fidelity columns (W1 Gate-1 Q8).** Against the shipped roles, `admin_rw` has no table `SELECT` at all, only `EXECUTE` on the session snapshot (`packages/db/roles/roles.sql`), so every one of these reads fails closed with a 500 until S4's SECURITY DEFINER read functions exist; those must also cover the `catalog.offers` lookup landing-rails makes. The read SQL selects codec and fidelity columns (`_extra`, `_extra_ejson`, `_extra_bson`, `<f>_ejson`) that `admin_rw` is not granted. PGlite runs as its owner, so S2 is unaffected; S4 wraps each read in a SECURITY DEFINER function before S5 shadows it.
13. **Values Nest prints but the port cannot reproduce answer 503, never a guess:** flash-sale starts that are not dates, repeated sort or filter fields and opaque item values (`src/w1/flash-sales-rows.ts`), and a found Offer document on landing rails until the hydrated-Offer serializer lands. Mongoose writes none of them; a census before each flip confirms it.
14. **Inherited from customer-api's readers** (its README gaps 5–8): a value the bridge keeps only in the extras is read as Nest reads it where the reader decodes extras, and as missing where it reads typed columns only (the countries registry). Each op's spec pins its cases. The countries reader (`apps/customer-api/src/w1/countries.ts`, used by `GET /admin/countries` and `GET /admin/app-chrome`) is the one reader that answers a guess instead of failing closed for a value kept only in the extras (pinned by `test/w1-countries.spec.ts` W4–W6); it reads extras as `listRegisteredCodes` does, or refuses, before S5.
