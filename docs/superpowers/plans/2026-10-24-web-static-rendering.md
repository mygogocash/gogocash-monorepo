# Web Static Rendering (Option B) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan slice by slice. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every public page of the customer web app (`apps/app`, served on gogocash.co) ships real HTML: its own text, title, description and canonical before any JavaScript runs, so Google (and the AdSense reviewer) sees a content site instead of one 18 KB shell. Private and money pages keep serving a neutral app shell that never carries member data.

**Decision context:** AdSense rejected gogocash.co on 2026-09-11 for "Low value content". Crawled as Googlebot today, every route answers the same SPA shell with 21-24 words, most routes carry the homepage title and `canonical https://gogocash.co/`, and the sitemap lists 10 URLs. On 2026-10-24 the founder chose option B (Expo Router static rendering) over extending the post-export stamping (`scripts/finalize-web-routes.mjs`) because B is the long-term fix.

**Verdict: viable with refactor.** The SDK 58 static export works out of the box: with only `web.output: "static"` it rendered all 100 routes with no crash. Shipping it safely is not a config flip, though. Three things have to land first: a hydration-safe first render in the root providers (a dark-mode visit keeps the light server styles with no error, and signed-in or English-locale visits throw the server HTML away), a CSP answer for per-page loader data, and an nginx routing change. Estimate: **13-16 engineering days**, in 9 slices behind a build-time switch that defaults off. The smallest viable path (Phase 1: slices 0, 1, 2, 3, 6 and 7, about 8-10 days) ships real HTML for the public pages that need no catalog data, with store pages falling back to the app shell. Phase 2 (slices 4, 5 and 8) adds store and category pages with catalog data and the content depth AdSense asks for.

**Architecture (recommended):** Static HTML for public routes, a neutral SPA shell for private routes, both from one `expo export`. A build-time switch `EXPO_WEB_OUTPUT=static|single` picks the mode. Store and category pages come from the public catalog API at build time (`generateStaticParams` plus static loaders). nginx serves `route.html`, returns real 404s, 301s trailing slashes, and carries per-route CSP hashes for loader data. Native builds stay as they are: web-only code lives in `+html.tsx`, `*.web.tsx` and a web-only module, and a check asserts the native bundle does not grow.

**Tech stack:** Expo SDK 58 (`expo` 58.0.7, `expo-router` 58.0.17, `@expo/cli` 58.1.6, `@expo/router-server` 58.0.11), React 19.3, react-native-web 0.21.4, Metro, nginx:alpine on Railway (`apps/app/Dockerfile.web.railway`), Vitest, Playwright 1.64 (`channel: "chrome"`).

## Global constraints

- Production web is built on Railway from `apps/app/Dockerfile.web.railway`. Every slice must keep `npm run export:web -w @gogocash/mobile` green in BOTH modes until slice 7 flips the default.
- Every inline `<script>` is sha256-pinned in `apps/app/nginx.conf.template` and recomputed by `apps/app/src/__tests__/web-csp.test.ts`. Never add `'unsafe-inline'` to `script-src` (#1264).
- First load must not regress against #3933 (890 KB cut). Measure with the throttled harness below. JS bytes on first load must stay within +2% of the SPA baseline.
- The native app must be unaffected: iOS and Android bundles must not change size beyond noise, and no native behaviour changes.
- Canonical host comes from `EXPO_PUBLIC_FRONTEND_URL`. The apex vs `app.` ranking host is still an open founder question; this plan does not decide it, and every URL it emits follows that variable.
- Tests the canonical way: `npm test -w @gogocash/mobile -- --run <file>`, `npm run test:render -w @gogocash/mobile -- --run <file>`, `npm run typecheck -w @gogocash/mobile`. Heavy commands (full suite, project tsc, lint, knip, push) go through the shared heavy lock.
- Copy: sentence case; every new English string gets Thai and Vietnamese overlays in `apps/app/src/messages/mobile-overlay.{th,vi}.json`, flagged for a native reviewer.

---

## What the docs say (Context7, Expo docs for SDK 58)

- `web.output` takes `single` (one `index.html`, no indexable HTML), `static` (an HTML file per route in `app/`, Expo Router only) or `server` (rendered per request, needs a server). Default `single`. Source: https://docs.expo.dev/versions/latest/config/app (`web.output`).
- Static output writes one HTML file per route, so dynamic routes need `generateStaticParams()`; each returned params object becomes a page. Source: https://docs.expo.dev/router/web/static-rendering ("Dynamic Routes", "generateStaticParams").
- `app/+html.tsx` customises the root document. It runs only in Node during export, has no DOM, cannot import global CSS, and in SDK 58 must render `headNodes` in `<head>` and `bodyNodes` after `children` from `useServerDocumentContext()`, or the page will not hydrate. Source: https://docs.expo.dev/router/web/static-rendering ("Root HTML") and https://docs.expo.dev/router/web/server-rendering ("Root HTML").
- Metadata: the docs say SDK 58 static output uses a streaming renderer, `expo-router/head` tags are no longer in the initial HTML, and `generateMetadata()` is the way to put a title and description in the exported file. Source: https://docs.expo.dev/router/migrate/sdk-57-to-58 ("Migrate static page metadata") and https://docs.expo.dev/router/web/static-rendering ("Meta tags").
- Data loaders run at `npx expo export` time with static output; the result is embedded in the HTML and in JSON files, the `request` argument is `undefined`, and data does not change until the next build. `createStaticLoader()` takes route params only. Source: https://docs.expo.dev/router/web/data-loaders.
- Async routes are stable and on by default on web in SDK 58 (`expo-router` plugin option `asyncRoutes`), and the plugin's `sitemap` option turns off the generated `/_sitemap` route (`node_modules/expo-router/plugin/build/withRouter.d.ts`).

**The installed packages disagree with the metadata docs.** In `@expo/cli` 58.1.6 the export calls `getStaticContent()` (`@expo/router-server/build/static/renderStaticContent.js`), which is `renderToString` plus react-helmet, and `exportStaticAsync.js` passes only `loader`, `hydrate` and `assets` to it, never `metadata`. Measured in the spike: `generateMetadata()` exports produced **no** title, description or canonical, while `expo-router/head` `<Head>` tags **did** land in the HTML. `MetroBundlerDevServer.js` line 424 carries `TODO(@hassankhan): Revisit if we support request-less generateMetadata() during SSG`. Slice 2 therefore renders head tags through `<Head>` and also exports `generateMetadata()` from the same data, and a post-export test asserts the tags are in every public file, so a CLI upgrade that switches renderers fails CI instead of silently dropping titles.

## Spike (branch `spike/expo-static-rendering`, local only)

Commits `d17449026` (app changes) and `9c5bb926d` (harness in `apps/app/spike-static-rendering/`), on top of origin/main `759b14cfb`. What it changed:

- `apps/app/app.config.js`: `web.output: "static"`, `["expo-router", { sitemap: false }]`.
- `apps/app/app/+html.tsx`: the `public/index.html` head (meta, icons, fonts link, AdSense account meta) plus its JSON-LD and LINE auth-return inline scripts, byte for byte, from `apps/app/src/web/indexHtmlInline.ts` (generated from `public/index.html`). `lang="th"`.
- `apps/app/src/web/RouteHead.tsx` (`<Head>` title, description, canonical, hreflang, OG, Twitter), `staticMetadata.ts` (`generateMetadata` helper fed by `PUBLIC_PAGE_METADATA`), `buildCatalog.ts` (build-time `/offer` pages and `/offer/<id>`).
- `app/shop/[id].tsx`: `generateStaticParams` from the catalog, a `createStaticLoader` that fetches the offer, and seeding of the `merchant` React Query key from `useLoaderData()`. `app/category/[name].tsx`: `generateStaticParams` from catalog categories.
- `src/i18n/LocaleProvider.tsx`: the Node render reads `"th"` as the document language, so the HTML and a guest's first client render pick the same locale.

Harness: `serve.mjs` (nginx-like `try_files`, the enforced CSP from the template plus extra hashes, gzip, `/__api` proxy to api-preview), `hydrate-check.mjs` (tags every server element, loads in Chrome, counts tagged nodes React adopted, collects CSP violations and React errors), `hydrate-diag.mjs` (dev build, full mismatch diffs), `perf-check.mjs` (4x CPU, 1.6 Mbps, 150 ms RTT, median of 3). Playwright ran fine in this worktree with `node_modules` cloned from the main checkout and `chromium.launch({ channel: "chrome" })`.

### Findings with evidence

**Works out of the box**

| Check | Evidence |
| --- | --- |
| Export with static output | 100 static routes rendered, exit 0, no `window`/`document`/`navigator` crash at import or render. Providers (auth guard, PostHog, consent, fonts, AdSense loader, i18n) all render in Node: web reads `Platform.OS === "web"` and `typeof window` guards, PostHog/AdSense/gtag start in effects, and `areLaunchFontsReady` never waits on web. |
| Real text before JS | Home 463, how-it-works 529, faqs 439, shop page 249, category 249 visible Thai characters in the HTML; the SPA shell has 0 on every route. |
| Shop page from catalog data | `/shop/<id>.html` for all 171 offers, title `Tiqets cashback \| GoGoCash`, canonical `https://gogocash.co/shop/68e360b7d1a55e0e7f455b86`, body `Tiqets เงินคืนสูงสุด 4.9% Travel ...` through the static loader. |
| Inline-script hash pins | JSON-LD `sha256-wvTQj+cW9BfC9UeIH/h1pERZW6Ea37h07BIyJ8irgo0=` and LINE bootstrap `sha256-33jwxP9FMs6SlRxrGDx5RO5DJ/4MJTWy4Fz7DdJH+Jc=` come out unchanged from `+html.tsx`; both are already pinned. |
| Guest hydration where no runtime data is involved | Home: 145 of 159 server elements adopted, no React error. FAQs: 114 of 114. Terms: 45 of 65, no error. Guest redirects match the SPA (`/activity` to `/`, `/wallet` to `/login`). |
| First load | Throttled median: text visible at **0.80-0.83 s static vs 11.8-12.3 s SPA**, FCP 0.82-0.88 s vs 11.5-11.8 s, JS transferred 2,058-2,116 KB vs 2,123-2,179 KB, HTML 17-27 KB vs 6 KB (gzip), load event 11.2-11.6 s vs 10.5-10.7 s. No font preloads added. Route chunks move from lazy to `defer` tags they were needed for anyway. |
| Native | `expo export --platform ios --platform android` succeeds with the spike. |

**Breaks or needs work**

| # | Finding | Evidence |
| --- | --- | --- |
| F1 | Dark-mode visits keep the light server styles, silently. React 19 does not patch attribute mismatches, and react-native-web styles are attributes. | Dark `prefers-color-scheme`, no React error, background `rgb(241, 241, 241)` on `/` and `/faqs` after hydration; the SPA paints `rgb(15, 17, 16)`. |
| F2 | Signed-in visits throw the server HTML away. | Fake session in `gogocash.mobile.session.v1`: React #418 on `/`; 3 of 159, 114, 65 server elements kept on `/`, `/faqs`, `/terms-of-service` (whole tree client-rendered). |
| F3 | A stored English locale does the same. | `gogocash.locale = "en"`: #418 on all three pages, 8 elements kept. |
| F4 | Runtime data the client has before hydration but the server did not snapshot. | Dev diffs: how-it-works payout line `จากนั้นถอนเงินได้ทางโอนเข้าบัญชีธนาคารหรือ LINE Pay` vs server `จากนั้นถอนเงินเข้ากระเป๋าคริปโตได้` (`usePublicCountries()` in `HowItWorksScreen.tsx`); category `6 ร้าน` vs `0 ร้าน`. Home SVG gradient ids differ (`gradientFillR54qsd6tlelmd` vs `gradientFillRkjbhkrmlqmt3`, attribute only). |
| F5 | Loader data is an executable inline script with a different hash on every page, so the CSP blocks it. | `<script id="expo-router-data">globalThis.__EXPO_ROUTER_LOADER_DATA__ = JSON.parse(...)` (`sha256-qfybAme6...` on one shop page). Browser: `Executing inline script violates ... script-src`; the shop route then kept 8 of 71 server elements. |
| F6 | One new constant inline script. | `<script type="module">globalThis.__EXPO_ROUTER_HYDRATE__=true;</script>`, `sha256-67fhrP0+BkBqmgGGXTtgiVO/9EQs3QruYNU/7fnRkI8=`. Without it the client uses `createRoot` (`expo/src/launch/registerRootComponent.web.tsx`), which is also how a neutral SPA shell is made. |
| F7 | `generateMetadata()` is ignored by this CLI; `<Head>` works (see "docs disagree" above). Without head tags the files ship `<title data-rh="true"></title>`. | `export-static4`: no title, description or canonical on any page; `export-static5` with `RouteHead`: all present. |
| F8 | nginx `try_files $uri $uri/ $uri.html /index.html` no longer fits the output. | Static output emits `spend.html` beside a `spend/` directory with no `index.html` (also `wallet`, `profile`, `quest`, `compare`), and `category/index.html`, `legal/index.html`, `withdraw/index.html`. With `$uri/` first, nginx picks the directory and has no index for `/spend` (expected 403 with autoindex off, **unverified**: no Docker daemon here, verify in slice 3). `/shops/` and every unknown path fall through to `index.html`, which is now the rendered home page, so they answer the home HTML with status 200 and hydrate into a mismatch. |
| F9 | Output extras. | `_sitemap.html` (gone with `sitemap: false`), `(tabs)/*.html` group variants, `dev/dual-pane-preview.html`, and literal templates such as `shop/[id].html`, `go/[code].html`, `quest/[questId].html`. |
| F10 | Private routes render a signed-out page. | `wallet.html` 66 visible characters (navigation only), `activity.html` empty. No member data (the Node render has no session), but the HTML is pointless and hydrates into a mismatch for members. |
| F11 | Content is still thin for AdSense. | `/shops` and categories render filters and `กำลังโหลด…` (store lists come from client queries); legal pages render the title only (#3933 moved legal text to on-demand chunks loaded by `useRuntimeLegalDocument`); FAQ answers are not in the DOM; the shop page has no brand description although `/offer/<id>` returns one. |
| F12 | Static-only code leaks into native bundles. | iOS Hermes bundle 16,279,085 vs 16,266,607 bytes on origin/main (+12.5 KB), Android +12.9 KB; strings from the loader/catalog code appear in the spike bundles and not in the baseline. The baseline is 3 commits newer, so treat the delta as indicative. |
| F13 | API quirk. | `/offer/<unknown id>` answers `200` with an empty body, not `404`; the loader failed the whole export with `Unexpected end of JSON input` until the build module treated an empty body as "no offer". |
| F14 | Node 26 storage warning. | `ExperimentalWarning: localStorage is not available because --localstorage-file was not provided` on every export: module-scope reads such as `globalThis.localStorage?.getItem` in `src/i18n/localeStorage.ts` run in Node. Harmless today, but a Node with a working `localStorage` would let the build machine's storage leak into HTML. |
| F15 | Category URLs use labels. | `/category/Health%20%26%20Beauty` becomes `category/Health & Beauty.html`; the API labels include `Shopping`, which is not in `/offer/get-category/list`. |
| F16 | Build cost. | Cold export (Metro `--clear`) with the full production catalog: **86 s**, 284 HTML files, 43 MB output (24.4 MB HTML, about 80 KB a page before gzip). SPA export: 43 s, 11 HTML files, 18 MB. Warm static exports: 11-18 s. Catalog: 171 offers (TH 99, VN 64, PH 75, MY 94, SG 81, ID 71, TW 61, JP 60), all 171 `/offer/<id>` reads in about 350 ms in parallel. |
| F17 | One-off. | The very first static export printed `Something prevented Expo from exiting, forcefully exiting now.`; not seen in the later logs checked. Watch for it in CI. |

## Blockers and how to clear each

1. **Hydration mismatches (F1-F4): a hydration-safe first render.** The client's first render must equal the static render: light theme, the HTML's locale (`<html lang>`), signed out, the build's region and consent defaults, no persisted query data. Add one `useHydrated()` signal (false during hydration, true after the first commit) and make ThemeProvider, LocaleProvider, the session snapshot hooks, `useCatalogCountry`, the consent banner and the persisted React Query cache read their stored values only once it is true. Members then see the static page for a frame and switch to their own state, which is a normal React update (attributes are patched), so F1's stuck styles go away. Slice 1.
2. **Loader data under the CSP (F5).** Recommended: a post-export step hashes every inline script in every emitted HTML file and writes an nginx `map` from the served file to its extra hash, included into the `script-src` header; a check fails the build if any inline script is not covered. It keeps Expo's official loader and the hash-pinning posture. Fallback if the map proves awkward on Railway: an nginx `sub_filter` that stamps a `$request_id` nonce on `<script id="expo-router-data">` with `'nonce-$request_id'` in `script-src`. Not recommended: `'unsafe-inline'`, or a home-grown JSON data block that bypasses `useLoaderData`. Slice 4.
3. **Head tags (F7).** `<Head>` through a shared `RouteHead`, plus `generateMetadata()` from the same source, plus a post-export assertion. Slice 2.
4. **nginx routing (F8-F10).** `try_files $uri $uri.html $uri/index.html =404` for HTML; `error_page 404 /+not-found.html` with a real not-found page; a relative 301 from `/x/` to `/x`; 404 for `/(` group paths and `/dev/`; private routes and unknown dynamic ids answer a neutral SPA shell (no hydrate flag, `noindex`). Slice 3.
5. **Native isolation (F12).** Static-only code in `app/+html.tsx`, route files split as `*.web.tsx` where they add loaders or params, and `src/web/*.web.ts` with native stubs. Slice 6.

None of these needs a framework upgrade or a router rewrite. They are contained changes in the root providers, nine public route files, two post-export scripts, nginx and the Dockerfile.

## Recommended architecture

```
expo export (EXPO_WEB_OUTPUT=static)
  ├─ build-time catalog (public API, no session) ─► generateStaticParams / static loaders
  ├─ public routes  ─► route.html with real text + RouteHead (title, description, canonical, hreflang, OG)
  ├─ private routes ─► replaced by the neutral SPA shell (empty #root, no hydrate flag, noindex)
  └─ post-export: finalize-static-routes.mjs
        ├─ write _shell.html, swap private routes onto it, drop (group)/ and dev/ files
        ├─ csp-route-hashes.conf (per-file loader-data hashes) + coverage check
        └─ sitemap.xml from the emitted public files
nginx: $uri → $uri.html → $uri/index.html → per-prefix shell for dynamic ids → 404 page
```

- **Public static routes:** `/`, `/shops`, `/discover`, `/brand`, `/category`, `/category/<slug>`, `/shop/<id>`, `/how-it-works`, `/faqs`, `/legal`, `/legal/<slug>`, `/privacy-notice`, `/terms-of-service`, `/coupons`, `/quest` (public view). The final list is slice 2's first step and is pinned by a test against `XML_SITEMAP_PATHS`.
- **Private routes:** every `PROTECTED_SCREEN_NAMES` entry in `app/_layout.tsx`, the self-guarded tabs (`/wallet`, `/profile`, `/favorite`), auth and onboarding (`/login`, `/register`, `/onboarding`, `/auth/*`, `/account-setup`), money flows (`/withdraw/*`, `/method/*`, `/spend*`, `/billing`, `/subscription`, `/commerce/*`) and GoGoTrack. They get the SPA shell: no member data can ever be in their HTML, and nothing hydrates into a mismatch.
- **Dynamic ids not known at build time** (a shop added after the deploy, `/quest/<id>`, `/gototrack/merchant/<id>`): nginx answers the SPA shell with status 200, as today. The next build makes them static.
- **Freshness:** HTML carries build-time rates; the client refetches after hydration as today. Rebuild cadence is an open decision (nightly Railway redeploy, or redeploy on catalog change).
- **Build-time API:** `STATIC_CATALOG_API_URL` (server-only, not `EXPO_PUBLIC_`) defaults to `EXPO_PUBLIC_API_URL`. A failed catalog read fails the build, so Railway keeps the previous deployment instead of shipping empty store pages.
- **Stamping scripts:** `finalize-web-routes.mjs`, `webRouteHtml.mjs` and the per-route stamping stay as the `single`-mode path until slice 7 flips the default, then are deleted in slice 8. `PUBLIC_PAGE_METADATA` becomes the copy source for `RouteHead` (moved to a `.ts` module both Metro and the Node 26 scripts can import).

## Slices

Each slice is one PR. Order: 0, 1, 2, 3, 6, 7 (Phase 1, production flips to static at 7), then 4, 5, 8 (Phase 2). Until slice 7 the switch defaults to `single`, so nothing reaches members early. Effort is engineering days including tests.

### Slice 0: the switch, the root document and the hash pin (1 day)

- `app.config.js`: `web.output` from `process.env.EXPO_WEB_OUTPUT === "static" ? "static" : "single"`; `["expo-router", { sitemap: false }]`.
- `app/+html.tsx` (web only) with the `public/index.html` head and both inline scripts from one module, `src/web/indexHtmlInline.ts`, that `public/index.html` is checked against.
- `nginx.conf.template`: pin `sha256-67fhrP0+BkBqmgGGXTtgiVO/9EQs3QruYNU/7fnRkI8=`; `web-csp.test.ts` computes hashes from the module and the exported files, not only from `public/index.html`.
- `export:web` picks `finalize-web-routes.mjs` (single) or a stub `finalize-static-routes.mjs` (static) by the same variable.

**Acceptance criteria**
- [ ] `EXPO_WEB_OUTPUT` unset: `npm run export:web` output is byte-identical to origin/main except `env-manifest.json` timestamps.
- [ ] `EXPO_WEB_OUTPUT=static npm run export:web` exits 0 and emits an HTML file per public route with `lang="th"`, the JSON-LD and LINE scripts, and no `_sitemap.html`.
- [ ] `web-csp.test.ts` fails if any inline script in `+html.tsx` or the hydrate flag drifts from its pin.

### Slice 1: hydration-safe first render (3-4 days, the critical slice)

- `src/hydration/useHydrated.ts`: false until the first client commit after `hydrateRoot`, true immediately for `createRoot` (SPA shell, native).
- ThemeProvider: resolved scheme is `light` until hydrated (fixes F1). LocaleProvider: `<html lang>` until hydrated, then the stored or device locale (F3); guard every storage read with `typeof window !== "undefined"` (F14). Session snapshot and `useAuthGuardSession`: signed-out until hydrated on a hydrating page only, keeping today's synchronous behaviour for the SPA shell and native, so `Stack.Protected` stays correct on private routes (F2). Region and consent banner: build defaults until hydrated. Persisted React Query data: not restored until hydrated (F4).
- Stable SVG gradient ids (`useId`) in the gradient component behind the home banner.
- Filter React's recoverable hydration errors (#418, #423, #425) into one analytics event with the route, not into Error Tracking noise.

**Acceptance criteria**
- [ ] Render tests: each provider returns the static value on the hydrating first render and the stored value after the effect, for theme, locale, session, region and consent.
- [ ] Playwright (`hydrate-check.mjs` scenarios `guest`, `dark`, `signedin`, `en`) on `/`, `/faqs`, `/how-it-works`, `/terms-of-service`: zero #418/#423/#425, at least 90% of tagged server elements adopted, dark-mode background equals the SPA's `rgb(15, 17, 16)` after load.
- [ ] Native and SPA-shell behaviour unchanged: existing auth-guard and locale render tests pass without edits.

### Slice 2: per-route head and the public route list (1-1.5 days)

- `src/web/RouteHead.tsx` (title, description, canonical, hreflang th/en/x-default, OG, Twitter, optional `noindex`) and `generateMetadata()` exports fed from the same copy (moved from `scripts/webPublicContent.mjs` to a `.ts` module).
- `RouteHead` on every public route; English titles as today, Thai body. Copy for `/how-it-works` and `/faqs` added with TH/VI overlays where the strings are user-visible.
- Post-export test: every public HTML file has exactly one non-empty `<title>`, one description and one canonical equal to `EXPO_PUBLIC_FRONTEND_URL` + path (no trailing slash, except `/`).

**Acceptance criteria**
- [ ] The post-export test passes for all public files and fails on a file with an empty title (proved with a deliberate break).
- [ ] After hydration, `document.title` still equals the route's title on `/faqs` and `/shops` (the spike showed `""` where `RouteHead` was missing).
- [ ] No public file carries `canonical https://gogocash.co/` unless it is the home page.

### Slice 3: nginx routing, 404s and the private shell (1.5 days)

- `finalize-static-routes.mjs`: write `_shell.html` (an exported page with `#root` emptied, the hydrate flag removed, `noindex` added), copy it over every private route file, delete `(group)/` and `dev/` files and literal `[param].html` templates.
- `nginx.conf.template` (static mode): `try_files $uri $uri.html $uri/index.html =404`; `error_page 404 /+not-found.html` with a designed not-found page; `rewrite ^/(.+)/$ /$1 permanent` (relative, `absolute_redirect off` is already set); per-prefix `location` blocks that fall back to `_shell.html` for dynamic ids; 404 for `/(` and `/dev/`. Keep the markdown-twin and smart-link blocks as they are.
- Verify with the real image: `docker build -f apps/app/Dockerfile.web.railway` and curl each case, or an nginx container in CI.

**Acceptance criteria**
- [ ] curl against the built image: `/spend`, `/wallet`, `/category`, `/legal` answer 200 with the right file; `/shops/` answers 301 to `/shops`; `/garbage` answers 404 with the not-found page; `/(tabs)/shops` and `/dev/dual-pane-preview` answer 404.
- [ ] `/activity` and `/wallet` HTML contain no rendered markup inside `#root` and no hydrate flag; members land on their page with no React error.
- [ ] `/shop/<id-not-in-build>` answers 200 with the shell and renders the live shop after JS.

### Slice 4: catalog pages with build-time data (3 days)

- `src/web/buildCatalog.web.ts`: paged `/offer` read, `/offer/<id>` read that treats an empty `200` as missing (F13), one in-memory cache per export, `STATIC_CATALOG_API_URL`.
- `app/shop/[id].web.tsx`: `generateStaticParams`, static loader, query seeding keyed exactly as `resolveCustomerAccountResourceQueryKey` builds it. Same for `/category/<slug>` (decide label vs slug URLs first, F15), `/shops`, `/category` and `/brand` (seed the `brandCatalog` and category resources).
- `finalize-static-routes.mjs`: hash every inline script per file, write `csp-route-hashes.conf` (`map` keyed by the served file), fail if any inline script is uncovered; Dockerfile copies it into `/etc/nginx/conf.d/` outside the envsubst template.
- `sitemap.xml` from the emitted public files.

**Acceptance criteria**
- [ ] Every catalog offer has `/shop/<id>.html` with the brand name and rate in the body and a matching title; `/shops` lists every store name in the HTML.
- [ ] Browser on a shop page: no CSP violation for `expo-router-data`, no #418, at least 90% of server elements adopted.
- [ ] Killing the catalog API during the build fails `export:web` with a clear message.
- [ ] `sitemap.xml` contains every public static URL and no private one.

### Slice 5: content depth (2 days)

- Legal documents: render the text into the HTML through `React.lazy` and `Suspense` so hydration keeps the server text while the chunk loads, keeping #3933's bundle split (no legal text back in the shared bundle).
- FAQs: answers present in the DOM (collapsed visually, not unmounted).
- Shop page: the brand description from `/offer/<id>` (sanitised), the how-it-works steps link, and the tracking terms already shown.
- How-it-works and home: internal links to `/shops`, categories and `/faqs` as real `<a href>` elements.

**Acceptance criteria**
- [ ] `/terms-of-service` and `/privacy-notice` HTML contain the full document text; the first-load JS of `/` does not grow (perf harness).
- [ ] `/faqs` HTML contains every answer.
- [ ] A shop page with an API description shows it in the HTML; HTML in descriptions is sanitised (test with a `<script>` payload).

### Slice 6: native isolation (0.5-1 day)

- Move loaders, `generateStaticParams` and catalog code into `*.web.tsx` / `*.web.ts`; native resolves the plain files.
- A script compares iOS and Android `expo export` bundle sizes with the merge base and fails above 1 KB growth for this work.

**Acceptance criteria**
- [ ] `expo export --platform ios --platform android` bundle sizes within 1 KB of the merge base.
- [ ] No string from the build-catalog module in the Hermes bundles.

### Slice 7: Railway rollout behind the switch (1 day plus soak)

- `Dockerfile.web.railway`: `ARG EXPO_WEB_OUTPUT=single`, `ARG STATIC_CATALOG_API_URL`, the nginx map include; document both in `docs/railway-env-matrix.md` and the kill-switch runbook (the inventory guard reads them).
- Preview first (`preview.gogocash.co`, `EXPO_WEB_OUTPUT=static`): perf harness against production-like Brotli, Playwright scenarios, Search Console URL inspection of 5 URLs, 3-day soak watching PostHog for the hydration event and Error Tracking.
- Production: set the variable on the production web service and redeploy.

**Acceptance criteria**
- [ ] Preview: Googlebot fetch (`curl -A Googlebot`) of `/`, `/shops`, `/shop/<id>`, `/how-it-works`, `/faqs` returns distinct titles, canonicals and real text.
- [ ] Preview throttled first load: text visible under 1.5 s; first-load JS within +2% of the SPA on the same commit.
- [ ] Rollback rehearsed on preview: unset the variable, redeploy, and the SPA shell is back (and Railway's previous-deployment rollback restores it instantly).

### Slice 8: clean-up (0.5 day)

- Delete `finalize-web-routes.mjs`, `webRouteHtml.mjs`, their tests and the `single` branches once production has run static for two weeks with no rollback.

**Acceptance criteria**
- [ ] knip and the full suite green with the stamping code removed; `export:web` has one path.

## Rollout and rollback

- **Switch:** `EXPO_WEB_OUTPUT` (build time, server-only, not inlined into the bundle). Default `single` until slice 7. Per environment: preview first, production after the soak.
- **Rollback:** Railway "rollback to previous deployment" (instant), or unset the variable and redeploy. A static build's export step takes about twice as long as today's (86 s vs 43 s locally, cold), because Metro also bundles the Node render bundle. No data migration, no API change, no native release, no OTA.
- **Success signals:** Search Console indexed pages and "Alternate page with proper canonical tag" count; Googlebot fetch shows real text; PostHog hydration-error event near zero; first-load timings from the harness.
- **Failure signals:** hydration-error event above 1% of web sessions, a CSP violation report for an inline script, a jump in `/login` bounces, Error Tracking issues tagged web after the flip.

## Risks

- **Expo renderer change.** A CLI update could move exports to the streaming renderer the docs describe, dropping `<Head>` tags. Mitigated by exporting `generateMetadata()` too and by the slice 2 post-export test. Pin `@expo/cli` and `@expo/router-server` minors while this lands.
- **Hydration regressions from new features.** Any new provider that reads storage during render reintroduces F1-F4. Slice 1 adds a lint-style test that fails when a provider under `AppProviders` reads `localStorage` outside `useHydrated`.
- **Build coupled to the API.** A catalog outage blocks deploys. Accepted on purpose (better than empty store pages); an override variable can build with an empty catalog for an emergency deploy.
- **Stale rates in HTML** between deploys; the client corrects them after hydration. A rebuild cadence decision is open.
- **Thin content remains thin.** Static HTML exposes what the pages say; AdSense may still want more original text than rates and logos. Slice 5 and the content work below address it.
- **HTML weight.** Pages grow from 6 KB to 17-27 KB gzip; first-load JS is unchanged. Acceptable, watched by the slice 7 criterion.

## Open decisions for the founder

1. Ranking host: apex `gogocash.co` or `app.gogocash.co` (unchanged question; canonicals follow `EXPO_PUBLIC_FRONTEND_URL`).
2. Category URLs: keep labels (`/category/Health%20%26%20Beauty`) or move to slugs (`/category/health-beauty`) with redirects. Recommendation: slugs.
3. Rebuild cadence for catalog freshness: nightly redeploy or on catalog change. Recommendation: nightly.
4. HTML language: Thai-first HTML for every visitor (matches `web.lang: "th"` and today's guest default) with English after hydration for members who chose it. Recommendation: yes; per-locale URLs (`/en/...`) are a later SEO project.

## AdSense follow-up

1. After slice 7 reaches production, submit the new `sitemap.xml` in Search Console and request indexing for the home page and the top 10 store pages.
2. Wait until Search Console shows the store and content pages indexed on their own canonicals (typically 1-3 weeks), and a Googlebot fetch shows real text.
3. Request AdSense review again from the AdSense Sites page. If it is rejected again for content, the next lever is original editorial text (store guides, cashback explainers in Thai), which this plan makes indexable but does not write.
