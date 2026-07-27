# SEO / SEM / AEO runbook (TH + EN)

Companion to the Expo OG + crawl work in `apps/app`. Long-form Learn content
lives on GitBook at `https://gogocash.gitbook.io/doc` (Payload Learn CMS retired).

## 1. Product apex (Expo) — already in monorepo

After `@gogocash/mobile` production deploy:

1. Confirm `https://gogocash.co/home/og-overview.webp` returns 200 (1200×630).
2. Confirm HTML meta: absolute `og:image`, `og:url`, `og:locale` / alternate, JSON-LD graph.
3. Confirm `https://gogocash.co/llms.txt` and `https://gogocash.co/sitemap.xml`.
4. Refresh caches:
   - [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/) → scrape `https://gogocash.co/`
   - [X Card Validator](https://cards-dev.twitter.com/validator) (or equivalent)
   - Re-share in iMessage / LINE (first fetch caches the image)

## 2. Learn / docs (GitBook)

Public docs: `https://gogocash.gitbook.io/doc`.

SEM landings should use the customer apex (`https://gogocash.co/`) or GitBook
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

- Keep [`apps/app/public/llms.txt`](../apps/app/public/llms.txt) product-focused (no retired Learn host URLs).
- FAQs answer: What is GoGoCash?, How cashback works in Thailand?, Credit card stacking.
- Same claim set across apex meta, GitBook, and Ads.

## 6. Lighthouse SEO ~100 checklist

- [ ] Unique title + description
- [ ] Absolute canonical + og:url
- [ ] Crawlable `llms.txt` + `sitemap.xml`
- [ ] No broken `learn.gogocash.co` references in shipped HTML
