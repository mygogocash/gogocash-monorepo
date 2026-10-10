# Admin authorization golden matrix

`admin-authz-matrix.json` records how Nest's admin guards answer the 30 role-gated W1 ops (migration S1; W1 admin-api plan, "Auth & authorization" and "Op groups"). The Workers admin pipeline replays every case and must give the same answer: the same status, body and headers on a refusal, and the same `request.user` on an allow.

Nobody writes the expectations by hand. `apps/api/src/admin/admin-authz-matrix.ts` runs each case through Nest's real code:

- the global `MaintenanceGuard`, read from `AppModule`'s `APP_GUARD` provider;
- the route's own `AuthAdminGuard` and `RolesGuard` chain, from the controller's and handler's `@UseGuards` metadata, in Nest's order (global, then class, then method), run by Nest's `GuardsConsumer`;
- the real `Reflector`, over the real controller classes and handler methods, so every decorator is the real one;
- on a refusal, Nest's `ExceptionsHandler` with the real `SanitisedExceptionFilter`.

Only I/O is stubbed: the raw-driver `useradmins.findOne` in `AuthAdminGuard`, the `admin_roles` read behind `AdminRoleService`, `process.env` and the clock. The `admin_roles` filter is still cast by mongoose itself (`Query#cast` over the real `AdminRoleRecord` schema, on a model that never connects), so `roleId` is trimmed and a value mongoose cannot cast rejects the read, as in production. A stub that meets input it does not model fails the run instead of being recorded as a refusal. So does a guard that touches a request header other than `Authorization`: reading it, testing for it (`in`, `hasOwnProperty`) or listing the headers (`Object.keys`) stops the run, since a real request always carries headers such as `host`. Guard dependencies are resolved from the module graph with Nest's own lookup rules (`Injector.lookupComponentInImports`). So `RolesGuard` gets `AdminRoleService` exactly where the controller's module can see it, and a module that stops importing `AdminRoleModule` changes the matrix.

## Regenerate and check

```bash
npm run audit:admin-authz-matrix -w gogocash-api      # rewrites admin-authz-matrix.json
cd apps/api && NODE_OPTIONS=--experimental-vm-modules npx jest src/admin/admin-authz-matrix.golden.spec.ts
```

The golden spec regenerates the matrix in memory and fails if the committed file differs. A guard, decorator or module-wiring change therefore cannot ship without this file changing too. The spec proves it on itself: it raises `GET /admin/home-layout` from `@Roles('viewer')` to `@Roles('superadmin')` in memory and requires the regenerated matrix to differ from this file on that op's cases, and on no others. Both commands run offline. `AppModule` is loaded only for its metadata: no provider is instantiated and nothing connects.

## Shape (`gogocash.admin-authz-matrix.v1`)

The file holds one case per line, so a diff names the case that changed.

| Field | Meaning |
| --- | --- |
| `id` | `<op>\|<channel>\|[token=…]\|role=…\|[claim=…]\|row=…\|env=…`. It is stable, unique and human-readable. `channel` is `none` when the header carries no usable channel. |
| `op` | `method`, `path` (the manifest template) and `index` (the `route-manifest.json` `registration_index`). |
| `request` | `method` and the literal `authorization` header, or `null` when the header is absent. |
| `env` | Only the keys that are set. The matrix sets no other variable the guards read. |
| `db.useradmin` | `"missing"`, `"read-error"` (the read rejects), or the row. Lookup is by `_id`, with the guard's inclusion projection; `_id` is always returned. |
| `db.adminRoles` | The `admin_roles` rows, or `"read-error"` (the read rejects). `findOne({ roleId, system: false })` returns the first row equal on both fields. |
| `expect` | Either `{ outcome: "deny", status, body, headers }` or `{ outcome: "allow", user }`. |

On a deny:
- `body` is the filter's JSON with `timestamp` removed. Key order is kept.
- `headers` holds only what a guard set, with lowercase names. Today that is `retry-after`.

On an allow:
- `user` is `request.user` after the last guard, passed through `JSON.parse(JSON.stringify(...))`. A field that is `undefined`, such as a row with no `scope`, is therefore absent.

### Fixed harness values

| Value | |
| --- | --- |
| Signing secret | `test-admin-secret-do-not-use` (public; it signs nothing else) |
| Clock | `NOW = 1790000000` s. The harness pins `Date.now`, which jsonwebtoken reads. |
| Token times | `iat = NOW - 60`; `exp = iat + 900` (`ADMIN_ACCESS_TTL`) unless the case overrides it |
| Token header | `{"alg":"HS256","typ":"JWT"}`, HMAC over `base64url(header).base64url(payload)`, unpadded base64url |
| Claim order | `sub, typ, session_channel, email, username, [role], session_version, [session_generation], [extra], iat, exp`. This is the order `AdminSessionService.issueTokens` signs in. |
| Admin row | `_id 64f0c0ffee0000000000a001`, `matrix-admin@example.test`, `matrix-admin`, `session_version 0` |
| Other admin | `64f0c0ffee0000000000a002` (a valid id with no row) |
| Generations | native `native-gen-1`, MCP `mcp-gen-1` |
| Custom role | `matrix_custom_role` (one case stores it as `" matrix_custom_role "`) |
| Request URL | **the manifest `op.path` template, verbatim**, so a refusal's `body.path` equals `op.path`. No query string is sent, so `sanitiseLogUrl` redaction is not exercised here. |

## Dimension plan

Every op gets the same 186 planned inputs, and each of the 13 GET ops gets 3 more for HEAD (189). The guards decide each outcome; the plan only chooses inputs. Reads and writes get identical variants, so a read under "native writes on" proves that the flag leaves reads alone. Exact duplicate inputs are dropped; none occur today. The file holds 30 × 186 + 13 × 3 = 5,619 cases (about 6.1 MB): 1,469 allow and 4,150 deny.

| Group | Per op | Inputs |
| --- | --- | --- |
| Web roles | 20 | Every built-in API name (`viewer`, `support`, `approver`, `superadmin`). Every UI name (`super_admin`, `admin`, `editor`, `accountant`). A missing role (absent, `null`), an empty-string role, and unknown ids (`ghost-role`, `Superadmin`, `constructor`, `__proto__`). The custom role with the op's `@RequirePermission` list in `admin_roles` (with every W1 permission when the op declares none), with an unrelated permission only, with no `admin_roles` row, stored with a padded id (`" matrix_custom_role "`), which mongoose's trimmed `roleId` cast still finds, and with `admin_roles` unreadable (the lookup rejects: 500 on the 14 ops that look it up, 403 on the rest). |
| Permissions claim | 10 | A signed `permissions` claim. Issued tokens never carry one, but the guard honours it. Cases: a claim that lacks the permission against a row that holds it; a claim that holds it against a row that lacks it; an unknown role with the claim; `__proto__` with the claim; a built-in `viewer` with the claim; `[]`; `[1, null]`; a string instead of an array; a claim that mixes the held permissions with a number (the strings count); and `superadmin` with an unrelated claim. |
| Stale role claim | 2 | The token says `superadmin` and the row says `viewer`, then the reverse. The database role wins. |
| Header and token shape | 21 | The header is absent, `Basic …`, lowercase `bearer`, `Bearer` with no space, `Bearer ` with an empty token, or has a double space. The token is malformed, has three garbage segments, a bad signature or `alg: none`, or is a valid HS384 or HS512 token. Its `exp` is past, equal to `NOW`, or absent, or its `nbf` is in the future. `typ` is absent or `admin_refresh`. `session_channel` is absent, unknown or `WEB`. |
| Subject | 11 | `sub` is not an ObjectId, absent, a number, 12 characters, or 23 hex characters. It is the admin id in uppercase hex, or padded with spaces. It is another valid id that has no row. It is an array or an object that stringifies to the id (an array passes, as `String(sub)`), or an object that does not. An invalid id with a failing row read is still 401: the id is checked first. |
| Row state | 2 | The row is missing, or the read fails. |
| `session_version` | 11 | Token and row values: absent/absent, `0`/absent, absent/`0`, `3`/`3`, `2`/`3`, `3`/`2`, absent/`1`, `"3"`/`3`, `1.5`/`1.5`, `-1`/`-1`, `null`/`0`. |
| Scope pass-through | 5 | `superadmin` rows with scope `hq`, `country[TH]`, `region[sea]`, `{}` and an unknown kind. The guards pass `scope` through to `request.user`; checking it is the handler's job. |
| Native channel | 53 | Session off; flag without a generation; `TRUE`; `1`; a padded generation; a generation outside the allowed pattern; a token generation that mismatches or is absent, is a number, or is an array of the generation. With the session on: writes off, writes on, writes `TRUE`, every capability listed, an unrelated capability listed, and capabilities listed with writes off. Each of these runs against `superadmin`, `support`, `viewer`, a missing role, `ghost-role` and the custom role that holds the permission. Ordering cases: session off with a failing read, and, with the session on, a missing row, a failing read and a `session_version` mismatch. |
| MCP channel | 35 | The same session and generation variants, including the number and array generations. Writes off, `true` and `True`, each against the same six roles. The same ordering cases. |
| HEAD | 3 (GET ops only) | Express sends HEAD to a GET handler, so the guards see `HEAD`. Each GET op gets HEAD with a valid `superadmin` token, with no token (401), and with maintenance on (allowed, as a read). |
| Maintenance | 16 | `MAINTENANCE_MODE_ENABLED=1` with retry-after unset, `120`, `3600`, `999999`, `0`, `07`, `abc` and `""`. The flag set to `true` and to `0` (both off). With maintenance on: no token, a bad signature, a `viewer`, a failing read, a native token and an MCP token with MCP writes on. |

Channel and environment groups use a representative role subset. Every role runs on every op on the web channel.

## Per-op facts, from the decorators (informational; the JSON is authoritative)

| Op | idx | Min role | `@RequirePermission` | MCP read | MCP write | Native capability | `AdminRoleService` injected |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET /admin/market-availability | 76 | viewer | – | yes | – | – | n/a |
| PATCH /admin/market-availability | 77 | superadmin | – | – | – | market.availability | n/a |
| GET /admin/countries | 78 | viewer | – | – | – | – | n/a |
| POST /admin/countries | 79 | superadmin | – | – | – | market.country_create | n/a |
| GET /admin/app-open-popups | 279 | viewer | – | – | – | – | n/a |
| PUT /admin/app-open-popups | 280 | support | banner:manage | – | – | – | yes |
| POST /admin/app-open-popups/media | 281 | support | banner:manage | – | – | – | yes |
| GET /admin/auth-provider-availability | 282 | viewer | – | – | – | – | n/a |
| PATCH /admin/auth-provider-availability | 283 | superadmin | – | – | – | auth.provider_availability | n/a |
| GET /admin/app-chrome | 285 | viewer | – | – | – | – | n/a |
| PATCH /admin/app-chrome | 286 | superadmin | – | – | – | market.app_chrome | n/a |
| GET /admin/home-layout | 288 | viewer | – | – | – | – | n/a |
| PUT /admin/home-layout | 289 | superadmin | – | – | – | market.home_layout | n/a |
| GET /admin/top-brands | 305 | viewer | – | – | – | – | n/a |
| PUT /admin/top-brands | 306 | approver | brands:manage | – | yes | – | yes |
| GET /admin/landing-rails | 307 | viewer | – | – | – | – | n/a |
| PUT /admin/landing-rails | 308 | approver | brands:manage | – | – | – | yes |
| POST /admin/banner-home | 332 | support | banner:manage | – | – | – | yes |
| GET /admin/banner-home | 333 | viewer | – | yes | – | – | n/a |
| POST /admin/banner-specific-page/{target} | 334 | support | banner:manage | – | – | – | yes |
| GET /admin/banner-specific-page/{target} | 335 | viewer | – | – | – | – | n/a |
| POST /admin/banner-all-brand-page | 336 | support | banner:manage | – | – | – | yes |
| GET /admin/banner-all-brand-page | 337 | viewer | – | – | – | – | n/a |
| GET /admin/flash-sales | 583 | viewer | banner:view | – | – | – | yes |
| POST /admin/flash-sales | 584 | support | banner:manage | – | – | – | yes |
| PUT /admin/flash-sales/{id} | 585 | support | banner:manage | – | – | – | yes |
| DELETE /admin/flash-sales/{id} | 586 | support | banner:manage | – | – | – | yes |
| POST /admin/floating-widget/media | 588 | support | banner:manage | – | – | – | yes |
| GET /admin/floating-widget/{market} | 589 | viewer | banner:view | – | – | – | yes |
| PUT /admin/floating-widget/{market} | 590 | support | banner:manage | – | – | – | yes |

"n/a" means the op declares no `@RequirePermission`, so `RolesGuard` refuses a role that fails rank before it would consult `AdminRoleService`.

## Behaviour a port must keep (all recorded in the JSON)

- **Maintenance runs first.** A write with no token, or with a bad signature, gets 503 `MAINTENANCE` and `Retry-After`, never 401.
  - `Retry-After` is `300` unless the value matches `^[1-9]\d*$`, so `0`, `07`, `abc` and `""` all give 300.
  - Values are capped at 3600.
  - The mode is on only when the flag is exactly `1`.
- **Order of checks after maintenance.** The channel session check runs before the row read. A refused native or MCP session therefore beats a failing read: 401, not 503. The operation checks (MCP allowlist, native and MCP writes) run after the row and `session_version` checks, so a missing row beats them: 401, not 403.
- **jsonwebtoken defaults.**
  - HS256, HS384 and HS512 are all accepted.
  - A token with no `exp` is accepted.
  - `exp == NOW` is expired.
  - `nbf` in the future is refused.
  - `alg: none` is refused.
  - Every verification failure, including an empty token after `Bearer `, gives the same "expired" 401.
- **The header prefix is case-sensitive.** `bearer …` and a bare `Bearer` give `token not found`. A double space fails verification instead.
- **`sub` normalisation.** The subject is trimmed and accepts uppercase hex, and `user.sub` is the lowercase id from the row. A 12-character string is not a valid id here.
- **`session_version`.**
  - The token value defaults to 0 when it is absent or `null`, and so does the row's.
  - The values must be equal, and the token's must be a safe non-negative integer.
  - A string `"3"`, `1.5` or `-1` is refused.
- **Session flags.**
  - A flag is on only when it is exactly `true`.
  - The generation is trimmed: a padded value matches, while a value outside `^[A-Za-z0-9._:-]{1,64}$` disables the session.
- **Native writes are refused** even with writes on and the capability listed, because `ADMIN_NATIVE_WRITE_APPROVALS` is empty.
- **Role ranking.**
  - A missing or `null` role ranks as `viewer`.
  - An empty-string role, an unknown id, a wrong-case name, and `constructor` or `__proto__` all rank below `viewer`.
  - The empty string is also treated as built-in, so no permission path can lift it.
- **A `permissions` claim replaces the `admin_roles` lookup** for non-built-in roles, but only when it is a non-empty array with at least one string. It never lifts a built-in role.
- **Without `AdminRoleService`** in the module, a custom role is refused on every op of that module.
- **`admin_roles` lookups are cast by mongoose.** `roleId` is a trimmed string path, so a custom role stored with surrounding spaces still finds its row. A role named `__proto__` looks up `Object.prototype`, which mongoose cannot cast: on a `@RequirePermission` route that reads `admin_roles`, Nest answers 500 `Internal server error`, not 403.
- **An unreadable `admin_roles`** rejects the custom role's lookup. Nest answers 500 `Internal server error` on the 14 ops that declare `@RequirePermission`, and 403 on the other 16, which refuse the role by rank before any lookup.

## Not covered here

- Express-level behaviour before the guards: body-parser 400 and 413, helmet, CORS and ETag. OPTIONS is not planned because no route in the route manifest registers one, so no guard runs for an OPTIONS request. The CORS middleware (`app.enableCors()`, `main.ts`) answers an OPTIONS request from an allowed origin, or with no Origin header, before routing. From any other origin it calls `next()` (cors 2.8.6, when the origin callback returns false), so the request reaches routing, where no W1 route matches it. HEAD is planned on GET ops (Dimension plan).
- Query-string redaction in `path`.
- Handler-level scope checks.
- The Worker-only freshness gate (a stale bridge).

Those need their own fixtures.
