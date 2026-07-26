# Learn CMS (Payload) — direct hosting runbook

## Goal

Serve GoGoCash guides directly from the monorepo Payload service at `https://learn.gogocash.co`. The customer app keeps Learn external; the marketing landing repository is not part of the publishing path.

## Architecture

1. **`@gogocash/cms`** — Payload 3, public React Server Components, admin, and API
2. **Dedicated Learn Mongo** — content-only database such as `gogocash-learn`
3. **`@gogocash/brand-shell`** — framework-neutral brand tokens, assets, navigation,
   footer definitions, and preview/production destination resolution shared with Expo
4. **`apps/app` footer** — environment-aware external **Learn Center** link
5. **Learn SSO** — one-time PKCE handoff from the customer app to a separate,
   opaque Learn session; customer JWTs are never accepted by Learn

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
   - `GOGOCASH_ENV=production`
   - `GOGOCASH_CUSTOMER_ORIGIN=https://app.gogocash.co`
   - `GOGOCASH_API_URL=https://api.gogocash.co`
   - `LEARN_SSO_SERVER_SECRET` → 32+ character server-only value shared with
     `gogocash-api`; never use a `NEXT_PUBLIC_` or `EXPO_PUBLIC_` prefix
   - `sleepApplication=false`
   - `numReplicas=1`
4. On `gogocash-api`, configure the same `LEARN_SSO_SERVER_SECRET` plus
   `LEARN_SSO_REDIRECT_URIS=https://learn.gogocash.co/auth/learn/callback`.
5. On the customer app, set
   `EXPO_PUBLIC_LEARN_URL=https://learn.gogocash.co`.
6. Deploy and verify `/health`. Hosted readiness returns `503` if the SSO
   environment, canonical origins, or server secret are invalid.
7. Add Railway custom domain `learn.gogocash.co`, then create the required Cloudflare DNS record.
8. Open `/admin` and create the first editor.
9. Import GitBook content:

   ```bash
   GITBOOK_API_TOKEN=… DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 \
     npm run seed:learn-from-gitbook -w @gogocash/cms
   ```

   Without `GITBOOK_API_TOKEN`, falls back to public `llms.txt` plus the
   published GitBook MCP. The MCP recovers published Thai `/undefined` pages
   with stable `-th` slugs. Set `GITBOOK_MCP_DISABLED=1` only when the public
   MCP must be bypassed.

10. Seed the bilingual SEO pillars:

```bash
DATABASE_URI=… PAYLOAD_SECRET=… PUBLISH=1 \
  npm run seed:seo-pillars -w @gogocash/cms
```

11. Verify hub categories, article pages, Thai content, sitemap, metadata,
    JSON-LD, draft exclusion, custom 404, customer handoff, guest loop
    prevention, profile/wallet display, logout, and cookie preferences.

### Preview origin matrix

| Service                | Preview value                                           |
| ---------------------- | ------------------------------------------------------- |
| Customer               | `https://preview.gogocash.co`                           |
| Learn                  | `https://learn-preview.gogocash.co`                     |
| API                    | `https://api-preview.gogocash.co`                       |
| API callback allowlist | `https://learn-preview.gogocash.co/auth/learn/callback` |

Use `GOGOCASH_ENV=preview` on the Learn service and set the matching origins
above. Generate one strong `LEARN_SSO_SERVER_SECRET` in Railway and reference
the same secret from the API and Learn services; do not copy its value into the
customer app.

## Publishing

Editors save drafts in Payload and use **Publish** when ready. Public reads never use draft mode. Once published, content becomes visible on the next request.

## Footer contract

`apps/app/src/design/webDesignParity.ts`:

The Expo renderer re-exports the shared brand-shell contracts. The footer label
is **Learn Center**, and runtime customer hosts resolve its external URL by
environment:

- preview, staging, development, and local → `https://learn-preview.gogocash.co`
- `gogocash.co`, `www`, `app`, and `beta` → `https://learn.gogocash.co`
