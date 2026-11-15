# Customer web on Cloudflare Workers: sizing

**Status:** a sizing document. It changes no code and approves no build.
**Source:** the Plan on #2137 (call 2, answered "2 Yes" on 14 Nov 2026) and
ticket #6352. Read at main `ad84637fb`.

**Order (the founder's answer of 14 Nov 2026):** #4020 first finishes its
static pages on nginx, through its production switch at slice 7. The Workers
build starts only after that switch.

The #4020 plan orders its slices 0, 1, 2, 3, 6, 7 (Phase 1, production flips to
static at slice 7), then 4, 5, 8 (Phase 2)
(`docs/superpowers/plans/2026-10-24-web-static-rendering.md:119`). So slices 4,
5 and 8 may land after the Workers build starts. This document sizes against
two states:

- **The state after slice 7 (Phase 1).** The routing snippet, the shell page and
  the not-found page exist. Content security policy script hashes are still
  pinned in `location /` of the template. There are no catalog pages and no
  per-file hash map file. Slice 7 adds only the include for it. Parts 1, 2, 3,
  5, 7, 9 and 10 of section 8 are sized against this state, and so is the
  45-value count of Part 6. Part 7 (the deploy gate) does not depend on slices
  4, 5 or 8.
- **The state after slice 8 (Phase 2).** Adds the catalog pages, the per-file
  hash map and the sitemap built from the files. The per-file hash work in
  Part 4, the catalog input to the build in Part 6, and the tests of Part 8
  that cover the catalog pages, the sitemap and the per-file hashes are sized
  against this state. If slice 4 has not merged when Part 4 starts, Part 4
  either waits for it or ships today's single pinned policy first. Open
  question 7 asks which.

## 1. What nginx does today

The customer web is an Expo web export served by nginx from
`apps/app/nginx.conf.template` (548 lines), built by
`apps/app/Dockerfile.web.railway`. Every behaviour below must still hold on
Workers. Each has a pass condition and a way to test it.

### 1.1 Proxies (seven routes, three services on four hosts)

| Route                      | Upstream                                         | What nginx adds or removes                                                                                                                                                         | Pass condition on Workers                                                                            |
| -------------------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `/__/auth/` (`:275`)       | The sign-in helper host (`FIREBASE_HELPER_HOST`) | Sets `Host`, forwards the client address, `Cache-Control: no-store`, `X-Content-Type-Options`, `Strict-Transport-Security` (`:281-283`), its own `frame-ancestors` policy (`:295`) | Sign-in on Safari completes through the same origin. The frame policy still names Telegram and LINE. |
| `/ingest/static/` (`:310`) | `us-assets.i.posthog.com/static/`                | Rate limit 10 a second with a burst of 40 (`:12`, `:311`), clears `Cookie` and `Referer`, 1 MB body cap                                                                            | Assets load; a burst above the limit is refused; no cookie reaches PostHog.                          |
| `/ingest/` (`:322`)        | `us.i.posthog.com/`                              | The same limit, clears and cap                                                                                                                                                     | Events arrive; the limit, the cleared headers and the cap hold.                                      |
| `/q/` (`:353`)             | The share API, `/share/q/`                       | Sets `Host`, forwards the client address, clears `Cookie` and `CF-Connecting-IP`                                                                                                   | A quest share link opens, with its `ref` kept.                                                       |
| `/s/` (`:363`)             | The share API, `/share/s/`                       | The same                                                                                                                                                                           | A shop share link opens.                                                                             |
| `/i/` (`:373`)             | The share API, `/share/i/`                       | The same                                                                                                                                                                           | An invite link opens.                                                                                |
| `/share/og/` (`:383`)      | The share API, `/share/og/`                      | The same                                                                                                                                                                           | The preview image loads.                                                                             |

These points apply across the seven routes:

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
- **Rate limit key and status.** The PostHog limit is keyed on
  `$binary_remote_addr` (`:12`), the address nginx sees. Behind Railway's edge
  that is the edge's address, not the visitor's (not verified here). A request
  refused by the limit gets nginx's default status, 503 (no `limit_req_status`
  is set in the template). A Worker must choose its key and its status, and say
  whether a per-visitor key is possible.
- **Upstream redirects and forwarded headers.** The proxies set no
  `proxy_redirect`, so nginx's defaults apply: it does not follow an upstream
  redirect, and it passes the client's other headers on. A Worker's `fetch`
  must choose its redirect handling (follow or return) and which client headers
  it forwards. Part 2 states both for each route.
- **Burst and path handling.** Both PostHog routes use `burst=40 nodelay`
  (`:311`, `:323`): a burst is served at once, not queued, and only the excess
  is refused. `proxy_pass` with a trailing URI strips the matched prefix:
  `/ingest/` loses its prefix (`:324`). `/ingest/static/` is not stripped to
  the root: it becomes `/static/` on the asset host (`:312`). The four share
  routes swap their prefix for `/share/q/`, `/share/s/`, `/share/i/` and
  `/share/og/`.
  `/__/auth/` has no URI on its `proxy_pass`, so its path is kept (`:274`).
  A Worker must rewrite each path the same way.
- **Headers the proxies add.** The four share routes and the two PostHog routes
  add no response headers. For the share routes this is on purpose: the API
  sends its own page policy, and a copy from nginx would sit on top of it
  (`:351-352`). A Worker must not apply the app's page headers to these
  routes. Only `/__/auth/` adds headers (the first row of the table).
- **Logs.** The Worker proxies personal data in transit, so where its logs are
  stored is set and verified before the switch.

### 1.2 Exact files that must be a plain 404 when missing

nginx answers these from the file or with its own 404, never with the app's
page. The last three rows are not exact files: `/.well-known/agent-skills/`
and the generic `/.well-known/` are `^~` prefixes, and the `*.md` row is a
nested regular expression. Every block sends `X-Content-Type-Options: nosniff` and ends in
`try_files $uri =404`. Where the table says "table cleared", the block has
`types { }`, so the type given is the only one. Without it, nginx's own table
of extensions applies first, and the `default_type` given is used only for an
extension that the table does not know.

| Path (line)                                                      | Content type                                        | Cache header                |
| ---------------------------------------------------------------- | --------------------------------------------------- | --------------------------- |
| `/site.webmanifest` (`:59`)                                      | `application/manifest+json`                         | `no-cache`                  |
| `/ads.txt` (`:70`), `/app-ads.txt` (`:77`)                       | `text/plain`                                        | `no-cache`                  |
| `/sitemap.md` (`:88`), `/skills.md` (`:98`), `/auth.md` (`:108`) | `text/markdown`, charset utf-8, table cleared       | `no-cache`                  |
| `/llms.txt` (`:118`), `/robots.txt` (`:127`)                     | `text/plain`, charset utf-8, table cleared          | `no-cache`                  |
| `/rss.xml` (`:136`)                                              | `application/rss+xml`, charset utf-8, table cleared | `no-cache`                  |
| `/sitemap.xml` (`:146`)                                          | `application/xml`, charset utf-8, table cleared     | `no-cache`                  |
| `/sw.js` (`:161`)                                                | `application/javascript`                            | `no-cache`                  |
| `/favicon.ico` (`:170`)                                          | `image/x-icon`                                      | `public`, with `expires 7d` |
| `/.well-known/assetlinks.json` (`:181`)                          | `application/json`                                  | `no-cache`                  |
| `/.well-known/apple-app-site-association` (`:188`)               | `application/json`                                  | `no-cache`                  |
| `/.well-known/api-catalog` (`:197`)                              | `application/linkset+json`, table cleared           | `no-cache`                  |
| `/.well-known/agent-skills/`, a prefix (`:209`)                  | `application/json`                                  | `no-cache`                  |
| `*.md` under `/.well-known/agent-skills/` (`:215`)               | `text/markdown`, charset utf-8, table cleared       | `no-cache`                  |
| any other path under `/.well-known/` (`:236`)                    | `application/json`                                  | `no-cache`                  |

The extensionless files (the two app-link files, `api-catalog` and everything
under `/.well-known/`) need an explicit type. The template comments say the
base image would otherwise serve them as `application/octet-stream` (`:195`,
`:234-235`). A Worker serving static assets must set each of these types
itself or confirm that Cloudflare's own types match.

Nine blocks do not clear the types table: `/site.webmanifest`, `/ads.txt`,
`/app-ads.txt`, `/sw.js`, `/favicon.ico`, the two app-link files
(`assetlinks.json` and `apple-app-site-association`), the
`/.well-known/agent-skills/` prefix and the generic `/.well-known/` prefix. In
them a known extension overrides `default_type`. For example `/.well-known/x.txt`
gets `text/plain`, not `application/json`. The Worker's types for these rows
are checked against a real file, not only against the table above.

The `Cache-Control` of every exact-file block has no `always` flag, so it is
not sent on error statuses. The `nosniff` header has `always`. A Worker's
404 for a missing file therefore carries `nosniff` and no `Cache-Control`
(the `always` behaviour of `add_header` is nginx's documented one, not tested
here).

Pass condition: each present file answers 200 with the type above, `nosniff`
and its cache header; each missing one answers a 404 that is not the app's page. The
Apple and Android app-link files are served with no redirect.

### 1.3 Content negotiation

| Behaviour                                                | Where                            | Pass condition on Workers                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A markdown twin when the client asks for `text/markdown` | `:18-32`, `:460-469`, `:525-531` | The same page answers the `_md/` file for `Accept: text/markdown`, with `Vary: Accept`. The match on `Accept` is `~*text/markdown` (`:20`): a case-insensitive substring match that ignores q-values, so `text/markdown;q=0` still matches. `/faqs/` with a trailing slash also maps (`/?$`, `:26`). The twin response has the type `text/markdown; charset=utf-8` and carries only `Cache-Control: no-cache`, `Vary: Accept` and `nosniff` (`:466-468`): no `Strict-Transport-Security`, no content security policy, no `Link` and no `Referrer-Policy`. Only `/` and one segment matching `[a-z0-9-]+` have a twin (`:23-27`); any other path, or a page without a twin, keeps the HTML. `/_md/` is `internal` (`:461`): the Worker must not serve `/_md/index.md` or any `/_md/` path as a public URL of its own. |
| A Brotli twin of each JavaScript bundle                  | `:34-44`, `:421-437`             | `Accept-Encoding: br` gets the `.br` file with `Content-Encoding: br` and `Vary: Accept-Encoding`; other clients get the plain file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| gzip for text types                                      | `:244-246`                       | `gzip on`, for the types listed at `:245` (`text/plain`, `text/css`, `text/markdown`, `application/javascript`, `application/json`, `application/manifest+json`, `application/xml`, `application/rss+xml`, `image/svg+xml`), and only for bodies of 1024 bytes or more (`:246`). Fonts are their own row in section 1.5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

### 1.4 Redirects

- `/privacy-policy` to `/privacy-notice`, `/term-of-use` and `/terms` to
  `/terms-of-service`, each a 301 (`:397-408`).
- The old host `beta.gogocash.co` answers 308 with the absolute `Location`
  `https://app.gogocash.co` followed by `$request_uri`, so the path and query
  are kept (`:547`). It is a separate `server` block (`:542-548`). It uses the
  raw request target, exactly as the client sent it (`//a/./b%20c?x=1` stays
  that text), not the cleaned-up path.
- The Worker checks the request target before it builds any `Location`. The
  target must start with a slash, hold no raw control character or space, and
  have a path nginx accepts. Otherwise the answer is 400 and no redirect is
  built. Without the check a target such as `@evil.example/x` would give a
  `Location` that a browser reads as another site, and a line break would
  start a new header. nginx never accepts such a request line. Whether nginx
  refuses every control character in a query was not run against nginx; the
  Worker refuses them all.
- Seven more 301s that no `return` line writes. nginx's `location` docs say:
  "If a location is defined by a prefix string that ends with the slash
  character, and requests are processed by one of proxy_pass ... then the
  special processing is performed. In response to a request with URI equal to
  this string, but without the trailing slash, a permanent redirect with the
  code 301 will be returned to the requested URI with the slash appended." The
  prefixes that end in a slash and use `proxy_pass` are `/__/auth/`,
  `/ingest/static/`, `/ingest/`, `/q/`, `/s/`, `/i/` and `/share/og/`. So `/q`
  answers 301 to `/q/`, and `/ingest/static` answers 301 to `/ingest/static/`.
  The query is kept: `/q?ref=A` goes to `/q/?ref=A`. The match is on the
  cleaned-up path, so `//q` and `/a/../q` redirect too, and `/q/.` does not.
  An exact `location = /q` would switch this off; the template has none. The
  parity test reads the list from the template, so a new proxied prefix that
  the Worker does not redirect fails the test.

The main `server` block sets `absolute_redirect off` and `port_in_redirect off`
(`:52-53`). So the three 301s above, the seven slash redirects and the
redirects of the routing fallback
(section 1.6) have a relative `Location`, with no host and no port. A Worker
builds each of these itself and must not produce an absolute `Location` or one
with a port. The beta redirect is the one absolute case: the `Location` names
`https://app.gogocash.co`. The two `absolute_redirect` settings do not apply to
the beta block.

Pass condition: the same status and `Location` for each.

### 1.5 Headers

- On pages (`location /`, `:472-534`): `Cache-Control: no-cache`, the content
  security policy with its pinned script hashes (`:514`),
  `Strict-Transport-Security`, `X-Content-Type-Options`, `Referrer-Policy`,
  the `Link` header for agents (`:522`) and `Vary: Accept`.
- On `/_expo/` and `/assets/` (`:249-266`): `expires 1y` (nginx then also sends
  `Expires` and `max-age=31536000`), `Cache-Control: public, immutable`,
  `X-Content-Type-Options: nosniff` and `Strict-Transport-Security:
max-age=31536000; includeSubDomains`. Each is repeated per location because
  nginx does not merge `add_header` across levels.
- On each JavaScript bundle under `/_expo/static/js/` (`:421-437`): the same
  `expires 1y`, `Cache-Control: public, immutable`, `nosniff` and
  `Strict-Transport-Security`, plus `Vary: Accept-Encoding` and
  `Content-Encoding` set only when the Brotli twin was chosen. The `.js` file
  has type `application/javascript` and the `.br` twin has type
  `text/javascript` (`:424-427`).
- Fonts (`/assets/*.ttf`, `:442-454`): nginx has no `.ttf` type of its own, so
  this block sets `font/ttf`, turns on gzip for it with `Vary`, and sends
  `Cache-Control: public, immutable` with a one-year expiry, plus
  `X-Content-Type-Options` and `Strict-Transport-Security`. A missing font
  answers 404 (`try_files $uri =404`).
- Source maps: `location ~* \.map$` (`:415-416`) answers 404. It is a regex
  location, and nginx tries a `^~` prefix before any regex. So the 404 applies
  to `/_expo/`, `/assets/` and every path served from the export by
  `location /`. It does not apply under the `^~` prefixes `/__/auth/` (`:275`),
  `/ingest/static/` (`:310`), `/ingest/` (`:322`), `/q/`, `/s/`, `/i/`,
  `/share/og/` (`:353-383`) and `/.well-known/` (`:236`). A `.map` path under a
  proxy prefix is proxied (`/ingest/static/x.js.map` goes to PostHog), and an
  existing file `/.well-known/x.map` is served. `/_md/` is internal (`:460`).
- Pages answer with `Cache-Control: no-cache` that has no `always` flag
  (`:473`), so it is not sent on error statuses. The security headers of
  `location /` have `always`.

Pass condition: the content security policy tests pass against the Worker's
responses. A file under `/_expo/` or `/assets/` carries the full header set
above. A font answers with `Content-Type: font/ttf`, compression and the
immutable cache header. A `.map` path answers 404 where the paragraph above
says it does, and is proxied or served under the prefixes where it does not.
The
headers are compared on a live response, since this page reads them from the
template and not from a running server.

### 1.6 Fallbacks

Today: `try_files $uri $uri/ $uri.html /index.html` (`:534`), so every unknown
path answers the home page. The server sets `index index.html` (`:56`), so
`$uri/` in that `try_files` serves a directory's `index.html`.

After #4020 the fallback is `apps/app/nginx.static-routes.conf` (merged in
#6336). Its cases are in `apps/app/scripts/check-static-routes.mjs:59-128` and
they become pass conditions for the Worker, one by one:

| Case                                                                                                                                          | Expected                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| A rendered page: `/`, `/shops`, `/spend`, `/wallet`, `/category`, `/legal`                                                                    | 200 with its own file                                        |
| A trailing slash: `/shops/`, `/spend/`, `/category/`, with a query kept                                                                       | 301 to the path without the slash                            |
| `//evil.example/`                                                                                                                             | 301 to `/evil.example`, never a protocol-relative `Location` |
| A backslash or an encoded `?` in the path                                                                                                     | 404 with the not-found page                                  |
| `/faqs/` and `/` with `Accept: text/markdown`                                                                                                 | 200 with the markdown twin, before any redirect              |
| An unknown path, a route-group path such as `/(tabs)/shops`, `/dev/...`                                                                       | 404 with the not-found page                                  |
| An id the build rendered: `/shop/known`, `/category/Beauty`, `/legal/terms-of-service`                                                        | 200 with its own page                                        |
| An id it did not render, under `/shop/`, `/quest/`, `/gototrack/merchant/`, `/go/`, `/catalog/product/`, `/compare/`, `/category/`, `/legal/` | 200 with the shell                                           |
| A name with a space, an ampersand or a dot under `/category/`, `/legal/`, `/catalog/product/`                                                 | 200 with the shell                                           |
| A path ending in `.map` under those prefixes, in any letter case                                                                              | 404                                                          |
| Two path parts where one is expected (`/go/a/b`, `/category/a/b`), or an encoded slash or `..` in the id                                      | 404 with the not-found page                                  |
| A made-up code with a dot: `/go/a.b`                                                                                                          | 404 with the not-found page                                  |
| A look-alike prefix: `/goal/x`, `/shopping/x`                                                                                                 | 404 with the not-found page                                  |
| A prefix in another case: `/Shop/<id>`, `/Category/Beauty`                                                                                    | 404 with the not-found page                                  |
| An id with a trailing slash: `/shop/<id>/`                                                                                                    | 301 to `/shop/<id>`                                          |
| An encoded CR and LF in the path                                                                                                              | 301 with the encoding kept, so no header is injected         |
| `/%5Cgogocash.co@evil.example/`                                                                                                               | 404 with the not-found page                                  |
| `/shop/1.map`                                                                                                                                 | A plain 404: the source-map rule answers first               |
| A missing `/ads.txt`                                                                                                                          | A plain 404, not the not-found page                          |

The list of record is the `CASES` array of the script. If a case is added
there, it is a pass condition here too.

### 1.7 What Part 3 adds: the proxies and the request handler

Files: `packages/customer-web-worker/src/proxy.ts` and `worker.ts`, with their
tests. The handler is `handle(request, env, send)`. `send` is the `fetch` that
upstream calls go through, so a test records the outgoing request. The static
files go through `env.ASSETS.fetch`, which is an injected interface. Nothing in
this Part deploys anything.

**The proxy table** (`proxySpecs`). `proxy.test.ts` parses the template and
fails when a proxied location differs from it.

| Location             | Upstream host                 | Path rewrite                         | Request headers removed      | Body limit       |
| -------------------- | ----------------------------- | ------------------------------------ | ---------------------------- | ---------------- |
| `^~ /__/auth/`       | `vars` `FIREBASE_HELPER_HOST` | none: the target is sent as it is    | none                         | 1 MiB (default)  |
| `^~ /ingest/static/` | `us-assets.i.posthog.com`     | `/ingest/static/` becomes `/static/` | `Cookie`, `Referer`          | 1 MiB (declared) |
| `^~ /ingest/`        | `us.i.posthog.com`            | `/ingest/` becomes `/`               | `Cookie`, `Referer`          | 1 MiB (declared) |
| `^~ /q/`             | `vars` `SHARE_API_HOST`       | `/q/` becomes `/share/q/`            | `Cookie`, `CF-Connecting-IP` | 1 MiB (default)  |
| `^~ /s/`             | `vars` `SHARE_API_HOST`       | `/s/` becomes `/share/s/`            | `Cookie`, `CF-Connecting-IP` | 1 MiB (default)  |
| `^~ /i/`             | `vars` `SHARE_API_HOST`       | `/i/` becomes `/share/i/`            | `Cookie`, `CF-Connecting-IP` | 1 MiB (default)  |
| `^~ /share/og/`      | `vars` `SHARE_API_HOST`       | `/share/og/` stays `/share/og/`      | `Cookie`, `CF-Connecting-IP` | 1 MiB (default)  |

Every route sends the upstream host as `Host`. Every route sets
`X-Forwarded-For` to the incoming value plus the client address, but only when
`CF-Connecting-IP` holds a valid address. If it is missing or not an address,
the incoming value goes on unchanged. Response headers are exactly
the block's `add_header` lines (section 1.1): four on `/__/auth/`, none on the
other six.

**Decisions and why.**

- **Body limit.** The template writes `client_max_body_size 1m` on the two
  PostHog routes only. nginx's default is also `1m`, so the five other routes
  have the same limit. The test fails if the template sets the directive at a
  higher level. `1m` is 1,048,576 bytes: a body of exactly that size passes.
  nginx answers 413. The Worker answers 413 with the headers the block adds
  with `always`.
- **Static files that are missing.** The assets block uses
  `not_found_handling: "single-page-application"`, so the binding answers a
  missing path with the app shell and status 200. Every template location whose
  `try_files` ends in `=404` (the `/assets/` and `/_expo/` folders, the
  `/.well-known/` folders and files, `/ads.txt` and the other exact files) must
  answer 404 instead, with only the headers its block adds with `always`. The
  handler does this for every rule except the page rule: it answers that rule's
  404 when the binding returns a 404 or any `text/html` response. No such
  location serves an HTML file, so `text/html` there can only be the shell. The
  page rule keeps the shell and the page headers.
- **The request to the assets binding.** It is built from the normalised path
  and the raw query, with the same method and headers, so the file looked up is
  the file whose location chose the headers. A bare `?` is dropped.
- **An unexpected error.** Any throw inside the handler (for example a request
  body stream that fails) answers a plain 500 with the `always` headers of the
  matched rule, when one is known. The body names nothing: no stack, no host.
- **A body with no `Content-Length`.** nginx buffers the whole request before it
  calls the upstream, so a refused body never reaches it. The Worker does the
  same: it reads the body into memory up to the limit and answers 413 at the
  first chunk that passes it. A declared length over the limit is refused
  without reading the body, for every method, GET and HEAD included. A length that is not digits is a 400. Holding 1 MiB
  per request in memory is the price of matching nginx.
- **Path rewrite.** With a URI on `proxy_pass`, nginx replaces the matched
  prefix of the normalised path and escapes the rest again. The Worker does the
  same: a `%2F` after the prefix becomes a slash upstream, a decoded `?` stays
  inside the path as `%3F`. `/__/auth/` has no URI, so the target is passed as
  it came.
- **No SSRF.** The upstream is chosen by the matched rule and the env, never
  by a header, a path or a query. The host must be a plain DNS name. After the
  URL is built, its host is compared with the chosen one, and the request is
  refused if they differ. A missing or malformed host in `vars` is a 502.
- **Client address.** nginx appends `$remote_addr`, the peer that connected.
  A Worker has no peer address. Cloudflare gives the visitor's address in
  `CF-Connecting-IP`, and the Worker appends that, if it looks like an IP
  address. So the address upstream is the visitor's, where nginx behind
  Railway sends the edge's. Whether the API wants that is the open point from
  section 1.1.
- **`CF-Connecting-IP` on the share routes.** The Worker removes it from the
  outgoing request, as the template does. Whether Cloudflare puts its own back
  on a request from a Worker to a host on Cloudflare, and so whether Error 1000
  is avoided, is not verified here. It needs a real request.
- **Redirects.** `redirect: "manual"`. An upstream 3xx comes back to the
  visitor as it is, as with nginx.
- **Hop-by-hop headers** (`Connection`, `Keep-Alive`, `Transfer-Encoding`,
  `Upgrade` and the others of RFC 9110, plus any header `Connection` names) are
  removed from the request and from the response. nginx passes some of them on;
  this is stricter on purpose.
- **Response headers.** The block's own lines are added next to the upstream's,
  as `add_header` does. A header that has the same name upstream and in the
  block is not sent as two lines. `Headers.append` joins the two values into one
  line, separated by a comma. On `/__/auth/` a page with its own
  `Content-Security-Policy` then carries one line with two policies, and the
  browser applies both.

**Not modelled, pinned in `notModelled`.** A change to any of this text in the
template fails `proxy.test.ts`.

- `limit_req zone=posthog_ingest burst=40 nodelay` on both PostHog routes. The
  rate limit is a Cloudflare product choice for W.2 (section 8).
- `proxy_ssl_server_name on` and `proxy_ssl_name <host>` on all seven. A Worker's
  `fetch` sends SNI and checks the certificate for the URL's host. They cannot
  be set apart from it.
- `proxy_redirect default`. nginx rewrites an upstream `Location` that starts
  with the `proxy_pass` URL into the location's own prefix. The Worker passes
  `Location` through unchanged. What the share API sends as `Location` decides
  whether this matters. Not checked.
- nginx defaults the template relies on and the Worker does not copy:
  timeouts of 60 s, response buffering, `proxy_http_version 1.0`, hiding
  `Date`, `Server` and `X-Accel-*`, `limit_req_status 503`. The template sets
  none of them, and the test fails if it starts to.
- `gzip` on proxied bodies. The platform compresses on its own.

**Order of decisions.** The same as nginx, which parses the request line before
it picks a server: first the 400 (for every host, the beta host included), then
the beta host redirect, then the location's redirect (the three legacy URLs and
the missing slash of a proxy prefix), then the location. Every request goes
through `resolveRequest` before `redirectFor`, because only `resolveRequest`
says 400. A target it refuses never reaches content, a proxy or a redirect.

**What a Worker can see of the request line.** `request.url` is already parsed
and written out again by the URL parser. So the Worker sees what that parser
leaves, not what the client sent.

| Client sends                       | nginx                  | Worker sees         | Result                              |
| ---------------------------------- | ---------------------- | ------------------- | ----------------------------------- |
| bad escape such as `%zz`, or `%00` | 400                    | unchanged           | 400, the same                       |
| doubled slash, `%2F`               | merged / decoded       | unchanged           | handled the same                    |
| `.` or `..` or `%2e` segments      | resolved               | already resolved    | the same                            |
| `..` above the root                | 400                    | clamped to the root | **differs**: served                 |
| a backslash                        | an ordinary byte       | a slash             | **differs**: `/ingest\e` is proxied |
| a space                            | 400 or another request | `%20`               | **differs**: served                 |
| a tab, CR or LF                    | 400                    | dropped             | **differs**: served                 |
| bytes above U+007F                 | passed raw             | percent-encoded     | the same in effect                  |
| host case, default port            | normalised by nginx    | normalised          | the same                            |

The four rows marked differs cannot be fixed inside a Worker. Tests pin each
one. All were run on Node's URL class, which follows the WHATWG rules. That
workerd does the same in each row is not verified.

The handler refuses any target with a character above U+007F with a 400 before
it builds a header. A real `request.url` holds none, so this is a guard for a
header write that would otherwise throw. A test forces such a URL to prove it.

**Static files.** The handler calls `env.ASSETS.fetch` and sets the headers of
the matched location on the answer, replacing the asset's own value of the same
name. It does not make a missing exact file a 404: the `assets` block falls
back to the app shell, as the template's `location /` does. The 404 for the
exact files, the Brotli twin and the markdown variant are Part 4's work
(section 9, questions 2 and 3).

## 2. What each slice of #4020 becomes on Workers

Slices are listed in the plan's order (`:119`), Phase 1 first.

| #4020 slice              | Phase | What it changes on nginx                                                                                                                                                                | On Workers                                                                                       |
| ------------------------ | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 0 (merged)               | 1     | The `EXPO_WEB_OUTPUT` switch and the root document                                                                                                                                      | Nothing to port. The Worker serves whichever export it is given.                                 |
| 1                        | 1     | A first render that is safe to hydrate                                                                                                                                                  | Nothing nginx serves changes. Nothing to port.                                                   |
| 2                        | 1     | A head per route and the public route list                                                                                                                                              | Nothing nginx serves changes. Nothing to port.                                                   |
| 3 Part 1 (merged, #6336) | 1     | The routing snippet and its cases                                                                                                                                                       | The cases of section 1.6. The routing is written again for Workers; how is open question 2.      |
| 3 Part 2                 | 1     | `_shell.html`, the not-found page, private routes swapped onto the shell                                                                                                                | Files in the export. Nothing to port.                                                            |
| 6                        | 1     | Web-only code kept out of the phone apps                                                                                                                                                | Nothing nginx serves changes. Nothing to port.                                                   |
| 7                        | 1     | In `Dockerfile.web.railway`: the build arguments `EXPO_WEB_OUTPUT` and `STATIC_CATALOG_API_URL`, the include for the hash map file (slice 4 writes the file), and the switch on Railway | Replaced by the Worker's build and deploy. The two arguments join the build values of section 3. |
| 4                        | 2     | Catalog pages with build-time data (see below)                                                                                                                                          | Four things to port (see below). The per-file hash map is the hardest piece.                     |
| 5                        | 2     | More text in the pages                                                                                                                                                                  | Nothing nginx serves changes. Nothing to port.                                                   |
| 8                        | 2     | Removes the single-page stamping scripts                                                                                                                                                | Nothing to port.                                                                                 |

**Slice 4 in full** (plan `:167-172`). It does four things:

1. Reads the catalog API at build time (`STATIC_CATALOG_API_URL`) and writes
   one `/shop/<id>.html` file for each offer. A failed read fails the build.
2. Generates `sitemap.xml` from the emitted public files.
3. Hashes every inline script per file and writes `csp-route-hashes.conf`, an
   nginx `map` keyed by the served file. The build fails if an inline script is
   not covered. The Dockerfile copies it into `/etc/nginx/conf.d/`.
4. May move category URLs from labels to slugs, with redirects from the old
   ones. This is an open decision of the #4020 plan (`:238`, recommendation:
   slugs).

What each becomes on Workers:

- **The catalog read.** The Workers build environment must reach the catalog
  API at build time. A catalog outage blocks a deploy, as the plan accepts.
  Reaching the API from the build environment is a Part 6 task. It is not sized
  in the repo today.
- **The files.** One HTML file per offer. The file count of the export grows
  with the catalog. Part 1 checks the Workers static assets file-count limit
  against the catalog size. The catalog size is not known from the repo.
- **The sitemap.** A generated file served as a file. The `/sitemap.xml`
  exact-file rule of section 1.2 holds.
- **The hashes.** The same hashes must reach the same files, as response
  headers on static assets. How is open question 3. Part 4 depends on this.
- **The redirects,** only if slugs are chosen: the old label URLs answer a 301
  to the slug. They join the redirect table of section 1.4.

## 3. The build

- `apps/app/Dockerfile.web.railway` declares 43 build arguments (45 in
  `Dockerfile.web.depot`). A Workers
  build needs the same values from its own build environment, by name.
  Slice 7 of #4020 adds two to the Railway file: `EXPO_WEB_OUTPUT` and
  `STATIC_CATALOG_API_URL`. Neither exists in either Dockerfile today. After
  slice 7 the Workers build needs 45 values. The plan names only
  `Dockerfile.web.railway`; whether `Dockerfile.web.depot` gets the two is not
  stated there.
- The build manifest `env-manifest.json` is written by
  `apps/app/scripts/webEnvManifest.mjs` and read by the deploy gate, the
  staging smoke test, the preview end-to-end run and `promote:status`. It
  stays in the export and the Worker serves it as a file.
- The export is a directory of files. The plan is to serve it as Workers
  static assets; Part 1 confirms the limits (file count, file size, headers
  per file) against Cloudflare's current documentation. The repo has one
  Workers configuration to copy the conventions from:
  `packages/admin-mcp/wrangler.jsonc`.
- The two proxy host names are baked in at build time, not filled in at start.
  In `Dockerfile.web.railway` (`:212-228`) and `Dockerfile.web.depot`
  (`:271-287`) a `sed` writes them into the template. The sign-in helper host
  is `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`. The share API host is the host part of
  `EXPO_PUBLIC_API_URL`. The build stops on an empty value, on an
  `EXPO_PUBLIC_API_URL` that does not start with `https://`, on any character
  outside `[A-Za-z0-9.-]`, and if a `SHARE_API_HOST` placeholder is left in the
  result (`grep -q`, `:228` and `:287`). The Worker needs the same derivation
  from the same two values, with the same checks. Only `PORT` is a runtime
  value (`NGINX_ENVSUBST_FILTER=^PORT$`, `Dockerfile.web.railway:234`,
  `Dockerfile.web.depot:293`), and a Worker has no port. The local
  `Dockerfile.web` is the exception: it fills all three at start
  (`:23`). It is not a deploy path.

## 4. The deploy gate

The gate proves which build is live in three places. Each needs a
replacement. Of the three, one is a change under `.depot/`. A second `.depot/`
change is not an identity check: the path filters in `ci.yml` (below).
`.depot/**` is a locked glob (`scripts/risk-tier.mjs:35`), so each change under
it is the founder's merge. Replacing the third check also touches
`scripts/promote-status.mjs`, which matches the `scripts/promote*` glob of
`scripts/risk-tier.config.json:157` (tier high), so that change is high tier
too.

| Check today                 | Where                                                                                                                                                 | Replacement                                                                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The preview image digest    | `.depot/workflows/pre-deploy-verify.yml`                                                                                                              | An identity of the deployed Worker build that the gate can read. Which one is settled in Part 7 from Cloudflare's documentation. A `.depot` change.                                                                                    |
| The build manifest's commit | `.depot/workflows/pre-deploy-verify.yml` (the step "Verify preview app runtime release marker")                                                       | Unchanged: the same file, served by the Worker. No change to the workflow.                                                                                                                                                             |
| "Served by Railway"         | `scripts/railway-lane-check.mjs:67-86` (`describeNonRailwayOrigin`), used by `scripts/promote-status.mjs` and `scripts/railway-repin-preview-app.mjs` | "Served by the expected Worker version". Not under a locked glob (`scripts/railway-lane-check.mjs` is in neither `founderLocked` nor `AUTOMERGE_LOCK_EXTRA_GLOBS`), but it is the check that caught the frozen preview of 16 Oct 2026. |

The third check exists because a leftover Cloudflare Worker route once kept
serving a frozen build of preview. After the move a Worker is the intended
origin, so the check must tell the intended Worker and version from any other
one. It is replaced, not removed.

**Path filters.** `.depot/workflows/ci.yml:164` and `:191` list
`apps/app/nginx.conf.template`, and `:162-163` and `:197-198` list the two web
Dockerfiles. `.depot/workflows/docker-cache.yml:22-23` and `:48-49` list the
Dockerfiles. When the template and the Dockerfiles are retired, these filters
are updated. That is the second `.depot/` change.

## 5. The tests that read the template

Twenty-two files under `apps/app/src/__tests__` and `scripts/` name
`nginx.conf.template`: 16 under `apps/app/src/__tests__` and 6 under
`scripts/`. Twenty are tests. Two are not: `scripts/perf-budgets.mjs` and
`scripts/ci/areas.json`. Each test assertion moves to the Worker's
configuration or to a response check.

| File                                                                                                               | What it pins                                                                     | Becomes                                       |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------- |
| `apps/app/src/__tests__/web-csp.test.ts`                                                                           | The content security policy and its script hashes                                | The same policy in the Worker's headers       |
| `web-static-routes.test.ts`, `web-static-route-ids.test.ts`, `web-static-output.test.ts`, `web-route-html.test.ts` | The static routing and its output                                                | The cases of section 1.6 against the Worker   |
| `web-brotli-twins.test.ts`                                                                                         | The Brotli twin rule                                                             | The same rule in the Worker                   |
| `web-agent-resources-delivery.test.ts`                                                                             | The markdown twins and agent files                                               | The same, against the Worker                  |
| `share-smart-link-proxy.test.ts`                                                                                   | The four share routes                                                            | The Worker's proxy table                      |
| `posthog-heatmaps.test.ts`, `posthog-native-config.test.ts`                                                        | The two PostHog routes                                                           | The Worker's proxy table                      |
| `ads-txt.test.ts`, `store-launch-config-contract.test.ts`, `push-clients.test.ts`, `producthunt-badge.test.ts`     | Exact files and their headers                                                    | The same, against the Worker                  |
| `canonical-web-origin.test.ts`, `customer-term-of-use-parity.test.ts`                                              | The redirects and the canonical host                                             | The Worker's redirect table                   |
| `scripts/ci-workflows.test.mjs`                                                                                    | Pinned text of the workflows                                                     | Updated with the `.depot` change              |
| `scripts/perf-budgets.mjs`, `scripts/perf-budgets.test.mjs`                                                        | Compression assumptions                                                          | Checked against the Worker's responses        |
| `scripts/posthog-web-sourcemaps.test.mjs`, `scripts/probe-public-sourcemaps.test.mjs`                              | Source maps are not public                                                       | The `.map` rule in the Worker                 |
| `scripts/ci/areas.json`                                                                                            | Not a test: it lists the template among the files that trigger the app's CI area | The Worker's files are added to the same area |

**Other readers of the template that are not in the table.** These are not
tests. This table lists code, scripts, images and workflows. Documents also
name the template (for example `docs/railway-env-matrix.md`,
`docs/frontend/perf-baseline.md`, `docs/APPSTORE_LAUNCH.md`,
`docs/PLAYSTORE_LAUNCH.md`, `docs/posthog-heatmaps.md`,
`docs/posthog-native-verification.md`, `PROGRESS.md` and some plans and
evidence files). Those are updated with the retirement and are not listed one
by one. Each entry below is changed or retired with the template.

| File                                                                                                                                                                                                                                                                              | What it does with the template                                                                                                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/app/scripts/render-nginx-conf.mjs`                                                                                                                                                                                                                                          | Reads it and rewrites its `try_files` line for the output mode (`:45`, `:92`)                                                        |
| `apps/app/scripts/finalize-static-routes.mjs`                                                                                                                                                                                                                                     | Reads `location /` to get the pinned script hashes (`:46-77`, `:126`)                                                                |
| `apps/app/scripts/check-static-routes.mjs`                                                                                                                                                                                                                                        | Renders it and starts nginx for the cases of section 1.6 (`:4`)                                                                      |
| `apps/app/scripts/visual-screens.sh`                                                                                                                                                                                                                                              | Reads the content security policy from `location /` (`:58`)                                                                          |
| `apps/app/Dockerfile.web`, `Dockerfile.web.railway`, `Dockerfile.web.depot`                                                                                                                                                                                                       | Copy it into the image as the nginx template (`Dockerfile.web:56`, `Dockerfile.web.railway:225-265`, `Dockerfile.web.depot:284-324`) |
| `apps/app/e2e/visual-screens.spec.ts`, `apps/app/scripts/webStaticExport.mjs`, `apps/app/src/web/indexHtmlInline.ts`, `apps/app/app/+html.tsx`, `apps/app/public/sw.js`, `apps/app/src/analytics/createPostHogClient.web.ts`, `apps/app/src/components/CustomerDesktopFooter.tsx` | Name it in comments only. The comments are updated.                                                                                  |
| `docs/customer-web-csp.md`                                                                                                                                                                                                                                                        | Documents the policy it enforces                                                                                                     |
| `.depot/workflows/ci.yml`                                                                                                                                                                                                                                                         | Path filters (section 4)                                                                                                             |

## 6. Rollback

- Today: a Railway redeploy of a recorded image
  (`docs/depot-railway-image-cutover.md`, section "Rollback").
- **Who may run it.** On preview, anyone on the build may run and time it.
  Removing a route and repointing production DNS are production actions: they
  need the founder's go. He may give that go in advance, inside his go for the
  production switch, so that a rollback needs no second ask.
- **Preconditions, checked before the switch and again before step 1.**
  - Railway keeps being deployed and promoted while the Worker is live. If the
    Railway web service is stale, a rollback would land on an old build.
    Before step 1, confirm Railway's latest deployment of the web service is
    healthy and current, and redeploy it first if it is not.
  - The Railway custom domain and certificate for each host are still
    attached to the Railway web service. Whether Railway keeps them while DNS
    points at the Worker is not verified (section 10). Check it on preview
    before the switch.
  - The rollback target answers Railway's health check
    (`apps/app/railway.json`: `healthcheckPath` `/`, `healthcheckTimeout` 120
    seconds).
  - These are recorded for each host: the DNS record as it is (type, target,
    proxy setting), and every Worker route and custom domain on the host.
- **Steps, in this order:**
  1. Remove or disable the Worker route or custom domain on the host. This
     comes first. A Worker route that stays in place keeps answering whatever
     the DNS record says. This is the failure of 16 Oct 2026, recorded in
     `scripts/railway-lane-check.mjs:67-71`: a leftover Worker route on
     `preview.gogocash.co/*` kept serving a frozen build after Railway was
     redeployed.
  2. Point the DNS record back at the Railway target recorded before the
     switch.
  3. Confirm that the Worker route is gone and that the record matches the
     recorded one.
  4. Run the "served by Railway" check against each host:
     `curl -sI https://<host>/ | grep -i x-railway-request-id`. A response from
     Railway carries that header. No output means the response did not come
     from Railway, and the rollback is not done.
  5. Run `npm run promote:status` and confirm the build manifest's commit is
     the expected one. `describeNonRailwayOrigin` reports only when the
     manifest's commit is stale. A Worker serving a current build would pass
     that test, so step 4 is a header check on its own.
- **A gap between steps 1 and 2.** If the Worker is attached as a custom
  domain whose DNS record is the Worker's own, removing it in step 1 can leave
  the host with no origin until step 2 is done. If the Worker is attached as a
  route on a record that already points at Railway, there is no gap. Which
  attachment the build uses is open question 8. The timing of the rollback
  includes this gap, and the gap is written down.
- Railway keeps the web service until the founder says otherwise.
- The rollback is timed on preview before the production switch, and the
  measured time is written down. The timing includes steps 1 to 5.
- Whether removing a Worker custom domain also removes or changes its DNS
  record is Cloudflare product behaviour. It is not verified here. Part 1
  confirms it from Cloudflare's documentation, and step 3 reads the record back
  either way.

## 7. Cloudflare products and cost

- Workers static assets, and one Worker for the seven proxies, the headers,
  the redirects and the fallbacks.
- A deploy credential for CI, scoped to this Worker. It waits for the #3663
  credential reset.
- Cost, from the Plan on #2137: 0 to 5 USD a month (Workers Paid). Not
  measured. Whether the PostHog rate limit needs a paid feature is open.

## 8. Estimate

| Part | What                                                                                                              | Size                           |
| ---- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| 1    | Worker skeleton, static assets and the exact-file rules on preview                                                | M                              |
| 2    | The seven proxies with their header rules and the rate limit                                                      | M                              |
| 3    | Routing and fallbacks: the cases of section 1.6 pass against the Worker                                           | M                              |
| 4    | Headers: the content security policy with the per-file hashes (needs #4020 slice 4), and the rest                 | M to L                         |
| 5    | Content negotiation: the markdown and Brotli twins                                                                | S to M                         |
| 6    | The build: the 43 values (45 after slice 7), the catalog API reachable at build time, the manifest, the CI deploy | M                              |
| 7    | The deploy gate: the three identity checks, and the `.depot` path filters (touches a high-tier script)            | M                              |
| 8    | The test files of section 5 (the ones for slice 4 outputs wait for slice 4)                                       | M, or spread over Parts 2 to 5 |
| 9    | Preview soak and the timed rollback                                                                               | S                              |
| 10   | The production DNS switch                                                                                         | S                              |

**Range: 9 to 12 Parts.** The low end folds the tests into the Parts they
belong to. The high end splits Part 4 and Part 7 in two.

**The founder's touch points, by name:**

1. The canonical host decision (see the open questions).
2. The Cloudflare deploy credential, after the #3663 reset.
3. Two changes under `.depot/`: the digest check in `pre-deploy-verify.yml`
   and the path filters in `ci.yml` and `docker-cache.yml`. They can go in one
   PR or in two, so one or two merges. The gate replacement also changes
   `scripts/promote-status.mjs`, a high-tier file.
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
7. Whether Part 4 waits for #4020 slice 4, which the plan orders after the
   production switch (section 2). Or whether Part 4 starts with today's single
   pinned policy.
8. How the Worker is attached to each host: as a route on a record that still
   points at Railway, or as a custom domain whose record is the Worker's own.
   It decides whether the rollback has a gap (section 6).

Questions 2 to 5 are answered by reading Cloudflare's current documentation in
the first Part. None is answered here from memory.

## 10. Not verified

- Anything about Cloudflare product behaviour: Workers static assets limits,
  header control per file, compressed and markdown variants, rate limiting,
  log storage, and what removing a custom domain does to its DNS record.
- The size of the catalog, so the file count of the export after #4020 slice 4.
- Each "what it pins" claim in the section 5 table beyond the file names.
- Whether `Dockerfile.web.depot` gets the two slice 7 arguments.
- That Railway passes only the build arguments a Dockerfile declares. The repo
  does not say so.
- nginx defaults named in this page, from nginx's documentation and not from
  the repo or a running server: the 503 status of `limit_req`, the headers that
  `expires 1y` adds, no following of upstream redirects, and the use of
  `default_type` against the extension table.
- Whether Railway keeps a custom domain and its certificate attached while the
  host's DNS points at the Worker.
- The type nginx gives `/sw.js` (its block does not clear the types table),
  and the other rows that do not, on a newer `nginx:alpine`. All three
  Dockerfiles use the floating tag `nginx:alpine` (`Dockerfile.web:14`,
  `Dockerfile.web.railway:231`, `Dockerfile.web.depot:290`).
- That behind Railway's edge `$binary_remote_addr` is the edge's address.
- The trailing-slash redirect: the quoted rule is from nginx's documentation.
  That a regex location does not pre-empt it, that the `Location` is the
  location's own name plus the raw query, and that `/ingest/static` redirects
  to `/ingest/static/` (not only `/ingest`) come from nginx's source and were
  not run against nginx.
- That `expires` is inherited by a nested location. The `add_header` rule is in
  nginx's documentation (a block with no `add_header` inherits all of its
  parent's). The `expires` docs say nothing about inheritance; the test models
  it from nginx's source. The same holds for `default_type`, `charset` and
  `types`. `try_files` and the `proxy_*` directives are not modelled as
  inherited: the template's nested block sets its own `try_files` and has no
  proxy, and a change there fails the parity test instead.
- Limits of the model in `packages/customer-web-worker`. It translates `$` and
  `.` of the template's regular expressions the PCRE way (a final newline
  matches `$`; a carriage return matches `.`), but nothing else: `\Z`,
  possessive quantifiers and inline flags are not translated, and the template
  uses none. It does not model the 414 nginx sends for a request line over its
  buffer (8 KB by default). `gzip`, `gzip_types`, `gzip_vary`,
  `gzip_min_length`, `charset_types` and `listen` are pinned, not modelled:
  the test holds their exact current text, and an edit fails it until
  someone reads the Worker's table again. The parser reads a `#` that starts a
  token as a comment and keeps one inside quotes or inside a word, as nginx does.
- How the real assets binding answers a missing file. The handler treats a 404
  or a `text/html` answer from a `=404` location as missing. That the binding's
  fallback is `text/html`, and that it sends a content type on a real file, was
  not run. W.2 (the deploy step) must check both on a real Worker before any
  traffic. A request for an existing `.html` file under those locations would
  also answer 404 here; the template has none.
- Whether Cloudflare already appends the visitor to an inbound
  `X-Forwarded-For`. If it does, the Worker adds the address a second time.
- Whether `wrangler deploy` resets `vars` set in the dashboard back to the
  `.invalid` placeholders in `wrangler.jsonc`, unless `keep_vars` is set.
- Methods other than GET and HEAD on static locations. What they get depends on
  the assets binding. What nginx does there was not verified either.
- Part 3 (the proxies and the handler): nothing was run against a real nginx or
  a real Workers runtime. The escape set for a path rewritten after a
  `proxy_pass` URI is taken from memory of nginx's source. That nginx decodes
  `%2F` before it replaces the prefix is from nginx's documentation ("the part
  of a normalized request URI"). The defaults listed in section 1.7 are from
  nginx's documentation. That a `fetch` from a Worker can drop
  `CF-Connecting-IP`, that Cloudflare does not add it back, and what
  `redirect: "manual"` returns on workerd are not verified. The headers of the
  automatic slash redirect on `/__/auth` (the `always` ones are sent) follow
  from nginx's header filter and were not run.
