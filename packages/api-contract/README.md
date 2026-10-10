# @gogocash/api-contract

The route contract for the Cloudflare gateway ([approved program §5, "Routing files"](../../docs/migration/approved-program.md#s5), stage P2/W0). It answers two questions for every API request:

1. **Which op is this?** `createRouteMatcher(manifest)` resolves a method and pathname to an op with the API's own Express 5 matching rules.
2. **Who serves it?** `resolveOwner(owners, environment, op)` reads `owners.json`.

| File | Role |
| --- | --- |
| `route-manifest.json` | **Generated.** Every API route in Express registration order (the order overlapping paths match in), with its guards, roles, `RateLimitGuard` budget, raw-body flag and maintenance behaviour. One route per line. |
| `owners.json` | **Hand-kept.** Which stack (`nest` or `workers`) serves each op, per environment. Today every op is on Nest everywhere. |
| `src/manifest.ts` | `parseRouteManifest`: validates an untrusted manifest. |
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

## Not in v1 yet

The program also lists the DTO, the response statuses, the admin `scope` (AdminScopeService call sites) and a hand-kept `safety.json`. They come with the first op that moves to Workers, when there is a consumer to test them against.
