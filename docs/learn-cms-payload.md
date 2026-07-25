# Learn CMS (Payload) — cutover runbook

## Goal

Port [GitBook docs](https://gogocash.gitbook.io/doc) into Payload (`apps/cms`) and serve them from `https://gogocash.co/learn` via the landing static build. Customer-app footer stays external: `https://gogocash.co/learn`.

## Architecture

1. **`@gogocash/cms`** (this monorepo) — Payload 3 + dedicated Mongo on Railway
2. **`gogocash-landing-page`** — fetch Payload REST at `next build`; local Markdown fallback
3. **`apps/app` footer** — no change (external Learn link)

## Cutover steps

Railway project **GoGoCash** (`9b10473a-2831-4115-a69d-091e41f0511f`). Existing services: `gogocash-api`, `gogocash-admin`, `@gogocash/mobile`, `MongoDB`, `mongo-staging`. **Do not** reuse the API Mongo database for Learn.

1. **Create Railway service** `@gogocash/cms` (empty → connect this GitHub repo):
   - Root directory / watch: monorepo root
   - Dockerfile path: `apps/cms/Dockerfile` (see `apps/cms/railway.json`)
   - Environments: start on **staging**, then production
2. **Mongo** — add a dedicated database (new Mongo service **or** a separate DB name on an existing instance, e.g. `gogocash-learn`). Never the money-path API DB.
3. **Service variables:**
   - `DATABASE_URI` → Learn Mongo URI (DB path `/gogocash-learn`)
   - `PAYLOAD_SECRET` → long random secret
   - `PAYLOAD_PUBLIC_SERVER_URL` → public CMS URL (Railway domain or `cms…gogocash.co`)
   - Confirm deploy: `sleepApplication=false`, `numReplicas=1`, health `/health`
4. **First admin user** — open `{CMS_URL}/admin` and create the first user.
5. **Import GitBook via API** (preferred — recovers Thai `/undefined` pages by page id):
   ```bash
   # Token: GitBook org → API. Space default W1hAeEGPXD0ZWI9rIIBz (see apps/cms/src/lib/gitbookSpace.ts)
   GITBOOK_API_TOKEN=… DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 \
     npm run seed:learn-from-gitbook -w @gogocash/cms
   ```
   Without `GITBOOK_API_TOKEN`, falls back to public `llms.txt` and skips `/undefined` stubs.
5b. **SEO pillars (TH + EN)** — cashback / earn-and-save / online-shopping / credit-card-rewards:
   ```bash
   DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 npm run seed:seo-pillars -w @gogocash/cms
   ```
   See [`docs/seo-sem-aeo-runbook.md`](seo-sem-aeo-runbook.md) and `apps/cms/src/lib/seoPillars.ts` (FAQ + Article JSON-LD helpers for landing).
6. **Landing CI** (`mygogocash/gogocash-landing-page` branch `feat/payload-learn-cms`):
   - Repo variable `PAYLOAD_URL` = CMS public URL
   - Optional secret `PAYLOAD_API_TOKEN`
   - Unset `STRAPI_*` when ready
7. **Verify** — rebuild landing; check `/learn`, category sections, imported slugs, sitemap, Article JSON-LD.
8. **Retire Strapi** — archive [`strapi-learn-cms`](https://github.com/mygogocash/strapi-learn-cms).
9. **Optional** — GitBook banner linking to `gogocash.co/learn`.

**Customer footer:** already points at `https://gogocash.co/learn` — no Expo Learn route in v1.

## Ops note

Landing is static export → **publish in Payload → redeploy landing** to refresh public Learn pages.

## Footer check

[`apps/app/src/design/webDesignParity.ts`](../apps/app/src/design/webDesignParity.ts) Learn item remains:

`{ label: "Learn", href: "https://gogocash.co/learn", external: true }`
