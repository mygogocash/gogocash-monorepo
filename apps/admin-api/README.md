# gogocash-admin-api

This Worker takes over the API's role-gated admin ops from Nest, one wave at a time ([approved program](../../docs/migration/approved-program.md), Route A, from W1). It runs Hono 4 and reaches Postgres through Hyperdrive as `admin_rw`. It has no route of its own: the gateway's service binding calls the `AdminUpstream` entrypoint (`src/worker.ts`). That entrypoint takes the same `forward(request, clientIp)` call as the gateway's own `AdminUpstream` (`infra/cloudflare/gateway/worker.mjs`, `gateway.mjs` `forwardForAdmin`).

The Worker cannot be deployed yet. Its Hyperdrive binding to the `admin_rw` preview role (A1.19) and its `JWT_ADMIN_SECRET` secret arrive in W1 S5.

## What it serves

No ops yet. The W1 S2 read lanes each add one `adminRoute(op, handler)` to `src/app.ts`, in Nest's registration order. Each must answer with the same status, body bytes and headers as the Nest handler it replaces.

| Op | Manifest index | Port of |
| --- | --- | --- |
| `GET /admin/countries` | 78 | `AdminCountriesController.list` |
| `GET /admin/app-open-popups` | 279 | `AppOpenPopupAdminController.list` |
| `GET /admin/auth-provider-availability` | 282 | `AdminAuthProviderAvailabilityController.read` |
| `GET /admin/app-chrome` | 285 | `AdminAppChromeController.read` |
| `GET /admin/home-layout` | 288 | `AdminHomeLayoutController.read` |
| `GET /admin/landing-rails` | 307 | `AdminController.getLandingRails` |
| `GET /admin/flash-sales` | 583 | `FlashSaleAdminController.list` |
| `GET /admin/floating-widget/{market}` | 589 | `FloatingWidgetAdminController.getSet` |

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

   Anything else gets AuthAdminGuard's own 503. A revoked or demoted admin is therefore refused within 5 s and is never served from stale data. The gate runs in the kernel's `afterSession` hook.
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

1. **The bridge writes no idle heartbeat.** `sync.checkpoint_history` gains a row only when a group commits. On a quiet database the gate therefore reads the bridge as stale and answers 503. W1 S4's bridge heartbeat must persist a caught-up watermark that the snapshot function reads, before S5 shadows any read.
2. **Request bodies are not read** (step 1). The exact port lands with the first write op (S3).
3. **One statement, one failure.** A failed snapshot is AuthAdminGuard's 503, even when only the `admin_roles` or `admin_regions` part could not be read. Nest reads those later, and only when it needs them. There, the same failure is a 500 when RolesGuard or `listRegions` needs the read, and is no failure at all when neither does. A custom role or region that cannot be decoded still fails where Nest fails, with a 500.
4. **The function's owner** is the role that applies the draft DDL. A dedicated owner role with SELECT on exactly the read columns is a follow-up for the security review (W1 risk 4).
5. **WHATWG URL normalisation.** This works as in the customer API: the gateway should forward only exact paths.
