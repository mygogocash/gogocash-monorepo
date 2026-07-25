# SEO / SEM / AEO runbook (TH + EN)

Companion to the Expo OG + crawl work in `apps/app` and Learn pillars in `apps/cms`.

## 1. Product apex (Expo) — already in monorepo

After `@gogocash/mobile` production deploy:

1. Confirm `https://gogocash.co/home/og-overview.webp` returns 200 (1200×630).
2. Confirm HTML meta: absolute `og:image`, `og:url`, `og:locale` / alternate, JSON-LD graph.
3. Confirm `https://gogocash.co/llms.txt` and `https://gogocash.co/sitemap.xml`.
4. Refresh caches:
   - [Facebook Sharing Debugger](https://developers.facebook.com/tools/debug/) → scrape `https://gogocash.co/`
   - [X Card Validator](https://cards-dev.twitter.com/validator) (or equivalent)
   - Re-share in iMessage / LINE (first fetch caches the image)

## 2. Learn pillars (Payload → landing)

```bash
# Dry-run (no Mongo)
npm run seed:seo-pillars:dry -w @gogocash/cms

# Upsert drafts
DATABASE_URI=… PAYLOAD_SECRET=… npm run seed:seo-pillars -w @gogocash/cms

# Publish
DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 npm run seed:seo-pillars -w @gogocash/cms
```

Pillar slugs (public under `https://gogocash.co/learn/{slug}` after landing rebuild):

| Intent | EN | TH |
|--------|----|----|
| Cashback | `cashback` | `cashback-th` |
| Earn / save | `earn-and-save` | `earn-and-save-th` |
| Shopping | `online-shopping` | `online-shopping-th` |
| Credit card | `credit-card-rewards` | `credit-card-rewards-th` |

Landing (`gogocash-landing-page`) should emit **Article** + **FAQPage** JSON-LD. Helpers live in [`apps/cms/src/lib/seoPillars.ts`](../apps/cms/src/lib/seoPillars.ts) (`articleJsonLd`, `faqJsonLd`). After publish: redeploy landing so static `/learn` picks up Payload content.

## 3. Google Search Console / Bing

1. Verify property `https://gogocash.co/` (DNS or HTML file).
2. Submit sitemap: `https://gogocash.co/sitemap.xml` (Expo) **and** landing Learn sitemap if separate.
3. Request indexing for each pillar URL after landing deploy.
4. Monitor Coverage + Query reports weekly; promote high-impression queries into new Learn articles.

## 4. SEM (Google Ads)

Launch **after** at least EN+TH cashback + earn-and-save pillars are live on landing.

### Campaign structure

- **Brand** (exact): GoGoCash, กโกแคช / โกโกแคช variants
- **TH Search**: แคชแบ็ก, ได้เงินคืน shopee, แคชแบ็กลาซาด้า, บัตรเครดิต แคชแบ็ก, ช้อปปิ้งออนไลน์ ประหยัด
- **EN Search**: cashback thailand, cashback shopee, cashback lazada, credit card cashback thailand, online shopping rewards

Landing URLs = Learn pillars (not logged-in SPA deep links) for Quality Score.

### Creative

Reuse Overview OG art: `https://gogocash.co/home/og-overview.webp` (and PNG export in `public/home/og-overview.png`) for Performance Max / Meta.

### Negatives (starter)

jobs, หางาน, scam, กู้เงิน, crypto wallet, stock tip

### Conversions

Import web signup / first activation from Firebase or analytics; optimize to activations, not raw clicks.

## 5. AEO / GEO hygiene

- Keep [`apps/app/public/llms.txt`](../apps/app/public/llms.txt) in sync when Learn URLs change.
- Pillar FAQs answer: What is GoGoCash?, How cashback works in Thailand?, Credit card stacking.
- Same claim set across apex meta, Learn, and Ads.

## 6. Lighthouse SEO ~100 checklist

- [ ] Unique title + description
- [ ] `html[lang]`
- [ ] Crawlable links / sitemap / robots Allow
- [ ] Absolute OG image 1200×630
- [ ] Valid JSON-LD (Rich Results Test)
- [ ] HTTPS, no soft-404 on `/`
