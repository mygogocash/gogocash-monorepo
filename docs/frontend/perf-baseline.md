# Frontend performance baseline

This page records how much JavaScript the customer web app (`app.gogocash.co`) and the admin send on a first visit. It is the starting point for the budgets in #3359 and for the bundle metrics of the shared-components epic #3343. It only measures; nothing was changed to get these numbers.

Every number comes from one commit of `main`, `2f54bbfb3`, built on 1 Nov 2026 with the commands and flags listed under [How the numbers were made](#how-the-numbers-were-made). There are two exceptions: the production comparison under [What every page downloads first](#what-every-page-downloads-first), which names the commit it saw, and the 23 Oct raw baseline quoted for context under [The whole export](#the-whole-export).

## Summary

| Measure | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| Customer web, Home, first load | 9,135 KB | 2,679 KB | 1,655 KB |
| Customer web, the scripts in `index.html` that every page loads first | 8,834 KB | 2,573 KB | 1,581 KB |
| Customer web, every JavaScript file in the export (114 files) | 12,229 KB | 3,612 KB | 2,287 KB |
| Admin, JavaScript that all 101 pages share | 930 KB | 290 KB | 252 KB |
| Admin, median page, first load | 1,000 KB | 312 KB | 272 KB |
| Admin, heaviest page (`/withdraw/[id]`), first load | 1,587 KB | 471 KB | 406 KB |

- **Icon library on the customer web:** yes, per icon. The web bundle holds 158 of the 1,512 icons in `phosphor-react-native`, the ones the app imports, and not the package's entry point.
- **`@expo/ui` on the customer web:** yes, by mistake: 98 KB raw from 110 `@expo/ui` modules ship in the file every page loads first, pulled in by `apps/app/src/liveactivity/clickoutLiveActivity.widget.tsx`, which has no platform suffix.
- **Admin redesign:** Pages that have a redesigned version import both versions, so both download today with the switch off; the redesign is 3.3% to 13.7% of those pages' first-load JavaScript (4.0% to 8.6% on the key pages below; the most is `/withdraw/[id]`, 218 KB of its 1,587 KB). Switching the redesign on changes first-load JavaScript by at most 3 bytes on any page. It does change what loads later: the old dashboard lazy-loads ApexCharts (1,023 KB), and the redesigned one never does.

Units: 1 KB is 1,000 bytes and 1 MB is 1,000,000 bytes. "Raw" is the size of the file. "gzip" and "Brotli" are the bytes a browser receives, compressed the way production compresses them (see [Compression](#compression-as-production-serves-it)). Every current browser accepts Brotli, so a visitor receives the Brotli figure on the customer web. On the admin, the server sends the gzip figure.

## How the numbers were made

### Source, machine and tools

| Item | Value |
| --- | --- |
| Commit | `2f54bbfb3cef020094535621c4498cac39bb41d7` on `main` ("test(app): settle effects before the persist-retry click (#4988)"), committed 1 Nov 2026, 11:21 ICT |
| Measured | 1 Nov 2026, 12:25 to 12:51 ICT |
| Machine | Apple M5 Pro, 18 cores, 48 GB memory, macOS 27.2 |
| Node.js and npm | v26.13.0 and 11.20.0 |
| Customer web toolchain | Expo 58.0.7, Expo CLI 58.1.6, `@expo/metro-config` 58.0.11, react-native-web 0.21.4, React 19.3.0 |
| Admin toolchain | Next.js 16.4.2 with Turbopack, `@mui/material` 9.5.0, `@mui/x-data-grid` 9.15.0, ApexCharts 7.9.1, Recharts 3.10.1, flatpickr 4.6.13 |
| Page loads | Google Chrome 156.0.8078.80, headless, driven by Playwright 1.64.1 |
| Build times | Customer web 11 s; admin 15 s; admin with the redesign switched on 3 s. 1-minute load average when each build started: 3.09 (customer web), 18.8 (admin), 13.91 (admin, redesign on), on 18 cores. |

Sizes do not depend on the machine or its load. Build times do; they are listed only as a guide for the CI job in #3359.

The customer web export started without a Metro transform cache: `metro-cache` in the system temp folder was created during that build (1 Nov 2026, 12:26 ICT). The admin build started without a Turbopack cache: `apps/admin/.next/cache/turbopack` was created during it (1 Nov 2026, 12:27 ICT). Next.js 16.4.2 keeps that cache by default (`turbopackFileSystemCacheForBuild` is true in its defaults), so the second admin build reused it, which is why it took 3 s. A warm cache cannot change the sizes on this page: both caches are keyed by their inputs (file contents, build settings and the inlined variables), and every size here is read from the files the build wrote. As a check, every one of the 12 customer web modules that reads a build variable with a distinctive value (22 reads in all) carries this build's value, so none came from a cache entry built with other values. On the admin, the two builds differ in exactly the place the switch is inlined (shown under [First-load JavaScript per key page](#first-load-javascript-per-key-page)), so the reused cache recompiled what the changed variable touches and nothing else.

### Compression, as production serves it

| App | Brotli | gzip | Where this is set |
| --- | --- | --- | --- |
| Customer web | A precompressed copy of every JavaScript bundle of 1,024 bytes or more, quality 11, text mode. nginx sends it to browsers that accept Brotli. CSS has no Brotli copy, so those browsers get gzip for CSS. | nginx compresses on the fly at level 1 for responses of 1,024 bytes or more. The template sets `gzip on` and no `gzip_comp_level`, so nginx's default level applies. | `apps/app/scripts/precompress-web-assets.mjs`, `apps/app/nginx.conf.template`, #3932 |
| Admin | The Next.js server does not send Brotli. The column is a reference for what Brotli would save. | The Next.js server compresses its own responses (the `compression` middleware bundled in Next.js): gzip at zlib's default level 6 for responses of 1,024 bytes or more. | `next/dist/server/lib/router-server.js` in Next.js 16.4.2 |

This page computes the same encodings with Node's zlib and the same settings; a file under 1,024 bytes counts at its raw size. On the customer web, Cloudflare passes the origin's encoding through (#3932); production showed `content-encoding: br` on its bundles on 26 Oct (#3929). The admin's path through Cloudflare was not checked.

### Customer web build

Run from `apps/app`. It is the script the production image runs (`apps/app/Dockerfile.web.railway`, chosen by `apps/app/railway.json`):

```sh
cd apps/app
# environment: the variables in the table below
npm run export:web
# which runs:
#   npm run prepare:web-metadata
#   && NODE_PATH=./node_modules expo export --platform web --source-maps --output-dir "$WEB_EXPORT_DIR"
#   && node scripts/finalize-web-routes.mjs --output-dir "$WEB_EXPORT_DIR"
```

Flags are the values of the `app-web-production` target in `docker-bake.hcl`, the repository's record of the production flags, plus the `ARG` defaults in `apps/app/Dockerfile.web.railway` for the flags that target does not set. Railway builds the production image with its own service variables, which this page did not read; a flag set differently there would change some bytes.

| Variable | Value |
| --- | --- |
| `NODE_OPTIONS` | `--max-old-space-size=4096` |
| `EXPO_PUBLIC_WEB_BUILD_HOSTED` | `1` |
| `EXPO_PUBLIC_API_URL` | `https://api.gogocash.co` |
| `EXPO_PUBLIC_APP_ENV` | `production` |
| `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE` | `backend` |
| `EXPO_PUBLIC_FRONTEND_URL` | `https://app.gogocash.co` |
| `EXPO_PUBLIC_POSTHOG_HOST` | `https://us.i.posthog.com` |
| `EXPO_PUBLIC_EAS_PROJECT_ID` | `0039c25f-f88e-491d-8da9-85b8d6e66558` |
| `EXPO_PUBLIC_ENABLE_GOGOPASS` | `0` |
| `EXPO_PUBLIC_ENABLE_REWARDED_ADS` | `0` |
| `EXPO_PUBLIC_ENABLE_GOTOTRACK` | `1` |
| `EXPO_PUBLIC_ENABLE_GOLINK` | `1` |
| `EXPO_PUBLIC_GOLINK_COMING_SOON` | `0` |
| `EXPO_PUBLIC_ENABLE_CREDIT_SCORE` | `0` |
| `EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS` | `0` |
| `EXPO_PUBLIC_ENABLE_SPEND` | `1` |
| `EXPO_PUBLIC_ENABLE_COMPARE` | `1` |
| `EXPO_PUBLIC_ENABLE_WEBMCP` | `0` |
| `EXPO_PUBLIC_ENABLE_GOLINK_SERVER_RESOLVER` | `1` |
| `EXPO_PUBLIC_DESIGN_MIX` | `""` (empty) |
| `RAILWAY_GIT_COMMIT_SHA` | `2f54bbfb3cef020094535621c4498cac39bb41d7` |
| `EXPO_PUBLIC_ENABLE_REFERRAL_REWARD` | `0` |
| `EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E` | `0` |
| `EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS` | `0` |
| `EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY` | `0` |
| `EXPO_PUBLIC_ENABLE_HOME_WIDGETS` | `0` |
| `EXPO_PUBLIC_ENABLE_DAILY_CHECKIN` | `0` |
| `EXPO_PUBLIC_ENABLE_HOME_V2_MORE_FEED` | `0` |
| `EXPO_PUBLIC_ENABLE_FLASH_SALE` | `0` |
| `EXPO_PUBLIC_ENABLE_FLOATING_WIDGET` | `0` |
| `EXPO_PUBLIC_ENABLE_CHAT_HUB` | `0` |
| `EXPO_PUBLIC_ENABLE_SUPPORT_CHAT` | `0` |
| `EXPO_PUBLIC_VAPID_PUBLIC_KEY` | `""` (empty) |
| `EXPO_PUBLIC_LIFF_ID` | fake placeholder |
| `EXPO_PUBLIC_FIREBASE_API_KEY` | fake placeholder |
| `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN` | fake placeholder |
| `EXPO_PUBLIC_FIREBASE_PROJECT_ID` | fake placeholder |
| `EXPO_PUBLIC_FIREBASE_APP_ID` | fake placeholder |
| `EXPO_PUBLIC_POSTHOG_KEY` | fake placeholder |
| `EXPO_PUBLIC_GA4_MEASUREMENT_ID` | fake placeholder |
| `EXPO_PUBLIC_SENTRY_DSN` | fake placeholder |
| `EXPO_PUBLIC_REVENUECAT_WEB_API_KEY` | fake placeholder |
| `EXPO_PUBLIC_TELEGRAM_BOT_USERNAME` | fake placeholder |
| `EXPO_PUBLIC_TELEGRAM_BOT_ID` | fake placeholder |
| `WEB_EXPORT_SOURCE_MAPS` | `1` |
| `WEB_EXPORT_DIR` | `<scratch folder outside the repo>` |
| `EXPO_NO_TELEMETRY` | `1` |

Three differences from the production image. None of them changes which files a page loads:

1. `WEB_EXPORT_SOURCE_MAPS=1` keeps source maps, which the module breakdown needs. The `//# sourceMappingURL` and `//# debugId` lines this adds to each bundle were removed before sizing, so the sizes match a build without maps.
2. The build keys that are secrets in the deploy pipeline (`EXPO_PUBLIC_LIFF_ID`, `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID`, `EXPO_PUBLIC_POSTHOG_KEY`, `EXPO_PUBLIC_GA4_MEASUREMENT_ID`, `EXPO_PUBLIC_SENTRY_DSN`, `EXPO_PUBLIC_REVENUECAT_WEB_API_KEY`, `EXPO_PUBLIC_TELEGRAM_BOT_USERNAME`, `EXPO_PUBLIC_TELEGRAM_BOT_ID`) were set to fake placeholders of similar length, so the same start-up code runs in the page loads. Each is a short string inlined into the bundle.
3. `WEB_EXPORT_DIR` wrote the export outside the repository, so the working tree stayed clean.

### Admin builds

Run from `apps/admin`. These are the steps of `npm run build:standalone` in `apps/admin/Dockerfile` (the file `apps/admin/railway.json` builds), called directly, with the build arguments of the `admin-production` target in `docker-bake.hcl`. As for the customer web, Railway's own service variables were not read.

```sh
cd apps/admin
# environment: the variables in the table below
node scripts/write-env-manifest.mjs
node ../../node_modules/next/dist/bin/next build --analyze
# second build: NEXT_PUBLIC_ADMIN_DESIGN_MIX=all, without --analyze
```

| Variable | Value |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | `https://api.gogocash.co` |
| `NEXT_PUBLIC_APP_URL` | `https://app.gogocash.co` |
| `NEXT_PUBLIC_ENABLE_CREDIT_SCORE` | `false` |
| `NEXT_PUBLIC_ENABLE_GOGOPASS` | `true` |
| `RAILWAY_GIT_COMMIT_SHA` | `2f54bbfb3cef020094535621c4498cac39bb41d7` |
| `NEXT_PUBLIC_QUEST_STEPPER_ENABLED` | `""` (empty) |
| `NEXT_PUBLIC_ENABLE_WEBMCP` | `""` (empty) |
| `STANDALONE` | `1` |
| `NEXT_TELEMETRY_DISABLED` | `1` |
| `NODE_ENV` | `production` |
| `NEXT_PUBLIC_ADMIN_DESIGN_MIX` | `""` (empty, as in production); `all` in the second build |

- `--analyze` turns on the analyzer built into Next.js 16.4.2. It runs after the chunks are written and only adds files under `.next/diagnostics/analyze`. This page uses it to split each page's bytes by package.
- A second build changed one variable, `NEXT_PUBLIC_ADMIN_DESIGN_MIX=all`, to measure the pages with the redesign switched on. It did not use `--analyze`.
- The repository's `npm run analyze` (`ANALYZE=true` with `@next/bundle-analyzer`) produces no report under Turbopack, the default bundler since Next.js 16: the package prints a warning and returns the config unchanged. `next build --analyze` takes its place.
- `next build` no longer prints sizes in its route table. Turbopack builds write them to `.next/diagnostics/route-bundle-stats.json` instead. For each page, that file lists the shared `rootMainFiles` plus the client files of every layout above the page and of the page itself. Next.js renders a script tag for each of those files, so this is the JavaScript a browser downloads before the page runs. The file also lists the `not-found` and `global-error` client files for every page, and the page's HTML carries their script tags too, so they are counted. The files only those two list come to 63 KB on 95 pages, 107 KB on `/error-404`, 251 KB on `/signin`, `/accept-invite`, `/forgot-password` and `/reset-password` (25.1% of `/signin`), and 293 KB on `/signup`.

## Customer web

### First-load JavaScript per page

| Page | Route file | Files | Raw | gzip | Brotli |
| --- | --- | ---: | ---: | ---: | ---: |
| Home, `/` | `apps/app/app/(tabs)/index.tsx` | 6 | 9,135 KB | 2,679 KB | 1,655 KB |
| Brand page, `/shop/[id]` | `apps/app/app/shop/[id].tsx` | 6 | 9,104 KB | 2,663 KB | 1,644 KB |
| Wallet, `/wallet` | `apps/app/app/(tabs)/wallet.tsx` | 7 | 8,965 KB | 2,619 KB | 1,615 KB |
| Sign-in, `/login` | `apps/app/app/login.tsx` | 6 | 8,926 KB | 2,606 KB | 1,605 KB |

How these were measured: each page was opened once in headless Chrome against the local export, served the way production nginx serves it, with an empty cache and a phone-sized window (390 by 844 pixels, Thai locale). Every request to another host was blocked, so no API data, ads, analytics or web fonts loaded. A page counted as loaded when no new script had started for 8 seconds; the row lists every JavaScript file the page requested until then. All four pages completed this check. The pages ran without API data, so each showed its empty or offline state (the brand page rendered its offline error card); code that a page loads only after its data arrives is not in these numbers.

Notes:

- Wallet was measured signed out. The page loaded its own route file, then sent the visitor to sign-in (`/login?callbackUrl=%2Fwallet`), so the row also counts `login-9477299a.js`. A signed-in first visit skips that step; the prediction for it is 8,965 KB raw, 2,619 KB gzip and 1,615 KB Brotli (6 files).

### What every page downloads first

`index.html` lists these scripts. Every page downloads and runs them before it shows anything.

| File | Raw | gzip | Brotli |
| --- | ---: | ---: | ---: |
| `__expo-metro-runtime-8c088df8.js` | 3.8 KB | 1.6 KB | 1.4 KB |
| `__common-45375e28.js` | 7,719 KB | 2,219 KB | 1,348 KB |
| `entry-35bc268e.js` | 1,111 KB | 352 KB | 232 KB |
| **Total** | **8,834 KB** | **2,573 KB** | **1,581 KB** |

For comparison, production (`app.gogocash.co`, commit `3a9b7b6b2e3d`, built 28 Oct 2026) transferred 1,560 KB for its `index.html` scripts on 1 Nov 2026, 12:27 ICT: `__expo-metro-runtime-8c088df8.js` 1.6 KB (gzip), `__common-93f5962e.js` 1,326 KB (br) and `entry-4527e10d.js` 232 KB (br). Production runs a different commit, so its files are not identical to this build's. `__expo-metro-runtime-8c088df8.js` came back gzip: Cloudflare still holds the copy it cached before #3932, and it moves to Brotli when the file's hash changes.

`index.html` links no stylesheet from the export.

### The whole export

| Measure | Value |
| --- | --- |
| JavaScript files | 114 |
| JavaScript, raw / gzip / Brotli | 12,229 KB / 3,612 KB / 2,287 KB |
| CSS files, raw / gzip | none in the export |
| Raw baseline committed on 23 Oct (#3933, `apps/app/scripts/baselines/web-bundle-baseline.json`) | 113 files, 11,938 KB |

The 23 Oct file came from `npm run measure:bundle`, which runs `expo export` with whatever environment the shell has and none of the production flags above, so it is listed for context only. Against it, this build has 1 more file and 291 KB more raw JavaScript.

The largest files in the export:

| File | In `index.html` | Raw | Brotli | Largest contents |
| --- | --- | ---: | ---: | --- |
| `__common-45375e28.js` | Yes | 7,719 KB | 1,348 KB | App code, `apps/app/src/messages/` 801 KB; App code, `apps/app/src/screens/` 675 KB; `react-native-reanimated` 668 KB |
| `entry-35bc268e.js` | Yes | 1,111 KB | 232 KB | `expo-router` 440 KB; `react-native-web` 309 KB; `react-dom` 209 KB |
| `Purchases-708a5be0.js` | No | 1,095 KB | 200 KB | `@revenuecat/purchases-js` 1,095 KB |
| `index-96ccc1d2.js` | No | 388 KB | 62 KB | `@firebase/auth` 214 KB; `@react-native-firebase/auth` 69 KB; `@firebase/util` 36 KB |
| `currentPrivacyNoticeMarkdown-843c36ed.js` | No | 256 KB | 26 KB | App code, `apps/app/src/legal/` 256 KB |
| `index-7a17b1bb.js` | No | 210 KB | 50 KB | App code, `apps/app/src/screens/` 161 KB; App code, `apps/app/src/components/` 17 KB; App code, `apps/app/src/rewards/` 11 KB |
| `[id]-b209dc5e.js` | No | 178 KB | 39 KB | App code, `apps/app/src/screens/` 131 KB; App code, `apps/app/src/components/` 25 KB; App code, `apps/app/src/api/` 14 KB |
| `language-0aaaee7d.js` | No | 104 KB | 22 KB | App code, `apps/app/src/screens/` 56 KB; App code, `apps/app/src/components/` 26 KB; App code, `apps/app/src/account/` 16 KB |
| `currentTermsOfServiceMarkdown-25ef02a8.js` | No | 96 KB | 12 KB | App code, `apps/app/src/legal/` 96 KB |
| `_layout-8b1ce0ae.js` | No | 90 KB | 23 KB | `expo-font` 17 KB; App code, `apps/app/src/legal/` 12 KB; `expo-asset` 9.3 KB |

### The 15 largest modules in Home's first load

Bytes are attributed through the source maps the build wrote. Metro writes one source-map section per module, so each module is counted from the start of its section to the start of the next: its `__d(...)` wrapper, the import and export code Babel adds, the code itself and its list of dependencies. Counting only the mapped code segments would place 79.8% of the bytes and leave the rest, mostly that wrapper and glue and whole data modules such as message catalogues, without a source. With module ranges, 100.0% of Home's first load (9,135 KB raw) falls inside a module. Packages are grouped by npm name and app code by folder. Shares are of raw bytes; compressed shares are close to them but not exact.

| # | Package or folder | Raw | Share of Home's first load |
| ---: | --- | ---: | ---: |
| 1 | App code, `apps/app/src/screens/` | 837 KB | 9.2% |
| 2 | App code, `apps/app/src/messages/` | 801 KB | 8.8% |
| 3 | `react-native-reanimated` | 668 KB | 7.3% |
| 4 | `phosphor-react-native` | 579 KB | 6.3% |
| 5 | `@sentry/core` | 509 KB | 5.6% |
| 6 | `expo-router` | 458 KB | 5.0% |
| 7 | Workspace package `packages/i18n` | 457 KB | 5.0% |
| 8 | `@sentry/conventions` | 349 KB | 3.8% |
| 9 | `posthog-js` | 340 KB | 3.7% |
| 10 | `@sentry/react-native` | 326 KB | 3.6% |
| 11 | App code, `apps/app/src/components/` | 324 KB | 3.6% |
| 12 | `react-native-web` | 319 KB | 3.5% |
| 13 | `libphonenumber-js` | 219 KB | 2.4% |
| 14 | `@firebase/auth` | 214 KB | 2.3% |
| 15 | `react-dom` | 209 KB | 2.3% |

The same JavaScript by single source file:

| # | Source file | Raw | Share |
| ---: | --- | ---: | ---: |
| 1 | `apps/app/src/messages/mobile-overlay.th.json` | 451 KB | 4.9% |
| 2 | `node_modules/@sentry/conventions/dist/attributes.mjs` | 349 KB | 3.8% |
| 3 | `node_modules/posthog-js/dist/module.mjs` | 340 KB | 3.7% |
| 4 | `packages/i18n/messages/th.json` | 246 KB | 2.7% |
| 5 | `apps/app/src/messages/mobile-overlay.vi.json` | 214 KB | 2.3% |
| 6 | `node_modules/@firebase/auth/dist/esm/index-4NFEPWkC.js` | 206 KB | 2.3% |
| 7 | `node_modules/react-dom/cjs/react-dom-client.production.js` | 204 KB | 2.2% |
| 8 | `apps/app/src/messages/mobile-overlay.en.json` | 137 KB | 1.5% |
| 9 | `packages/i18n/messages/vi.json` | 130 KB | 1.4% |
| 10 | `node_modules/@sentry/replay/build/npm/esm/index.js` | 128 KB | 1.4% |
| 11 | `apps/app/src/data/thaiPostalCodes.json` | 96 KB | 1.1% |
| 12 | `apps/app/src/design/webDesignParity.ts` | 86 KB | 0.9% |
| 13 | `node_modules/libphonenumber-js/metadata.min.json.js` | 83 KB | 0.9% |
| 14 | `packages/i18n/messages/en.json` | 81 KB | 0.9% |
| 15 | `apps/app/src/screens/CustomerAuthScreen.tsx` | 75 KB | 0.8% |

The Thai catalogue's module is 451 KB from a 273 KB source file, because the bundle writes each of its 63,678 Thai characters as a six-byte `\u0eXX` escape. Brotli removes almost all of that difference: all the Thai text in `__common` (106,790 escapes, 97,618 of them in the two Thai catalogues) costs about 6 KB of what a visitor downloads.

Some libraries span several packages. Their totals in Home's first load:

| Library | Raw | Share | Packages |
| --- | ---: | ---: | --- |
| Sentry | 1,590 KB | 17.4% | 9 (`@sentry/browser`, `@sentry/browser-utils`, `@sentry/conventions`, `@sentry/core`, `@sentry/feedback`, `@sentry/react` and 3 more) |
| Expo packages | 739 KB | 8.1% | 22 (`@expo/cli`, `@expo/metro-runtime`, `@expo/ui`, `expo`, `expo-app-metrics`, `expo-application` and 16 more) |
| Reanimated and worklets | 689 KB | 7.5% | 2 (`react-native-reanimated`, `react-native-worklets`) |
| Icons (phosphor-react-native) | 579 KB | 6.3% | 1 (`phosphor-react-native`) |
| PostHog | 340 KB | 3.7% | 1 (`posthog-js`) |
| react-native-web | 319 KB | 3.5% | 1 (`react-native-web`) |
| Firebase | 282 KB | 3.1% | 6 (`@firebase/app`, `@firebase/auth`, `@firebase/component`, `@firebase/logger`, `@firebase/util`, `firebase`) |
| React and React DOM | 221 KB | 2.4% | 3 (`react`, `react-dom`, `scheduler`) |

### Icon library on the web

**Yes, per icon.** `apps/app/src/theme/icons.tsx` imports each icon from its own file (`phosphor-react-native/src/icons/<Name>`), and its only import of the package's entry point is `import type`, which compiles away. The web bundle holds the 158 icons the app imports and none of the other icons in the package. The trimming stops at the icon: each icon file draws all 6 weights, while app code asks for 4 (regular, bold, fill and duotone), so thin and light ship but are never drawn.

| Evidence | Value |
| --- | --- |
| Icons that `apps/app/src/theme/icons.tsx` imports, one deep import per icon | 158 |
| Icons in `phosphor-react-native` 3.0.6 | 1,512 |
| Icon components in the web bundle (`phosphor-react-native/src/icons/*`) | 158 |
| Icon drawings in the web bundle (`phosphor-react-native/src/defs/*`) | 158 |
| The package's entry point (`src/index.tsx`) or its compiled `lib/` folder in the web bundle | No |
| The package's shared helpers (`src/lib/`) in the web bundle | Yes, 1.3 KB |
| Bytes from `phosphor-react-native`, whole export / Home's first load | 579 KB / 579 KB |
| Files that hold them | `__common-45375e28.js` (in `index.html`) |
| Average per icon | 3.7 KB |
| Weights drawn per icon / weights the app asks for | 6 / 4 (regular, bold, fill, duotone) |
| Other icon packages in the web bundle | none |

### `@expo/ui`

**It is in the web bundle, and it should not be.** The source maps put 98 KB raw from 110 `@expo/ui` modules (the SwiftUI components) in `__common-45375e28.js`, which `index.html` lists, so every page downloads it first. The import chain on the web: `apps/app/src/liveactivity/clickoutLiveActivityBridge.ts` imports `apps/app/src/liveactivity/clickoutLiveActivityNative.ts` imports `apps/app/src/liveactivity/clickoutLiveActivity.widget.tsx`, which imports `@expo/ui/swift-ui` and `expo-widgets` (3.2 KB). `apps/app/src/liveactivity/clickoutLiveActivity.widget.tsx` has no platform suffix, so Metro bundles it for the web too. The other files that import `@expo/ui` carry platform suffixes (`apps/app/src/widgets/walletWidget.android.tsx` and `apps/app/src/widgets/walletWidget.ios.tsx`), and those do not reach the web. Making `apps/app/src/liveactivity/clickoutLiveActivity.widget.tsx` iOS-only the same way would take about 104 KB raw (about 14 KB with Brotli inside `__common`, or about 16 KB if those files are compressed on their own) out of every page's first load. Both links in the chain are lazy `require()` calls, and one comes after a `Platform.OS !== "ios"` return, but Metro bundles every `require()` it can see, so the code ships anyway. This page only measures; the change belongs in its own ticket.

## Admin

### First-load JavaScript per key page

| Page | Design code in the page | Raw | gzip (sent) | Brotli (reference) | Files | With the redesign switched on |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Dashboard, `/dashboard` | Old and redesigned (`dashboard`) | 1,195 KB | 367 KB | 320 KB | 25 | +3 bytes raw, +2 bytes gzip |
| Withdrawals, `/withdraw` | Old and redesigned (`withdraw`) | 1,270 KB | 386 KB | 336 KB | 26 | +3 bytes raw, +2 bytes gzip |
| Missing orders, `/missing-orders` | Old and redesigned (`missing`) | 1,478 KB | 450 KB | 391 KB | 27 | +3 bytes raw, +2 bytes gzip |
| Brands, `/brands` | Old and redesigned (`top-brands`, `landing-rails`, `commission`, `terms`, `tracking-links`, `brands`) | 1,157 KB | 354 KB | 308 KB | 23 | +3 bytes raw, +2 bytes gzip |
| Conversions, `/conversion` | Old and redesigned (`conversions`, `created-conversions`) | 1,056 KB | 326 KB | 284 KB | 23 | +3 bytes raw, +2 bytes gzip |
| Rewards, `/reward` | Old and redesigned (`rewards`) | 1,072 KB | 333 KB | 290 KB | 22 | +3 bytes raw, +2 bytes gzip |
| Fee structure, `/fee` | Old and redesigned (`fee`) | 1,087 KB | 336 KB | 292 KB | 23 | +3 bytes raw, +2 bytes gzip |
| Members, `/users` | Old page; the redesigned frame ships in the layout | 1,225 KB | 372 KB | 324 KB | 24 | +3 bytes raw, +2 bytes gzip |
| Coupons, `/coupon` | Old page; the redesigned frame ships in the layout | 1,441 KB | 441 KB | 383 KB | 27 | +3 bytes raw, +2 bytes gzip |
| Quests, `/quest` | Old page; the redesigned frame ships in the layout | 981 KB | 307 KB | 267 KB | 22 | +3 bytes raw, +2 bytes gzip |
| Transactions, `/transactions` | Old page; the redesigned frame ships in the layout | 1,042 KB | 325 KB | 283 KB | 23 | +3 bytes raw, +2 bytes gzip |
| Executive overview, `/executive` | Old page; the redesigned frame ships in the layout | 1,486 KB | 456 KB | 393 KB | 25 | +3 bytes raw, +2 bytes gzip |
| Sign-in, `/signin` | Old page | 1,001 KB | 314 KB | 273 KB | 24 | +3 bytes raw, +2 bytes gzip |

Each redesigned page returns its new version early when its piece of `NEXT_PUBLIC_ADMIN_DESIGN_MIX` is on (`isAdminDesignMixOn` in the page file), and the `(admin)` layout picks the new or the old frame the same way. Both versions are imported by the same file. Next.js therefore lists both in the page's first-load files. The key pages are prerendered, so for them the version is chosen when the page is built; the client code still carries both versions, because the page calls `isAdminDesignMixOn()` when it runs, and no build step resolves that call. The redesign has no routes of its own; its pages are the same routes. The second build, with `NEXT_PUBLIC_ADMIN_DESIGN_MIX=all`, confirms it: the two builds differ in one 38 KB file that 101 pages load, where `e){let t;return(0===(t="".split(",").map(e=>e.tr` becomes `e){let t;return(0===(t="all".split(",").map(e=>e.tr`. That is the switch's value inlined into `isAdminDesignMixOn()`, 3 bytes longer, and it is the only change on any page.

Across all 101 admin pages, first-load JavaScript runs from 974 KB raw (`/transactions/cash-flow`) to 1,587 KB raw (`/withdraw/[id]`), with a median of 1,000 KB raw and 312 KB gzip.

### Share of the heavy dependencies per page

Raw bytes of each library inside the page's first-load JavaScript, with its share of that page. The analyzer counts its own copy of each page's start-up files, which matches the files the build wrote to within 2% (100% to 102% of the raw sizes above).

| Page | MUI core | Emotion | MUI X Data Grid | ApexCharts | Recharts | flatpickr | SVG icons | Redesign code |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Dashboard | 61 KB (5.1%) | 19 KB (1.6%) | none | none | none | 50 KB (4.2%) | 17 KB (1.4%) | 81 KB (6.8%) |
| Withdrawals | 61 KB (4.8%) | 19 KB (1.5%) | none | none | none | none | 17 KB (1.3%) | 110 KB (8.6%) |
| Missing orders | 220 KB (14.9%) | 19 KB (1.3%) | none | none | none | 50 KB (3.4%) | 17 KB (1.1%) | 95 KB (6.4%) |
| Brands | 61 KB (5.3%) | 19 KB (1.7%) | none | none | none | none | 17 KB (1.5%) | 75 KB (6.5%) |
| Conversions | 61 KB (5.8%) | 19 KB (1.8%) | none | none | none | none | 17 KB (1.6%) | 43 KB (4.0%) |
| Rewards | 61 KB (5.7%) | 19 KB (1.8%) | none | none | none | none | 17 KB (1.6%) | 74 KB (6.9%) |
| Fee structure | 61 KB (5.6%) | 19 KB (1.8%) | none | none | none | none | 17 KB (1.5%) | 90 KB (8.3%) |
| Members | 61 KB (5.0%) | 19 KB (1.6%) | none | none | none | 50 KB (4.1%) | 17 KB (1.4%) | 42 KB (3.5%) |
| Coupons | 220 KB (15.3%) | 19 KB (1.3%) | none | none | none | 50 KB (3.5%) | 17 KB (1.2%) | 42 KB (2.9%) |
| Quests | 61 KB (6.2%) | 19 KB (2.0%) | none | none | none | none | 17 KB (1.7%) | 42 KB (4.3%) |
| Transactions | 61 KB (5.9%) | 19 KB (1.8%) | none | none | none | none | 17 KB (1.6%) | 42 KB (4.1%) |
| Executive overview | 61 KB (4.1%) | 19 KB (1.3%) | none | none | 327 KB (22.0%) | 50 KB (3.4%) | 17 KB (1.1%) | 42 KB (2.8%) |
| Sign-in | 61 KB (6.1%) | 19 KB (1.9%) | none | none | none | none | 34 KB (3.4%) | 29 KB (2.9%) |

Some libraries load after start-up instead, and are not in the table above: ApexCharts on `/dashboard` (1,023 KB), MUI core on `/brands` (163 KB), flatpickr on `/brands` (50 KB), MUI core on `/quest` (159 KB) and flatpickr on `/quest` (50 KB).

What each column counts:

| Column | Paths |
| --- | --- |
| MUI core | `@mui/*` packages except `@mui/x-*` (`material`, `system`, `utils`, `styled-engine`, `private-theming` and the rest) |
| Emotion | `@emotion/*` |
| MUI X Data Grid | `@mui/x-*` (`x-data-grid` and its own helper packages) |
| ApexCharts | `apexcharts`, `react-apexcharts`, `@svgdotjs/*` |
| Recharts | `recharts`, `recharts-scale`, `victory-vendor`, `d3-*` |
| flatpickr | `flatpickr`, `react-flatpickr` |
| SVG icons | `apps/admin/src/icons/` (SVG files compiled to React components by SVGR) |
| Redesign code | `apps/admin/src/redesign/` |

Shared helper packages that several of these libraries use (for example `react-transition-group`, `reselect` or `clsx`) are not counted in any column.

### Where each library ships, across all admin pages

"At start" means the page's first-load JavaScript; "later" means files the page loads after start-up, for example a chart that is imported on demand.

| Library | Pages that load it at start | Pages that load it later |
| --- | --- | --- |
| MUI core | 101 of 101 (largest 220 KB on `/banner`) | 5 (largest 240 KB on `/withdraw/[id]`) |
| Emotion | 101 of 101 (largest 19 KB on `/withdraw/[id]`) | none |
| MUI X Data Grid | none of 101 | 1 (largest 397 KB on `/withdraw/[id]`) |
| ApexCharts | none of 101 | 1 (largest 1,023 KB on `/dashboard`) |
| Recharts | 1 of 101 (largest 327 KB on `/executive`) | 1 (largest 305 KB on `/withdraw/[id]`) |
| flatpickr | 19 of 101 (largest 50 KB on `/withdraw/[id]`) | 4 (largest 50 KB on `/brands`) |
| SVG icons | 101 of 101 (largest 34 KB on `/error-404`) | none |
| Redesign code | 101 of 101 (largest 218 KB on `/withdraw/[id]`) | none |

### Redesign code inside each page

The redesign has no routes of its own, so its pages are measured inside the same routes. Raw bytes from `apps/admin/src/redesign/` in each page's first load, by folder:

| Page | All redesign code | The page's own redesign folder | Frame (`redesign/frame/`) | Shared kit (`redesign/ui/`) | Other redesign folders |
| --- | ---: | --- | ---: | ---: | ---: |
| Dashboard | 81 KB | 23 KB (`redesign/dashboard/`) | 37 KB | 18 KB | 3.6 KB |
| Withdrawals | 110 KB | 46 KB (`redesign/withdraw/`) | 37 KB | 25 KB | 1.7 KB |
| Missing orders | 95 KB | 16 KB (`redesign/missing/`) | 37 KB | 39 KB | 3.6 KB |
| Brands | 75 KB | 14 KB (`redesign/top-brands/`, `redesign/landing-rails/`, `redesign/commission/`, `redesign/terms/`, `redesign/tracking-links/`, `redesign/brands/`) | 37 KB | 22 KB | 3.1 KB |
| Conversions | 43 KB | 0.3 KB (`redesign/conversions/`, `redesign/created-conversions/`) | 37 KB | 4.3 KB | 1.1 KB |
| Rewards | 74 KB | 12 KB (`redesign/rewards/`) | 37 KB | 21 KB | 3.6 KB |
| Fee structure | 90 KB | 27 KB (`redesign/fee/`) | 37 KB | 23 KB | 3.6 KB |
| Members | 42 KB | none (no redesigned version) | 37 KB | 4.3 KB | 1.1 KB |
| Coupons | 42 KB | none (no redesigned version) | 37 KB | 4.3 KB | 1.1 KB |
| Quests | 42 KB | none (no redesigned version) | 37 KB | 4.3 KB | 1.1 KB |
| Transactions | 42 KB | none (no redesigned version) | 37 KB | 4.3 KB | 1.1 KB |
| Executive overview | 42 KB | none (no redesigned version) | 37 KB | 4.3 KB | 1.1 KB |
| Sign-in | 29 KB | none (no redesigned version) | 25 KB | 3.5 KB | 1.1 KB |

### What every admin page shares

19 files load on every admin page: 930 KB raw, 290 KB gzip, which is 92.9% of the median page. Their largest contents: `next` 480 KB, other admin code 162 KB, `axios` 50 KB, `@tanstack/query-core` 41 KB, `@mui/system` 30 KB and redesign code 29 KB.

### Heaviest admin pages

| Page | Raw | gzip (sent) | Brotli (reference) | Files |
| --- | ---: | ---: | ---: | ---: |
| `/withdraw/[id]` | 1,587 KB | 471 KB | 406 KB | 29 |
| `/executive` | 1,486 KB | 456 KB | 393 KB | 25 |
| `/missing-orders` | 1,478 KB | 450 KB | 391 KB | 27 |
| `/brands/[id]` | 1,462 KB | 436 KB | 378 KB | 27 |
| `/coupon` | 1,441 KB | 441 KB | 383 KB | 27 |
| `/banner/all-brand-page` | 1,431 KB | 441 KB | 383 KB | 27 |
| `/banner` | 1,423 KB | 437 KB | 380 KB | 26 |
| `/notifications` | 1,292 KB | 401 KB | 349 KB | 25 |
| `/banner/flash-sale` | 1,286 KB | 401 KB | 349 KB | 24 |
| `/banner/floating-widget` | 1,281 KB | 399 KB | 348 KB | 24 |

### SVG icons in the admin

The admin has 56 SVG icons in `apps/admin/src/icons/`, compiled to React components by SVGR, so they travel inside JavaScript rather than as separate image files. 26 of them (17 KB raw) sit in the files every admin page loads, so they are not split per page: every page downloads the same set, whether it draws them or not. 5 pages load a second copy of the same 26 icons in another file, 17 KB raw more: `/error-404`, `/accept-invite`, `/signin`, `/reset-password` and `/signup`.

## Using these numbers

### For #3359, budgets in CI

Today's values for the metrics a budget can track:

| Metric | Today |
| --- | ---: |
| Customer web, `index.html` scripts, Brotli | 1,581 KB |
| Customer web, Home first load, Brotli | 1,655 KB |
| Customer web, brand page first load, Brotli | 1,644 KB |
| Customer web, wallet first load for a signed-in visit (prediction), Brotli | 1,615 KB |
| Customer web, sign-in first load, Brotli | 1,605 KB |
| Customer web, all JavaScript in the export, raw | 12,229 KB |
| Admin, files shared by every page, gzip | 290 KB |
| Admin, median page first load, gzip | 312 KB |
| Admin, heaviest page first load (`/withdraw/[id]`), gzip | 471 KB |

The customer web numbers can be predicted from the build files alone, with no browser: the `index.html` scripts plus the files that hold the page's route file and its layouts, found through the source maps. On this commit the prediction matched what Chrome loaded on `/`, `/shop/[id]` and `/login`; the differences are listed under the first-load table. The admin numbers come straight from `.next/diagnostics/route-bundle-stats.json`, which every Turbopack build writes.

The budgets are in [`perf-budgets.json`](../../perf-budgets.json), and `scripts/perf-budgets.mjs` checks them in `.depot/workflows/perf-budgets.yml` (#3359). Each budget keeps its row of the table above as `baselineBytes`, the same metric on `main` as `measuredBytes` (the commit is in the file's `measured` entry for each app), and a budget of `measuredBytes` plus 5%, rounded up to the next 5 KB. On 6 Nov, before granular chunking, the customer web had grown 1.2% since this baseline (`2f0a3a4f7`) and the admin 1.8% (shared files) to 7.3% (median page). The check runs after every merge on the preview lane and on a pull request only when it changes `package-lock.json`, the budgets or the check itself. A budget goes up only in a pull request that says why, and comes down in the pull request that wins the bytes.

To run the check on your machine, build with the commands and variables above (the customer web with `WEB_EXPORT_SOURCE_MAPS=1`), then run `node scripts/perf-budgets.mjs --web-dist <export folder> --admin-dir apps/admin`. It prints the table and exits 1 when a number is over its budget. The admin page totals equal Next.js's own `firstLoadUncompressedJsBytes` to the byte. On the single-file build of 6 Nov (`2f0a3a4f7`), each customer web page's first load minus the `index.html` scripts came within 0.4 KB (Brotli) of the gap in this baseline.

#### After granular chunking (#4148)

On 6 Nov 2026 #5668 (#4148) turned on Expo's granular chunking for the customer web. `index.html` now loads only the runtime and the entry, and each route then fetches the list of chunks that Metro writes for it in the bundle's async-import `"paths"` entries: the route's own chunk first, then the `__shared-*` chunks it needs. A `__shared` chunk holds neither the route file nor a layout file, so the source maps alone no longer find it. The check now counts a page's first load as the `index.html` scripts plus the whole list of the route and of each layout above it, and it stops with exit 2 when a route or layout chunk of a granular export has no list. On #4148's own export it counts 155 files for Home and 142 for the brand page; in #4148's slow-4G Chrome runs of its granular build, `/` downloaded 155 JavaScript files and `/shop/1` 143, and Chrome's byte count for `/` (1,617.2 KB) was 3.2% above the check's (1,567.7 KB).

The customer web budgets were set again from `main` at `ab84aa605` (the merge of #5668), built with the workflow's flags. The admin budgets did not change: #4148 does not touch the admin. All JavaScript (raw) went up, because the split build is larger in total; every first load went down.

| Customer web | `2f0a3a4f7`, one shared file | `ab84aa605`, granular | Budget |
| --- | ---: | ---: | ---: |
| `index.html` scripts, Brotli | 1,599.5 KB | 243.3 KB | 260.0 KB |
| Home first load, Brotli | 1,673.8 KB | 1,570.3 KB | 1,650.0 KB |
| Brand page first load, Brotli | 1,662.9 KB | 1,498.0 KB | 1,575.0 KB |
| Wallet first load for a signed-in visit, Brotli | 1,633.9 KB | 1,535.2 KB | 1,615.0 KB |
| Sign-in first load, Brotli | 1,623.6 KB | 1,507.0 KB | 1,585.0 KB |
| All JavaScript in the export, raw | 12,372.0 KB | 12,933.3 KB | 13,580.0 KB |

#### The motion library in the admin (#5709 M2)

On 7 Nov 2026 the founder approved the `motion` library for the admin redesign, at a cost of about 30 KB, loaded lazily where possible. PR #5748 adds it: the kit's light `m` parts, `AnimatePresence` and `MotionConfig` go into each admin page's first load, about 19 KB gzip, and motion's animation features are a chunk of their own (17.2 KB gzip) that loads after the page draws. The admin budgets were set again from the Perf budgets check on that pull request's head (`9391d856a`), rounded to 0.1 KB as the check prints them. `main`'s last measured build before it (the head of #5728) read 299.3, 342.3 and 512.5 KB.

| Admin, gzip | `2f0a3a4f7` | `9391d856a`, with motion | Budget |
| --- | ---: | ---: | ---: |
| Files shared by every page | 295.1 KB | 318.1 KB | 335.0 KB |
| Median page first load | 334.9 KB | 361.2 KB | 380.0 KB |
| Heaviest page first load (`/withdraw/[id]`) | 504.6 KB | 531.8 KB | 560.0 KB |

### For #3343, epic metrics

The metric "customer web bundle and admin per-route first-load JS" starts from the tables above. The admin's MUI and chart-library work, first planned as #3355 and #3356, now belongs to the admin redesign (#4393); the MUI, Data Grid and chart columns above are its starting point. #4392 plans to retire the classic admin frame and the design flag after the production switch.

### Measuring again

Build with the commands above on the commit to compare, then size the same files the same way. Raw sizes come straight from the files; gzip and Brotli use the settings in [Compression](#compression-as-production-serves-it). The small Node scripts used to size and group the files for this page were not added to the repository; `scripts/perf-budgets.mjs` (#3359) sizes the budget metrics the same way. In the admin analyzer data, a file counts at start when the page's "bootstrap" or "render_dependent" chunk groups hold it, and later when only an "async" group does.

## Related

- #3346: this baseline.
- #3929: the first-visit performance work on the customer web (fonts, Brotli, legal text) and its production checks.
- #3933 and #3932: the fixes from #3929, with the 23 Oct raw baseline.
- #4148: splitting the customer web's first download per page (needs `expo` 58.0.8 or later).
- #3359: performance budgets in CI.
- #3343: the shared components and tokens epic.
- #4393 and #4392: the admin redesign, and the plan to retire the classic frame and the design flag.
