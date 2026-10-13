# @gogocash/api-contract

The route contract for the Cloudflare gateway ([approved program §5, "Routing files"](../../docs/migration/approved-program.md#s5), stage P2/W0). It answers two questions for every API request:

1. **Which op is this?** `createRouteMatcher(manifest)` resolves a method and pathname to an op with the API's own Express 5 matching rules.
2. **Who serves it?** `resolveOwner(owners, environment, op)` reads `owners.json`.

| File | Role |
| --- | --- |
| `route-manifest.json` | **Generated.** Every API route in Express registration order (the order overlapping paths match in), with its guards, roles, `RateLimitGuard` budget, raw-body flag and maintenance behaviour, plus (v2) its default status, body and query inputs and admin metadata. One route per line. |
| `owners.json` | **Hand-kept.** Which stack (`nest` or `workers`) serves each op, per environment. Today every op is on Nest everywhere. |
| `waves.json` | **Hand-kept, checked against the code.** Which wave (W1–W7) ports each op, or which bucket holds an op no wave ports. |
| `src/manifest.ts` | `parseRouteManifest`: validates an untrusted manifest, v1 or v2. `parseRouteManifestV2` also refuses v1. |
| `src/matcher.ts` | `createRouteMatcher`: Express-equivalent matching. |
| `src/owners.ts` | `parseOwners` and `resolveOwner`. |
| `src/waves.ts` | `parseWaves`, `waveOf`, `flipWaveOf` and `bucketOf`. |

## waves.json: which ops move together

A wave is a transaction cluster. The drift test places each route by its module (`packages/db/ddl/domains.json`) and by the handler rules that name the service calls which write a later wave's tables, while a read stays in its module's wave ([approved program §6](../../docs/migration/approved-program.md#waves); [placement rules](../../docs/migration/waves/README.md#how-a-route-is-placed)). `waves.json` places every route of the manifest in exactly one wave or one bucket, and `owners.json` flips them. W1 is the committed scope. W2–W7 are the proposed scope and wait for each wave's Gate-1 decisions. The rules, the decisions behind each placement and the wave designs are in [docs/migration/waves](../../docs/migration/waves/README.md).

| Wave | Schemas | Ops | What it holds |
| --- | --- | --- | --- |
| W1 | `app_config` | 37 | Market configuration, banners and merchandising. A founder re-scope is pending: market availability to W7, top brands to W5, banners to sub-scope W1b. |
| W2 | `content` | 29 | Legal content, search configuration and Discover, and the stored-media stream. |
| W3 | `engagement`, `spend` | 54 | Support inbox, notifications, campaigns, spend, channel usage and the admin dashboard. |
| W4 | `identity` | 122 | Admin identity, access, consent, OTP, sign-in, the users-row ops and the MyCashback linking routes (constant 403s). |
| W5 | `catalog` | 201 | Offers, brands, affiliate tracking, the policy and category cluster, storefront and commerce, sponsor, saved items, public banner reads. `POST /offer` (510) flips with W7, as a held writer of `offers.extra_point`. |
| W6 | `rewards` | 59 | Built and proven in shadow in W6; `flips_with: "W7"` routes them in W7's switch. |
| W7 | `money_core` | 112 | Withdraw, wallets, conversion admin, referrals, MyCashback, postbacks and fees. |

The buckets hold the 21 ops that no wave ports, each with its reason:
- `retire` (12): deleted instead of ported, in the owning wave's S0.
- `stays-nest-until-W1` (1): `GET /admin/regions`, proposed for W1, waiting for its re-scope.
- `stays-nest-until-P10` (8): Nest's own probes and Railway-bound hooks, served by Nest until P10 retires it.

### Schema (still `gogocash.api-waves.v1`)

The file grew without breaking W1 readers: `domain` and `ops` keep their meaning, and a file with only W1 still parses.
- `waves.<id>.domains` (optional): every schema the wave owns, `domain` first. Absent means `[domain]`.
- `waves.<id>.flips_with` (optional): the later wave whose switch routes this wave's ops. A wave name routes every op (W6 flips with W7). A map from op to a later wave routes only the held ops it names (W5 holds `POST /offer` to W7). `flipWaveOf` resolves it; `waveOf` still names the wave that ports the op.
- `buckets` (optional): `retire` or `stays-nest-until-<W1..W7|P10>`, each mapping an op to its reason, sorted by op. `bucketOf` reads it.
- Unknown keys are refused, so a misspelt key cannot pass silently.

### The drift test

`test/waves.spec.ts` re-derives every wave from the code on each run:
- **Module rule.** A route belongs to the wave of its controller's module: the longest `domains.json` module prefix of the controller file, mapped through `schemas`. The root `admin` entry places no route.
- **Handler rules.** Named controllers, plus handlers that a wave adopts or drops by the service calls in their bodies. For example, the `AdminController` handlers that call money services are W7. On a controller with a module wave a rule moves only writers and names the tables they write (`writes`); the test checks that the latest wave among them, in the draft DDL with `PROPOSED_COLLECTIONS`, is the rule's wave. A read stays in its module's wave (`MODULE_READS` pins the reads that earlier drafts moved, or would have moved, by table). Writers of a money-group field (`HELD_FIELD_WRITERS`) keep their module's wave and flip with the field's wave, and `CROSS_WAVE_READ_TABLES` pins the listed cross-wave reads to later tables.
- **Pending mappings.** `PROPOSED_MODULES` holds the module mappings the wave plans propose and the founder has not decided yet; they place routes only. `PROPOSED_COLLECTIONS` holds the pending collection re-maps; the writer check reads table waves through them. The test fails once `domains.json` or the generated DDL adopts one, so the entry is deleted in that PR.
- **Coverage.** Bucketed ops are subtracted, every route must sit in exactly one wave or bucket, no rule may derive an op into two waves, and every rule must still match a route.

There is no generator: `waves.json` is kept by hand. A new route in a mapped module, a route moved, a module or table re-mapped, or a rule that matches nothing fails the test until `waves.json` and the spec agree. A handler that starts writing a later wave's table is not seen until a handler rule names the call (`docs/migration/waves/README.md`, "Known limits of the drift test").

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
