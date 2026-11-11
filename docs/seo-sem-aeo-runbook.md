# SEO / SEM / AEO runbook (TH + EN)

Companion to the Expo OG + crawl work in `apps/app`. Long-form Learn content
lives at `https://docs.gogocash.co/` (Payload Learn CMS retired).

## 1. Product apex (Expo) — already in monorepo

After `@gogocash/mobile` production deploy:

1. Confirm `https://gogocash.co/home/og-overview.jpg` returns 200 `image/jpeg` (1200×630). Once the mascot clip is uploaded, confirm the `LINK_PREVIEW_VIDEO` URL in `apps/app/scripts/webPublicContent.mjs` returns 200 `video/mp4`.
2. Confirm HTML meta: absolute `og:image`, `og:url`, `og:locale` / alternate, JSON-LD graph.
3. Confirm agent resources: `https://gogocash.co/llms.txt`, `/sitemap.md`, `/skills.md`, `/rss.xml`, and `/sitemap.xml`. MIME must match the file (markdown / plain text / RSS XML / XML). A missing file must 404, not serve the SPA.
4. Refresh caches:
   - [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/) → scrape `https://gogocash.co/`
   - [X Card Validator](https://cards-dev.twitter.com/validator) (or equivalent)
   - Re-share in iMessage / LINE (first fetch caches the image)

## 2. Learn / docs

Public docs: `https://docs.gogocash.co/`.

SEM landings should use the customer apex (`https://gogocash.co/`) or docs
article URLs — not `learn.gogocash.co` (retired, no redirect).

## 3. Google Search Console / Bing

1. Verify property `https://gogocash.co/` (DNS or HTML file).
2. Submit sitemap: `https://gogocash.co/sitemap.xml`.
3. Remove any retired `learn.gogocash.co/sitemap.xml` property / sitemap.
4. Monitor Coverage + Query reports weekly.

## 4. SEM (Google Ads)

### Campaign structure

- **Brand** (exact): GoGoCash, กโกแคช / โกโกแคช variants
- **TH Search**: แคชแบ็ก, ได้เงินคืน shopee, แคชแบ็กลาซาด้า, บัตรเครดิต แคชแบ็ก, ช้อปปิ้งออนไลน์ ประหยัด
- **EN Search**: cashback thailand, cashback shopee, cashback lazada, credit card cashback thailand, online shopping rewards

Landing URLs = `https://gogocash.co/` or GitBook docs (not logged-in SPA deep links) for Quality Score.

### Creative

Reuse Overview OG art: `https://gogocash.co/home/og-overview.webp` (and PNG export in `public/home/og-overview.png`) for Performance Max / Meta.

### Negatives (starter)

jobs, หางาน, scam, กู้เงิน, crypto wallet, stock tip

### Conversions

Import web signup / first activation from Firebase or analytics; optimize to activations, not raw clicks.

## 5. AEO / GEO hygiene

- Generated agent resources (`llms.txt`, `sitemap.md`, `skills.md`, `rss.xml`,
  `sitemap.xml`, `robots.txt`) come from
  [`apps/app/scripts/webPublicContent.mjs`](../apps/app/scripts/webPublicContent.mjs)
  plus [`webMetadataContent.mjs`](../apps/app/scripts/webMetadataContent.mjs).
  Do not commit the `public/` copies.
- Production `robots.txt` allows Googlebot on catalog/legal routes, disallows
  member/auth/tracking shells, and lists both
  `https://gogocash.co/sitemap.xml` and `https://docs.gogocash.co/sitemap.xml`.
  Preview/staging emit `Disallow: /` with no sitemap. Admin and API origin
  files also `Disallow: /` (Googlebot group) so Cloudflare's managed
  `User-agent: * / Allow: /` cannot leave those hosts crawlable.
- Cloudflare managed robots.txt prepends `Google-Extended Disallow: /`. That
  opts out of Gemini training. It does not block Google Search. GSC may still
  list Google-Extended URLs as robots-blocked; do not treat that as a Search
  indexing failure. Help Center articles live on `docs.gogocash.co`, not
  `/help` on the apex SPA.
- English resource text. No invented `/en` or `/th` URL prefixes.
- Primary journey: choose a shop → sign in → generate a tracking link → open
  the tracked shop. GoGoLink is additional. Missing Orders is recovery.
- Quote live shop terms. Do not freeze rates, fees, or balances. Do not
  advertise retired companion-account linking.
- Docs stay at `https://docs.gogocash.co/`. Help Center and System Status stay
  the current footer destinations.
- FAQs answer: What is GoGoCash?, How cashback works in Thailand?, Credit card stacking.
- Same claim set across apex meta, docs.gogocash.co, and Ads.

### Authoring

1. Edit `apps/app/scripts/webPublicContent.mjs` (XML allowlist, RSS entries, copy).
2. XML allowlist paths must exist as concrete `requiresAuth: false` routes in
   `apps/app/src/navigation/routes.ts`. A newly protected path must fail tests.
3. RSS: stable `id` and `publishedAt`. Newest first. Documentation or verified
   public product announcements only. Destinations are existing public pages.
4. Run `npm test -w @gogocash/mobile -- --run src/__tests__/web-metadata-content.test.ts src/__tests__/web-agent-resources-delivery.test.ts src/__tests__/web-metadata-parity.test.ts`.
5. `npm run export:web -w @gogocash/mobile` writes the gitignored files into
   `apps/app/public/` before the Expo export.

### Release checks

- Footer Agents labels stay `sitemap.md` / `llms.txt` / `skills.md` / `rss.xml`.
- `index.html` has RSS autodiscovery and the llms.txt `describedby` link.
- HTTP: correct MIME, `Cache-Control: no-cache`, 404 when the file is absent.
- Production origin in generated URLs; preview/local keep their own origin
  and must not advertise a sitemap; docs/support stay absolute.

## 6. Lighthouse SEO ~100 checklist

- [ ] Unique title + description
- [ ] Absolute canonical + og:url
- [ ] Crawlable `llms.txt` + `sitemap.xml` + `sitemap.md` + `skills.md` + `rss.xml`
- [ ] No broken `learn.gogocash.co` references in shipped HTML
