# @gogocash/api-contract

The route contract for the Cloudflare gateway ([approved program §5, "Routing files"](../../docs/migration/approved-program.md#s5), stage P2/W0). It answers two questions for every API request:

1. **Which op is this?** `createRouteMatcher(manifest)` resolves a method and pathname to an op with the API's own Express 5 matching rules.
2. **Who serves it?** `resolveOwner(owners, environment, op)` reads `owners.json`.

| File | Role |
| --- | --- |
| `route-manifest.json` | **Generated.** Every API route in Express registration order (the order overlapping paths match in), with its guards, roles, `RateLimitGuard` budget, raw-body flag and maintenance behaviour, plus (v2) its default status, body and query inputs and admin metadata. One route per line. |
| `owners.json` | **Hand-kept.** Which stack (`nest` or `workers`) serves each op, per environment. Today every op is on Nest everywhere. |
| `src/manifest.ts` | `parseRouteManifest`: validates an untrusted manifest, v1 or v2. `parseRouteManifestV2` also refuses v1. |
| `src/matcher.ts` | `createRouteMatcher`: Express-equivalent matching. |
| `src/owners.ts` | `parseOwners` and `resolveOwner`. |

## waves.json: which ops move together

A wave is a transaction cluster, decided by the Postgres domain of the tables it writes (`packages/db/ddl/domains.json`), never by module alone ([approved program §6](../../docs/migration/approved-program.md#waves)). `waves.json` lists each wave's ops, and `owners.json` flips them.

**W1 (`app_config`): 37 ops.**
- The routes of the nine modules `domains.json` maps to `app_config`: market availability, countries, app-open popup, auth-provider availability, app chrome, home layout, flash sale, floating widget, admin scope.
- The ten `AdminController` routes that write the W1 banner and merchandising tables: top brands, landing rails, home, page and all-brand banners.

`test/waves.spec.ts` re-derives W1 from that source on every run. A new route in a W1 module, or a banner handler, fails the test until `waves.json` is updated. Later waves are added as each one is scoped.

## Regenerating the manifest

```bash
npm run audit:route-manifest -w gogocash-api
```

The generator boots the API in Nest preview mode and reads the registration order straight from Express's router stack, so it does not infer the order. `apps/api/src/audit/api-route-inventory.spec.ts` fails when the committed file differs from the code, so a route change has to ship with its manifest change.

## Matching rules (Express 5: router 2.x, path-to-regexp 8)

- Routes are tried in registration order, and the first match wins.
- Literal segments compare case-insensitively against the raw, percent-encoded path.
- A `{param}` matches one non-empty segment. Its value is percent-decoded.
- The path is checked before the method. If a matching path carries an undecodable parameter, Express answers 400, and no later route can match (`kind: "bad-request"`).
- One trailing slash is optional; two are not. The root route matches `/` and `//`.
- HEAD falls back to the first matching GET route. Unmatched requests are `kind: "none"` (Express's 404).

`test/express-equivalence.spec.ts` is the proof. It builds a real Express 5 app from the committed manifest and replays a corpus through both the app and the matcher: every route, upper-case, trailing slashes, extra segments, wrong methods, HEAD and malformed encodings. The answers must be identical. Four deliberate matcher bugs (case-sensitive, reversed order, skipping decode errors, no HEAD fallback) each fail it.

## owners.json rules

- Each environment has a `default` owner, plus `ops` overrides keyed by op (`"METHOD /path"`).
- An unknown op, an unknown owner, or an override that repeats the default is refused.
- **Staging is the Nest-only verification lane.** It must keep every op on Nest until the production cutover, because production still runs that code.
- **Which Worker serves a `workers` op** is one rule, `workerFor` in `src/owner-workers.ts`, and `owners.json` never names a Worker:
  - `admin-api` for an op guarded by `AuthAdminGuard`, the only Worker that holds `JWT_ADMIN_SECRET`;
  - `customer-api` for a `public` or `authenticated` op with no ingress guard;
  - no Worker for a raw-body op, an `internal` or `partner-scoped` op, or an op guarded by an ingress guard (`PostbackTokenGuard`, `PartnerCredentialGuard`, `ApiKeyGuard`). Those belong to gogocash-ingress, which is not built, so such an op must stay on `nest`.
- **Each Worker proves it serves what `owners.json` gives it.** `apps/admin-api/test/routes.spec.ts` and `apps/customer-api/test/owners.spec.ts` replay the committed file and a synthetic one: every op routed to a Worker must be one it answers.

## Manifest v2: what a Workers port reproduces

Schema `gogocash.api-route-manifest.v2` adds four fields to every row. Every v1 field keeps its name and meaning, so the gateway and every v1 reader parse v2 unchanged, and `parseRouteManifest` still accepts a v1 file. All four are read from Nest's own metadata on the booted app, never from the source text.

| Field | What it records | Read from |
| --- | --- | --- |
| `default_status` | The status Nest sets before the handler runs: `@HttpCode`, else 201 for POST and 200 otherwise. | `__httpCode__` on the handler, as `RouterExecutionContext` reads it. |
| `body`, `query` | Each `@Body()` / `@Query()` parameter in parameter order: its `key` (`@Query('market')`) or null for the whole object, its design `type` (the DTO class name, or a built-in such as `String`), and the `pipes` declared on it. A `ValidationPipe` instance carries its effective options; a pipe class (`ParseIntPipe`) carries `null`. Nest runs these after the global `ValidationPipe` (`common/validation-pipe.options.ts`). | `__routeArguments__` plus `design:paramtypes`. |
| `admin` | Null unless `AuthAdminGuard` guards the route. Otherwise `permissions` (`@RequirePermission`), `mcp_read` / `mcp_write` (`@AdminMcpRead` / `@AdminMcpWrite`), `read_operation` / `write_operation` (`@AdminReadOperation` / `@AdminWriteOperation`), `native_write_capability`, `money_approval` (`@MoneyApproval`) and `role_service`. | `Reflector.getAllAndOverride` over handler then class, the way both guards read it. |
| `admin.role_service` | Whether Nest injected `AdminRoleService` into the `RolesGuard` this route runs. With it, a custom role's permissions come from `admin_roles`; without it only the built-in catalog applies, so a custom role never passes on permission. Null without `RolesGuard`. | The `RolesGuard` injectable in the controller's host module, whose constructor dependencies Nest resolves even in preview mode. |

The generator fails closed on what it cannot carry: `@UsePipes`, pipes on any parameter other than body and query, a parameter schema, an unknown pipe instance, a custom `exceptionFactory`, `@Redirect`, `@Render` and `@Sse`. The API declares none of them today.

It does not record `@UseInterceptors`, `@UploadedFile` / `@UploadedFiles`, `@Res()` or `@Header()`, and it does not refuse them. A route that uses them is recorded without them. The W1 upload routes use `@UseInterceptors` (multer), so a Worker port of one of them must add that handling by hand.

`parseRouteManifestV2` also re-checks the generator's role, guard and maintenance rules on every v2 row: `roles` only on a `role-gated` route guarded by `AuthAdminGuard` and `RolesGuard`, roles from the API vocabulary and unique, a `role-gated` route always named a role, an `AuthAdminGuard` route that is not public always has one, `RolesGuard` only with `AuthAdminGuard`, only the guard names the generator records (`ROUTE_GUARD_NAMES`, pinned to its table by `test/contract.spec.ts`), no write recorded as `allow` in maintenance, and no blank permission.

`apps/api/src/audit/api-route-inventory.spec.ts` is the drift test: changing any of these decorators fails it until the manifest is regenerated. It also pins the admin facts of every role-gated W1 op.

## Not in v2 yet

The program also lists the admin `scope` (AdminScopeService call sites) and a hand-kept `safety.json`. They come with the first op that needs them, when there is a consumer to test them against.
