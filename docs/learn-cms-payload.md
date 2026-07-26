# Learn CMS (Payload) — direct hosting runbook

## Goal

Serve GoGoCash guides directly from the monorepo Payload service at `https://learn.gogocash.co`. The customer app keeps Learn external; the marketing landing repository is not part of the publishing path.

## Architecture

1. **`@gogocash/cms`** — Payload 3, public React Server Components, admin, and API
2. **Dedicated Learn Mongo** — content-only database such as `gogocash-learn`
3. **`apps/app` footer** — external link to `https://learn.gogocash.co`

Published pages:

- Hub: `https://learn.gogocash.co`
- Article: `https://learn.gogocash.co/{slug}`
- Sitemap: `https://learn.gogocash.co/sitemap.xml`
- Admin: `https://learn.gogocash.co/admin`

The public server queries Payload's Local API with access control enabled and an explicit `_status: published` filter. Publishing content updates the public site immediately; no landing rebuild is required.

## Railway rollout

Railway project **GoGoCash** (`9b10473a-2831-4115-a69d-091e41f0511f`). Do not reuse the API money-path database.

1. Create Railway service `@gogocash/cms` connected to this monorepo:
   - Root/watch: monorepo root
   - Dockerfile: `apps/cms/Dockerfile`
   - Config: `apps/cms/railway.json`
2. Create or select a dedicated Learn Mongo database with path `/gogocash-learn`.
3. Configure:
   - `DATABASE_URI` → dedicated Learn Mongo URI
   - `PAYLOAD_SECRET` → long random secret
   - `PAYLOAD_PUBLIC_SERVER_URL=https://learn.gogocash.co`
   - `sleepApplication=false`
   - `numReplicas=1`
4. Deploy and verify `/health`.
5. Add Railway custom domain `learn.gogocash.co`, then create the required Cloudflare DNS record.
6. Open `/admin` and create the first editor.
7. Import GitBook content:

   ```bash
   GITBOOK_API_TOKEN=… DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 \
     npm run seed:learn-from-gitbook -w @gogocash/cms
   ```
   Without `GITBOOK_API_TOKEN`, falls back to public `llms.txt` plus the
   published GitBook MCP. The MCP recovers published Thai `/undefined` pages
   with stable `-th` slugs. Set `GITBOOK_MCP_DISABLED=1` only when the public
   MCP must be bypassed.

8. Seed the bilingual SEO pillars:

   ```bash
   DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 \
     npm run seed:seo-pillars -w @gogocash/cms
   ```

9. Verify hub categories, article pages, Thai content, sitemap, metadata, JSON-LD, draft exclusion, and 404 behavior.

## Publishing

Editors save drafts in Payload and use **Publish** when ready. Public reads never use draft mode. Once published, content becomes visible on the next request.

## Footer contract

`apps/app/src/design/webDesignParity.ts`:

The footer label is **Learn Center**. Runtime customer hosts resolve its external
URL by environment:

- preview, staging, development, and local → `https://learn-preview.gogocash.co`
- `gogocash.co`, `www`, `app`, and `beta` → `https://learn.gogocash.co`
