# @gogocash/workers-kernel

The Workers side of the API: its authentication, its admin guard pipeline and, since W1 S2, the Express and Nest HTTP layer and bridge-row decoders both API Workers share ([approved program P2/W0](../../docs/migration/approved-program.md#p2), "Kernel and data"). A Worker that serves an op must accept and reject exactly the tokens Nest does. The P2 exit calls this **JWT cross-verification green**.

## What is here (slice 1)

| Module | Role |
| --- | --- |
| `src/hs-jwt.ts` | `verifyNestHs`: verifies the API's HS-signed JWTs with the rules of jsonwebtoken 9.0.3, the library under `@nestjs/jwt`. Uses WebCrypto only. |
| `src/nest-claims.ts` | The checks each guard runs after the signature and before its first database read, with the API's own 401 messages: `verifyMemberAccess` (FirebaseAuthGuard), `verifyMemberRefresh`, `verifyOtpTempToken`, `verifyAdminAccess` (AuthAdminGuard, including the native and MCP generation switches). |

Each claim function ends where the guard would read the database, and says what it would read:

| Decision | Next step in Nest |
| --- | --- |
| `needs_db: users.session_version` | The `users` row's `disabled` and `session_version` (member access) |
| `needs_db: users.refresh` | The refresh path's user checks |
| `needs_db: useradmins.session_version` | The admin row: 503 on a read error, 401 when missing, then a strict version match |
| `firebase_path` | The token was not a backend JWT, so Nest tries a Firebase ID token next |

Those reads come from the bridge's first read-models (auth fields, admin roles, terms). Until then a Worker hands the request to Nest.

## Matching jsonwebtoken exactly

`verifyNestHs` reproduces jsonwebtoken 9.0.3 with a string secret and no options:

- The token must match jws's pattern and carry a signature. Padding, `+` and `/` are refused.
- The header is decoded with Node's lenient base64 into latin1, and must be truthy JSON. The payload is decoded as UTF-8: it must parse when the header says `typ: "JWT"`, and any remaining string is parsed and kept if it is an object.
- `alg` must be HS256, HS384 or HS512.
- The HMAC key is the UTF-8 bytes of the secret, untrimmed. The signature is compared as **canonical base64url text**, so a non-canonical final digit is refused even though it decodes to the same bytes.
- `nbf` and `exp` are optional, must be numbers, and have zero tolerance: reject when `nbf > now` or `now >= exp`, with now in whole seconds.

**The proof:** `test/hs-jwt.spec.ts` verifies each token with jsonwebtoken itself and with the kernel, and requires the same verdict, header and claims.
- **Corpus:** each algorithm under four secrets (with spaces and Unicode), every `exp`/`nbf` edge, `alg: none`, RS256 and lowercase headers, truthy and falsy non-object headers, payload-typing rules, lenient and non-canonical base64, latin1 headers, invalid UTF-8, and 4,000 random mutations of valid tokens.
- **Mutations:** six deliberate verifier bugs each fail it:
  - an off-by-one `exp`
  - comparing signatures as bytes
  - a UTF-8 header
  - skipping the second payload parse
  - a trimmed secret
  - decoding a lone trailing digit

The claim tests mirror `apps/api/src/auth/firebase-auth.guard.backend-token.spec.ts` and `apps/api/src/admin/jwt-auth-admin.guard.spec.ts`, signed with the same jsonwebtoken.

## Admin guard pipeline (W1 slice S1)

`src/admin/` ports the rest of what Nest runs before a role-gated admin handler, so the admin-api Worker can refuse and admit exactly as Nest does. Every function is pure: the admin row and custom roles are read through injected functions.

| Module | Nest source |
| --- | --- |
| `maintenance.ts` | `MaintenanceGuard` and `readMaintenanceMode`: 503 `MAINTENANCE` (504 for click-out) with `Retry-After`, before any token check |
| `admin-session.ts` | `AuthAdminGuard` after its read: a failed read is 503, a missing row 401, then the strict `session_version` match; `request.user` takes sub, email, username, role, session_version and scope from the row |
| `operation-allowed.ts` | `assertOperationAllowed` (the read-only rule, MCP read/write allowlists, native write switch) and the native write capability gate, whose approval list stays empty |
| `roles.ts` | `RolesGuard` (minus `@MoneyApproval`), `roleHasAccess`, the built-in role catalog and `AdminRoleService.permissionsForRole` |
| `geo-scope.ts` | The handler-side scope helpers: missing or unknown kind is HQ, `clampRequestedMarket`, `assertInScope`, `assertCanMutateGlobal` |
| `envelope.ts` | The `SanitisedExceptionFilter` body: `{statusCode, message, [allowlisted code and extras], timestamp, path}`, with `sanitiseLogUrl` from edge-kit |
| `authorize.ts` | `authorizeAdminRequest`: maintenance, `verifyAdminAccess`, the row read, the post-read checks, `assertOperationAllowed`, then RolesGuard, answering `{outcome: "deny", status, body, headers}` or `{outcome: "allow", user}` |

The guard ports throw `NestHttpException` where Nest throws, and `sanitisedErrorBody` reads it the way the filter reads Nest's, so one catch gives Nest's status and body. The op's metadata (roles, permissions, MCP and admin read/write marks, native capability, whether `AdminRoleService` is injected, the manifest's maintenance value, its guards, `@MoneyApproval` and whether it is `@Public()`) is an input, read from route manifest v2 (`parseRouteManifestV2`). An op the port does not model (any guard other than `AuthAdminGuard` and `RolesGuard`, `@MoneyApproval`, `@Public()`, or no `RolesGuard`) answers 500 and is never allowed. `nowMs` must be epoch milliseconds: `verifyNestHs`, which every token check goes through, throws on any other value, and `authorizeAdminRequest` answers that 500 rather than skip token expiry. The optional `timestamp` is placed before `path`, as the filter places it.

**The proof** (`test/admin/`): each module's cases follow the Nest spec it ports, with Nest's exact strings, and the specs pin the port to the API's source:
- Every refusal text is found verbatim in the Nest file that throws it.
- The built-in role catalog, `toUiRoleId`, `isBuiltInAdminRole` and `permissionsForAdminRole` are compared with the API's own `built-in-admin-roles.ts`, `readMaintenanceMode` with `maintenance-mode.ts`, and `toIso2Server` and `parseMarketListFilter` with `utils/country.ts` and `utils/market.ts`.
- The rank tables, the allowlisted error codes, the capability names and the empty approval list are read from the Nest source.
- `test/admin-authz-matrix.spec.ts` replays the golden authorization matrix (`test/fixtures/admin-authz-matrix.json`, recorded from Nest's real guards by `apps/api/src/admin/admin-authz-matrix.ts`) through `authorizeAdminRequest`, with each op's metadata from `route-manifest.json` v2. Every case must give Nest's status, body (key order included) and headers, or its `request.user`. The harness resolves module wiring itself; the replay checks it against the manifest's `role_service`, which Nest's own container reported.
- `test/admin-authz-mutations.spec.ts` proves that replay catches guard bugs. It injects one mutation at a time through the modules `authorize.ts` imports (`vi.mock`, no source change): an approver ranked as superadmin, an unknown role ranked as viewer, a `permissions` claim narrowing the role's permissions instead of replacing them, the native write approval list bypassed, maintenance checked after the token, and a failed admin read taken for a missing row. Each must make named sentinel cases differ from Nest while the real pipeline matches every case. A missing scope not treated as HQ never reaches the replay, because handlers resolve scope; the same spec shows the geo-scope sentinels catch it.

Deliberate mutations each fail them: an off-by-one rank, an unknown role read as viewer, attached permissions narrowing instead of replacing, a native write allowed, a missing scope not treated as HQ, a read error treated as a missing row, the role taken from the token, catalog or allowlist drift.

**Known limits.** `@MoneyApproval` is not ported: an op that carries it answers 500 (no W1 op does). The Solana rail's per-code envelope extras are not ported either, and no op answers 500 for them: the kernel has no Solana check, so a Solana rail error passes with its code and status and without its extras (`envelope.ts`). A Worker must not serve a Solana rail op until those extras are ported. Repeated `AuthAdminGuard`s after `RolesGuard` (top-brands, landing-rails, banners) are not re-run: they read the same row. A role named `__proto__` cannot be cast to an `admin_roles` id, so a `@RequirePermission` route that reads `admin_roles` answers 500, as Nest does; it never passes. A stored role that is an object or an array is refused the same way, before any lookup. The custom role lookup must filter `system: false`; a built-in row it returns throws.

## HTTP parity layer and bridge-row decoders (W1 S2)

`src/http/`, `src/bson/` and `src/sql.ts` moved here from `apps/customer-api` unchanged, so both API Workers answer with the same Express and Nest behaviour: route matching with `createRouteMatcher`, `res.json` (ETag, 304, HEAD), the SanitisedExceptionFilter envelope, helmet and CORS, the query parser, the bridge's EJSON and BSON extras decoded as the Node driver decodes them, and the lazy SQL client. `apps/customer-api`'s specs prove them and run on every change to `packages/**`. `test/http/router.spec.ts` proves what the admin API added:

| Addition | Why |
| --- | --- |
| `RouteContext.params` | Express's `req.params`, decoded as the matcher decodes them (`GET /admin/floating-widget/{market}`). |
| The manifest's `default_status` | Nest answers a POST with 201 unless `@HttpCode` says otherwise. |
| `RouteAnswer` | A refusal `authorizeAdminRequest` rendered, or a handler that sets its own status and headers. |
| `exceptionResponse` renders a `NestHttpException` and a body-parser refusal | The filter's whole body (allowlisted code and extras) and the throwing guard's headers. A refusal's message can quote the body, so only its type is logged. |
| The body step, when `readBody` is set (W1 S3) | `apps/api/src/main.ts` registers the body parsers before `enableCors` and routing, so the body is read first: a refusal carries helmet's headers and no cors ones, an unknown path with a malformed body answers 400 (not 404), and an OPTIONS preflight with a malformed body answers 400 before the preflight. `src/http/body.ts` (`readNestBody`) and `src/http/content-type.ts` port body-parser 2.3.0 for the json and urlencoded types, and `src/http/qs-parse.ts` ports the qs 6.16.0 parse urlencoded uses (W1 S4). They are pinned by `test/http/body.spec.ts`, `test/http/content-type.spec.ts` and `test/http/qs-parse.spec.ts` against Nest's own parsers and the qs copy body-parser resolves. A handler's exposed 4xx keeps cors: Nest's cors middleware has run before any handler. |
| `RouteContext.body` | Nest's `req.body`: the parsed body when the app reads bodies, and undefined for GET and HEAD, which read none. |

The form parser keeps intermediate arrays as populated indices plus their logical length, then emits ordinary compacted arrays. This preserves qs's results and collision ordering without allocating each numeric index's holes. The resource regression parses a valid 166,889-byte form with 1,000 keys, each nested through 32 `[999]` indices, in a child process capped at a 96 MiB heap; every compacted leaf is checked. The upstream qs is used for the smaller collision corpus and differential fuzz, never for that amplifying resource case.

`authorizeAdminRequest` also takes an optional `afterSession` check, run between AuthAdminGuard's post-read checks and `assertOperationAllowed`: the admin-api Worker's read-model freshness gate (`apps/admin-api/src/admin/freshness.ts`). The check may be async. It is awaited, so a rejection refuses the request exactly as the same throw does, never an allow. Nest has no such step, so the golden matrix never sets it.

One deliberate validation-order exception has port-only coverage: JSON with an unknown iconv charset and a compressed body answers 415 before reading the stream (`test/http/body.spec.ts`). The in-process Nest oracle can emit an unhandled decompression error for that combination, so it is excluded from golden parity claims. The F1 activation review must accept this exception along with unsupported compression and charsets before traffic switches.

## URL sanitiser and log lines (P1 item 7)

`src/http/url.ts` re-exports `sanitiseLogUrl` and `redactUrl` from `@gogocash/edge-kit`, the one Workers implementation. The kernel keeps no copy, and `test/http/log-line.spec.ts` pins the identity. The 500 and filter log lines use `redactUrl`, which also redacts a `/bot<id>:<secret>` path segment. The envelope `path` keeps `sanitiseLogUrl`, for Nest's bytes. The admin-api deny line uses `redactUrl`. The edge-kit README has the parity proof.

## Hyperdrive-safe SQL (program §4, A1.9)

Hyperdrive pools database connections, so session state set by one request can reach the next request that reuses the connection. `test/hyperdrive-sql.spec.ts` lints every SQL string a Hyperdrive-bound Worker sends. It covers the literals of every module the Workers' import closure reaches, and the statements the Workers send at run time: the W1 reads, their public twins, the admin session snapshot and the offer lookup.

**Banned:** session `SET` (`SET ROLE`, `SET SESSION AUTHORIZATION`, `SET TIME ZONE`, `SET SCHEMA`, `SET NAMES`, `SET XML OPTION`, `SET name TO`, `SET name =` or `SET name FROM CURRENT`, including a custom name such as `local.user_id`), `UPDATE pg_settings … SET` (its update rule calls `set_config(…, false)`), `RESET` (including `RESET TIME ZONE`), `set_config(…, false)` or any third argument other than the word `true`, advisory locks (`pg_*advisory_*`), `LISTEN`, `UNLISTEN`, `NOTIFY`, `pg_notify`, `PREPARE`, `EXECUTE` (inside a dollar-quoted body, every `EXECUTE` except a `GRANT` or `REVOKE` privilege; elsewhere, a statement that starts with `EXECUTE` and then a string, a dollar-quoted body, or a name followed by `(` or the end of the statement), `DEALLOCATE` and `DISCARD`.

**Allowed:** `SET LOCAL`, `SET TRANSACTION` and `SET CONSTRAINTS` (not followed by `.`), which are transaction-scoped; `SET search_path` in a `CREATE FUNCTION` header or after its body; `UPDATE … SET` and `ON CONFLICT … DO UPDATE SET`; and `set_config(…, true)`.

**Replacements:** `SET LOCAL` inside `BEGIN … COMMIT`; `set_config(name, value, true)`; a row lock or a conditional `UPDATE` for mutual exclusion; Queues for notifications; driver parameters for prepared statements.

**Scope:** the walk starts from the roots in `test/hyperdrive-sql-roots.json` (`apps/admin-api/src`, `apps/customer-api/src` and `packages/workers-kernel/src`). It follows `import`, `export … from` and literal `import()`, resolving relative paths and `@gogocash/*` workspaces. A `.sql`, `.txt` or `.html` import is a Text module that wrangler bundles, so it is linted whole, as one literal. Any other non-source import, except JSON, fails the lint with `cannot lint <specifier>`, because wrangler would bundle a module the lint cannot read. A Hyperdrive-bound Worker whose `main` is outside the roots fails `scripts/cloudflare-config.test.mjs`. A new root also needs its ci.yml packages-filter entry and its pre-push PACKAGES trigger, in the same change.

**Known prose hits:** the rules match a statement's grammar, so UI copy can match too. "Set it to zero" and "Set it from current" match session `SET`, and "Reset password" matches `RESET`. None is in the closure today. The remedies, in order: rephrase the copy; or end the literal's first line with `// hyperdrive-sql: not-sql`, which exempts it. The spec pins the closure's exemptions to none, so each exemption is a reviewed edit to that pin.

**Known limits:** a statement built from non-literal runtime data is outside a static lint (the run-time tests cover the exported statements). An `E'…'` escape string, or a `'` inside a `$$…$$` string that is not a function body, can desynchronise the tokenizer. A function body written in single quotes (`AS '…'`) is one string token, so its statements are not scanned: write function bodies in dollar quotes. A quoted function name such as `"set_config"(…)` is not matched. An `UPDATE pg_settings` inside a `WITH` clause is not matched, because only a statement-leading `UPDATE` is.

## Not yet

- Body parsing outside the ported set. Each answers a 500 with no body text (`BodyNotPortedError`, design D3): `deflate`, `gzip` and `br` request bodies; JSON in utf-16, utf-32 or utf-7; a Content-Length that is not digits, or Transfer-Encoding with Content-Length (Node refuses both before Express); a `raw_body: true` op that is not GET or HEAD, refused when the app is built.
- Firebase ID tokens (Google x509 certificates).
- The Access JWT for the MCP exchange (the gateway's `access-jwt.mjs` covers the control plane).
- Admin passwords: the API uses native `bcrypt`, so `$2y$` hashes compare false there; `bcryptjs` would need that pinned.
- Partner scrypt credentials.
- The rate limiter Durable Object.

Each comes with the first op that needs it. The program names `jose`; this slice uses WebCrypto directly, because exact parity with jsonwebtoken's quirks is easier to prove than an adapter over a library with different rules.
