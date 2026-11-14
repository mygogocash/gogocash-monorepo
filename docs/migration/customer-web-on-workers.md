# Customer web on Cloudflare Workers: sizing

**Status:** a sizing document. It changes no code and approves no build.
**Source:** the Plan on #2137 (call 2, answered "2 Yes" on 14 Nov 2026) and
ticket #6352. Read at main `7655d268a`.

**Order (the founder's answer of 14 Nov 2026):** #4020 first finishes its
static pages on nginx, through its production switch at slice 7. The Workers
build starts only after that switch. So this document sizes the site as #4020
leaves it, not as it is today.

## 1. What nginx does today

The customer web is an Expo web export served by nginx from
`apps/app/nginx.conf.template` (548 lines), built by
`apps/app/Dockerfile.web.railway`. Every behaviour below must still hold on
Workers. Each has a pass condition and a way to test it.

### 1.1 Proxies (seven routes, three services on four hosts)

| Route | Upstream | What nginx adds or removes | Pass condition on Workers |
| --- | --- | --- | --- |
| `/__/auth/` (`:275`) | The sign-in helper host (`FIREBASE_HELPER_HOST`) | Sets `Host`, forwards the client address, `Cache-Control: no-store`, `X-Content-Type-Options`, `Strict-Transport-Security` (`:281-283`), its own `frame-ancestors` policy (`:295`) | Sign-in on Safari completes through the same origin. The frame policy still names Telegram and LINE. |
| `/ingest/static/` (`:310`) | `us-assets.i.posthog.com/static/` | Rate limit 10 a second with a burst of 40 (`:12`, `:311`), clears `Cookie` and `Referer`, 1 MB body cap | Assets load; a burst above the limit is refused; no cookie reaches PostHog. |
| `/ingest/` (`:322`) | `us.i.posthog.com/` | The same limit, clears and cap | Events arrive; the limit, the cleared headers and the cap hold. |
| `/q/` (`:353`) | The share API, `/share/q/` | Sets `Host`, forwards the client address, clears `Cookie` and `CF-Connecting-IP` | A quest share link opens, with its `ref` kept. |
| `/s/` (`:363`) | The share API, `/share/s/` | The same | A shop share link opens. |
| `/i/` (`:373`) | The share API, `/share/i/` | The same | An invite link opens. |
| `/share/og/` (`:383`) | The share API, `/share/og/` | The same | The preview image loads. |

Three points cover all seven:

- **What nginx does with the client address today.** It adds the visitor's
  address to `X-Forwarded-For` on every proxy. On the four share routes it
  also clears `CF-Connecting-IP`, because the API's own Cloudflare edge refuses
  a request that still carries it (Error 1000; the production share links
  failed this way on 18 Oct 2026, `:345-350`). The side effect is that all
  share traffic lands in one of the API's share rate-limit buckets today.
- **What the Worker must settle.** The API trusts a client address only from a
  request that presents its edge secret (`CF_EDGE_SECRET`,
  `apps/api/src/auth/client-ip.ts:54`). Whether the Worker's requests to the
  API present it, and which address the API then sees, is a design decision of
  Part 2. The pass condition is: the share routes answer, with no Error 1000,
  and the document for Part 2 states which rate-limit bucket share traffic
  lands in. Keeping today's single bucket is acceptable; making it worse is
  not.
- **Logs.** The Worker proxies personal data in transit, so where its logs are
  stored is set and verified before the switch.

### 1.2 Exact files that must be a plain 404 when missing

nginx answers these from the file or with its own 404, never with the app's
page: `/site.webmanifest`, `/ads.txt`, `/app-ads.txt`, `/sitemap.md`,
`/skills.md`, `/auth.md`, `/llms.txt`, `/robots.txt`, `/rss.xml`,
`/sitemap.xml`, `/sw.js`, `/favicon.ico` (`:59-175`),
`/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association`,
`/.well-known/api-catalog`, everything under `/.well-known/agent-skills/` and
any other path under `/.well-known/` (`:181-240`).

Pass condition: each present file answers 200 with its content type and
`Cache-Control: no-cache` (the favicon: `public`); each missing one answers a
404 that is not HTML. The Apple and Android app-link files are served with no
redirect.

### 1.3 Content negotiation

| Behaviour | Where | Pass condition on Workers |
| --- | --- | --- |
| A markdown twin when the client asks for `text/markdown` | `:18-32`, `:460-469`, `:525-531` | The same page answers the `_md/` file for `Accept: text/markdown`, with `Vary: Accept`. |
| A Brotli twin of each JavaScript bundle | `:34-44`, `:421-437` | `Accept-Encoding: br` gets the `.br` file with `Content-Encoding: br` and `Vary: Accept-Encoding`; other clients get the plain file. |
| gzip for text types | `:244-246`, `:442-454` | Text and fonts are compressed for clients that accept it. |

### 1.4 Redirects

- `/privacy-policy` to `/privacy-notice`, `/term-of-use` and `/terms` to
  `/terms-of-service`, each a 301 (`:397-408`).
- The old host `beta.gogocash.co` answers 308 to `app.gogocash.co`, with the
  path kept (`:543-547`).

Pass condition: the same status and `Location` for each.

### 1.5 Headers

- On pages (`location /`, `:472-534`): `Cache-Control: no-cache`, the content
  security policy with its pinned script hashes (`:514`),
  `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`,
  the `Link` header for agents (`:522`) and `Vary: Accept`.
- On `/_expo/` and `/assets/` (`:249-266`): `Cache-Control: public, immutable`.
- Source maps: any path ending in `.map` answers 404 (`:415-416`).

Pass condition: the content security policy tests pass against the Worker's
responses, and a `.map` path answers 404 under every prefix.

### 1.6 Fallbacks

Today: `try_files $uri $uri/ $uri.html /index.html` (`:534`), so every unknown
path answers the home page.

After #4020 the fallback is `apps/app/nginx.static-routes.conf` (merged in
#6336). Its cases are in `apps/app/scripts/check-static-routes.mjs:59-128` and
they become pass conditions for the Worker, one by one:

| Case | Expected |
| --- | --- |
| A rendered page: `/`, `/shops`, `/spend`, `/wallet`, `/category`, `/legal` | 200 with its own file |
| A trailing slash: `/shops/`, `/spend/`, `/category/`, with a query kept | 301 to the path without the slash |
| `//evil.example/` | 301 to `/evil.example`, never a protocol-relative `Location` |
| A backslash or an encoded `?` in the path | 404 with the not-found page |
| `/faqs/` and `/` with `Accept: text/markdown` | 200 with the markdown twin, before any redirect |
| An unknown path, a route-group path such as `/(tabs)/shops`, `/dev/...` | 404 with the not-found page |
| An id the build rendered: `/shop/known`, `/category/Beauty`, `/legal/terms-of-service` | 200 with its own page |
| An id it did not render, under `/shop/`, `/quest/`, `/gototrack/merchant/`, `/go/`, `/catalog/product/`, `/compare/`, `/category/`, `/legal/` | 200 with the shell |
| A name with a space, an ampersand or a dot under `/category/`, `/legal/`, `/catalog/product/` | 200 with the shell |
| A path ending in `.map` under those prefixes, in any letter case | 404 |
| Two path parts where one is expected (`/go/a/b`, `/category/a/b`), or an encoded slash or `..` in the id | 404 with the not-found page |
| A made-up code with a dot: `/go/a.b` | 404 with the not-found page |
| A look-alike prefix: `/goal/x`, `/shopping/x` | 404 with the not-found page |
| A prefix in another case: `/Shop/<id>`, `/Category/Beauty` | 404 with the not-found page |
| An id with a trailing slash: `/shop/<id>/` | 301 to `/shop/<id>` |
| An encoded CR and LF in the path | 301 with the encoding kept, so no header is injected |
| `/%5Cgogocash.co@evil.example/` | 404 with the not-found page |
| `/shop/1.map` | A plain 404: the source-map rule answers first |
| A missing `/ads.txt` | A plain 404, not the not-found page |

The list of record is the `CASES` array of the script. If a case is added
there, it is a pass condition here too.

## 2. What each slice of #4020 becomes on Workers

| #4020 slice | What it changes on nginx | On Workers |
| --- | --- | --- |
| 0 (merged) | The `EXPO_WEB_OUTPUT` switch and the root document | Nothing to port. The Worker serves whichever export it is given. |
| 1 | A first render that is safe to hydrate | Nothing nginx serves changes. Nothing to port. |
| 2 | A head per route and the public route list | Nothing nginx serves changes. Nothing to port. |
| 3 Part 1 (merged, #6336) | The routing snippet and its cases | The cases of section 1.6. The routing is written again for Workers; how is open question 2. |
| 3 Part 2 | `_shell.html`, the not-found page, private routes swapped onto the shell | Files in the export. Nothing to port. |
| 4 | A per-file script-hash map for the content security policy, as an nginx `map`. Also short category links, with redirects from the old ones. | The same hashes must reach the same files, and the same redirects must answer. How is open question 3. This is the hardest piece. |
| 5 | More text in the pages | Nothing nginx serves changes. Nothing to port. |
| 6 | Web-only code kept out of the phone apps | Nothing nginx serves changes. Nothing to port. |
| 7 | The Dockerfile argument and the switch on Railway | Replaced by the Worker's build and deploy. |
| 8 | Removes the single-page stamping scripts | Nothing to port. |

## 3. The build

- `apps/app/Dockerfile.web.railway` declares 43 build arguments (45 in
  `Dockerfile.web.depot`). Railway passes only declared arguments. A Workers
  build needs the same values from its own build environment, by name.
- The build manifest `env-manifest.json` is written by
  `apps/app/scripts/webEnvManifest.mjs` and read by the deploy gate, the
  staging smoke test, the preview end-to-end run and `promote:status`. It
  stays in the export and the Worker serves it as a file.
- The export is a directory of files. The plan is to serve it as Workers
  static assets; Part 1 confirms the limits (file count, file size, headers
  per file) against Cloudflare's current documentation. The repo has one
  Workers configuration to copy the conventions from:
  `packages/admin-mcp/wrangler.jsonc`.
- nginx fills `PORT`, `FIREBASE_HELPER_HOST` and `SHARE_API_HOST` when the
  container starts. The two host names need an equivalent setting on the
  Worker, per environment; Part 1 names it.

## 4. The deploy gate

The gate proves which build is live in three places. Each needs a
replacement, and two of the three changes sit under `.depot/`, which is the
founder's merge.

| Check today | Where | Replacement |
| --- | --- | --- |
| The preview image digest | `.depot/workflows/pre-deploy-verify.yml` | An identity of the deployed Worker build that the gate can read. Which one is settled in Part 7 from Cloudflare's documentation. A `.depot` change. |
| The build manifest's commit | `.depot/workflows/pre-deploy-verify.yml` | Unchanged: the same file, served by the Worker. |
| "Served by Railway" | `scripts/railway-lane-check.mjs:66-82` | "Served by the expected Worker version". Not locked, but it is the check that caught the frozen preview of 16 Oct 2026. |

The third check exists because a leftover Cloudflare Worker route once kept
serving a frozen build of preview. After the move a Worker is the intended
origin, so the check must tell the intended Worker and version from any other
one. It is replaced, not removed.

## 5. The tests that read the template

Twenty-two files name `nginx.conf.template`: 16 under
`apps/app/src/__tests__` and 6 under `scripts/`. Each assertion moves to the
Worker's configuration or to a response check.

| File | What it pins | Becomes |
| --- | --- | --- |
| `apps/app/src/__tests__/web-csp.test.ts` | The content security policy and its script hashes | The same policy in the Worker's headers |
| `web-static-routes.test.ts`, `web-static-route-ids.test.ts`, `web-static-output.test.ts`, `web-route-html.test.ts` | The static routing and its output | The cases of section 1.6 against the Worker |
| `web-brotli-twins.test.ts` | The Brotli twin rule | The same rule in the Worker |
| `web-agent-resources-delivery.test.ts` | The markdown twins and agent files | The same, against the Worker |
| `share-smart-link-proxy.test.ts` | The four share routes | The Worker's proxy table |
| `posthog-heatmaps.test.ts`, `posthog-native-config.test.ts` | The two PostHog routes | The Worker's proxy table |
| `ads-txt.test.ts`, `store-launch-config-contract.test.ts`, `push-clients.test.ts`, `producthunt-badge.test.ts` | Exact files and their headers | The same, against the Worker |
| `canonical-web-origin.test.ts`, `customer-term-of-use-parity.test.ts` | The redirects and the canonical host | The Worker's redirect table |
| `scripts/ci-workflows.test.mjs` | Pinned text of the workflows | Updated with the `.depot` change |
| `scripts/perf-budgets.mjs`, `scripts/perf-budgets.test.mjs` | Compression assumptions | Checked against the Worker's responses |
| `scripts/posthog-web-sourcemaps.test.mjs`, `scripts/probe-public-sourcemaps.test.mjs` | Source maps are not public | The `.map` rule in the Worker |
| `scripts/ci/areas.json` | Not a test: it lists the template among the files that trigger the app's CI area | The Worker's files are added to the same area |

## 6. Rollback

- Today: a Railway redeploy of a recorded image
  (`docs/depot-railway-image-cutover.md`).
- After the move: point the DNS record back at the Railway target recorded
  before the switch. Railway keeps the web service until the founder says
  otherwise.
- The rollback is timed on preview before the production switch, and the
  measured time is written down.

## 7. Cloudflare products and cost

- Workers static assets, and one Worker for the seven proxies, the headers,
  the redirects and the fallbacks.
- A deploy credential for CI, scoped to this Worker. It waits for the #3663
  credential reset.
- Cost, from the Plan on #2137: 0 to 5 USD a month (Workers Paid). Not
  measured. Whether the PostHog rate limit needs a paid feature is open.

## 8. Estimate

| Part | What | Size |
| --- | --- | --- |
| 1 | Worker skeleton, static assets and the exact-file rules on preview | M |
| 2 | The seven proxies with their header rules and the rate limit | M |
| 3 | Routing and fallbacks: the cases of section 1.6 pass against the Worker | M |
| 4 | Headers: the content security policy with the per-file hashes, and the rest | M to L |
| 5 | Content negotiation: the markdown and Brotli twins | S to M |
| 6 | The build: the 43 values, the manifest, the CI deploy | M |
| 7 | The deploy gate: the three identity checks (`.depot`) | M |
| 8 | The test files of section 5 | M, or spread over Parts 2 to 5 |
| 9 | Preview soak and the timed rollback | S |
| 10 | The production DNS switch | S |

**Range: 9 to 12 Parts.** The low end folds the tests into the Parts they
belong to. The high end splits Part 4 and Part 7 in two.

**The founder's touch points, by name:**

1. The canonical host decision (see the open questions).
2. The Cloudflare deploy credential, after the #3663 reset.
3. At least one merge under `.depot/` for the deploy gate. Two if the digest
   check and the workflow text are split.
4. His go for the production DNS switch.
5. His word on when Railway's web service is deleted.

## 9. Open questions

1. **The canonical host.** `app.gogocash.co`, `gogocash.co` or `www`: which one
   the Worker answers on, and which ones redirect. It comes first, because the
   redirects, the app-link files and the sign-in helper all depend on it.
2. Whether Workers static assets can choose a compressed twin and a markdown
   variant by request header, or whether the Worker must do both itself.
3. How the per-file script-hash headers of #4020's slice 4 are set on static
   assets.
4. How the PostHog rate limit is done on Workers, and whether it needs a paid
   feature.
5. Where the Worker's logs are stored, since it proxies personal data in
   transit.
6. Whether the old `beta.gogocash.co` redirect is still needed.

Questions 2 to 5 are answered by reading Cloudflare's current documentation in
the first Part. None is answered here from memory.
