# @gogocash/cms — GoGoCash Learn

Payload 3 CMS and public guides site for [`https://learn.gogocash.co`](https://learn.gogocash.co).

- **Public hub:** `/`
- **Public article:** `/{slug}`
- **Legacy redirects:** `/learn` and `/learn/{slug}`
- **Admin:** `/admin`
- **REST:** `/api/learn-articles`, `/api/learn-categories`, `/api/media`
- **Health:** `/health`
- **Sitemap:** `/sitemap.xml`
- **Customer SSO callback:** `/auth/learn/callback`

Public pages are React Server Components inside this Payload/Next.js service. They read the dedicated Learn Mongo through Payload's Local API, respect collection access control, and explicitly filter `_status: published`. Publishing an article updates the site without rebuilding another repository.

## Local

```bash
# From monorepo root
cp apps/cms/.env.example apps/cms/.env
# Set PAYLOAD_SECRET + DATABASE_URI (dedicated DB, e.g. gogocash-learn)

npm install
npm run dev -w @gogocash/cms
# Public: http://localhost:3002
# Admin:  http://localhost:3002/admin
```

### GitBook import (API-first)

Coordinates (GitBook MCP): org `XBOW0lbQBGPONEGmpmFV`, site `site_qQtG8`, space `W1hAeEGPXD0ZWI9rIIBz` → [gogocash.gitbook.io/doc](https://gogocash.gitbook.io/doc/).

```bash
# Preferred: GitBook API (Bearer token) — imports Thai pages whose public path is …/undefined
GITBOOK_API_TOKEN=… DRY_RUN=1 npm run seed:learn-from-gitbook -w @gogocash/cms
GITBOOK_API_TOKEN=… PUBLISH=1 npm run seed:learn-from-gitbook -w @gogocash/cms

# Fallback without token: public llms.txt (skips /undefined stubs)
DRY_RUN=1 npm run seed:learn-from-gitbook -w @gogocash/cms
```

Stable re-import key: `gitbookPageId`. Thai children get `-th` article slugs; locale titles like `ภาษาไทย` become `{Parent} (ภาษาไทย)`.

## Railway

- Dockerfile: `apps/cms/Dockerfile` (build context = monorepo root)
- Config: `apps/cms/railway.json` — sleep off, 1 replica, health `/health`
- Required vars: `DATABASE_URI`, `PAYLOAD_SECRET`, `PAYLOAD_PUBLIC_SERVER_URL=https://learn.gogocash.co`, `GOGOCASH_ENV=production`, `GOGOCASH_CUSTOMER_ORIGIN=https://app.gogocash.co`, `GOGOCASH_API_URL=https://api.gogocash.co`, and the server-only `LEARN_SSO_SERVER_SECRET` (32+ characters, matching the API service).
- Preview uses `GOGOCASH_ENV=preview`, `https://learn-preview.gogocash.co`, `https://preview.gogocash.co`, and `https://api-preview.gogocash.co`.
- **`GOGOCASH_ENV`, `GOGOCASH_API_URL` and `GOGOCASH_CUSTOMER_ORIGIN` must exist at _build_ time**, not only at runtime. `next.config.ts` evaluates the security headers while `next build` runs and Next bakes them into `routes-manifest.json`, so a runtime-only value cannot change them; they are declared as `ARG`s in `apps/cms/Dockerfile`. If they go missing the image still behaves as hosted via `NODE_ENV=production` (HSTS is never silently dropped), but the CSP will name the wrong API and customer origins.
- `/health` always returns 200 and reports `learnSso: "ready" | "configuration-error"`. Learn SSO misconfiguration disables sign-in but must not fail the container healthcheck and roll back the public content site.
- The API must allowlist the exact callback in `LEARN_SSO_REDIRECT_URIS` (for example `https://learn-preview.gogocash.co/auth/learn/callback`). Without it the API keeps serving and only Learn SSO returns 503.
- Custom domain: `learn.gogocash.co`

Use a **dedicated** Mongo database (e.g. `gogocash-learn`). Never point at the money-path API Mongo.

Learn SSO never receives the customer JWT. The API exchanges a one-time PKCE
code for a dedicated opaque token, and this service stores it only in an
HttpOnly Learn-domain cookie.

## Collections

| Slug               | Role                                               |
| ------------------ | -------------------------------------------------- |
| `learn-categories` | Public guide sections                              |
| `learn-articles`   | Markdown guides with drafts and published versions |
| `media`            | Uploads                                            |
| `users`            | Admin authentication                               |

## Supersedes

- Static Learn rendering in `gogocash-landing-page`
- [`strapi-learn-cms`](https://github.com/mygogocash/strapi-learn-cms)
