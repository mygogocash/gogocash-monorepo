# GoGoCash — Tech Stack & Architecture

> Thailand cashback platform. Turborepo monorepo with three apps sharing one NestJS API, backed by Neon PostgreSQL 19.
> **Stack and versions checked against the code:** 2026-12-12 (`package.json` × 4, `apps/app/app.config.js`, `apps/api/Dockerfile`, `packages/api-container/wrangler.jsonc`, `.depot/workflows/`, and [production cutover status](../knowledge/delivery/production-cutover-status.md)).
> The previous edition (pins verified 2026-07-14) described MongoDB, Railway and Expo SDK 57; that stack is history now. See §4.4 for what is kept for rollback.

---

## 1. System overview

```mermaid
flowchart TB
  subgraph Clients
    Admin["Admin dashboard<br/>Next.js · web"]
    App["Customer app<br/>Expo · web / iOS / Android"]
    TG["Telegram bot"]
    Aff["Affiliate networks<br/>Involve · Optimise · AccessTrade · Impact"]
  end

  subgraph CF["Cloudflare (live production + preview)"]
    W_WEB["Worker gogocash-customer-web<br/>app.gogocash.co · gogocash.co · www"]
    W_ADMIN["Worker gogocash-admin (OpenNext)<br/>admin.gogocash.co · behind Cloudflare Access"]
    C_API["Container gogocash-api<br/>api.gogocash.co · Singapore"]
    C_WORKER["Container gogocash-worker<br/>gated schedules · no public HTTP"]
    R2["R2<br/>media + encrypted pg_dump backups"]
  end

  subgraph Data
    Neon["Neon PostgreSQL 19<br/>AWS Singapore · branches production / preview"]
    FB["Firebase Auth<br/>customer phone OTP"]
  end

  subgraph Parked["Archive / parked (not a live rollback target)"]
    RW_MONGO["Railway MongoDB + mongo-backup<br/>read-only copy as of cutover"]
    CR["GCP Cloud Run + Atlas<br/>parked"]
  end

  subgraph External
    PH["PostHog"]
    RS["Resend"]
    ST["Stripe"]
    EXPO["Expo push"]
    LINE["LINE"]
    Chain["EVM chains<br/>withdraw contracts"]
  end

  Admin --> W_ADMIN
  App --> W_WEB
  W_ADMIN -->|"HTTPS + admin session"| C_API
  App -->|"HTTPS + Bearer JWT / Firebase"| C_API
  TG --> C_API
  Aff -->|"postbacks / APIs"| C_API

  C_API --> Neon
  C_WORKER --> Neon
  C_API --> R2
  C_API --> FB
  C_API --> PH
  C_API --> RS
  C_API --> ST
  C_API --> EXPO
  C_API --> LINE
  C_API --> Chain
  C_API --> Aff

  App --> FB
```

**Outside this monorepo:** marketing/landing site (`gogocash-landing-page`). Public Learn/docs live at `https://docs.gogocash.co/` (Payload Learn CMS retired).

---

## 2. Monorepo layout

```text
gogocash-monorepo/
├── apps/
│   ├── api/          # NestJS backend (contract source of truth)
│   ├── admin/        # Next.js internal dashboard (OpenNext on Cloudflare Workers)
│   └── app/          # Expo customer app (@gogocash/mobile)
├── packages/         # contracts, i18n, tsconfig, analytics-schema, brand-shell,
│                     # api-container (Cloudflare Containers harness),
│                     # customer-web-worker (Expo web export + Worker proxy),
│                     # admin-mcp, gototrack-mcp
├── .depot/workflows/ # CI/CD (Depot CI); .github/workflows is retired but for native iOS
├── cloudbuild/       # legacy GCP Cloud Build configs (Cloud Run is parked)
├── docs/             # runbooks, QA plans, this file
├── knowledge/        # concept files; AGENTS.md / CLAUDE.md are generated from them
├── turbo.json
└── package.json      # npm workspaces + turbo
```

| Concern         | Choice                                                                                 |
| --------------- | -------------------------------------------------------------------------------------- |
| Workspaces      | **npm workspaces** (`apps/*`, `packages/*`)                                            |
| Task runner     | **Turborepo ^2.11** — `build`, `lint`, `typecheck`, `test`                             |
| Node            | engines **≥ 24**; CI and the API image run **Node 26.5.1**                             |
| Package manager | **npm 12.0.1**                                                                         |
| Language        | **TypeScript 7** (`^7.0.2` in every app workspace)                                     |
| CI/CD           | **Depot CI** (`.depot/workflows/`, project `8jr212srbj`)                               |
| Branch policy   | **`main`** canonical; `preview` and `production` are deploy lanes                      |

---

## 3. Tech stack by app

### 3.1 `apps/api` — Backend

| Layer            | Technology                                                                                                                              |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Framework        | **NestJS 12** (`^12.6.0`) on **Express 5.1**                                                                                             |
| Database         | **Neon PostgreSQL 19** through **`pg` 8.23.1**, behind the data-access ports (`apps/api/src/data-access/`). `DATA_STORE=postgres` in production and preview |
| Mongo adapters   | **Mongoose ^9.12** / driver **^7.9** adapters stay in the code; `DATA_STORE` unset still means `mongo` (local dev default) |
| Migrations       | Own runner over `apps/api/src/data-access/postgres/migrations/NNNN_slug.sql` (0001–0067 on 2026-12-12); see [Neon](../knowledge/platform/neon.md) |
| Expiry           | Postgres expiry sweep (`data-access/postgres/expiry-sweep/`) in place of Mongo TTL indexes                                               |
| Auth             | **JWT** (`JWT_SECRET`, `JWT_ADMIN_SECRET`), **Firebase Admin 14**, Passport                                                              |
| Validation       | **class-validator 0.15** + global **ValidationPipe**                                                                                     |
| Security headers | **helmet 8**                                                                                                                            |
| Scheduling       | **@nestjs/schedule 12** (cron), run only by `gogocash-worker` when deployed with `enable_crons=true` (see §6.4)                          |
| Caching          | **cache-manager 7** (in-memory)                                                                                                          |
| Media            | **Cloudflare R2** through the S3 SDK (`media/r2-object-storage.service.ts`)                                                              |
| Push             | **Expo push** (`expo-server-sdk` ^8), plus email (Resend) and LINE                                                                       |
| API docs         | **Swagger** at `/doc_68bf99fed9667685c1637607`                                                                                           |
| Testing          | **Jest 30**, Supertest 7; real-database suites `npm run test:pg` (PostgreSQL 19) and `npm run test:mongo` (replica set)                  |
| Lint             | **Oxlint ^1.94**                                                                                                                         |
| Package manager  | **npm** (monorepo root lockfile; build via `npm run build -w gogocash-api`)                                                              |
| Container        | **node:26.5.1-alpine**, digest-pinned multi-stage Dockerfile (`apps/api/Dockerfile`), run on Cloudflare Containers                       |

**Key integrations:** Involve Asia, Optimise Media, AccessTrade, Impact, Stripe 22, Resend, PostHog, Cloudflare R2, Expo push, LINE, Google Drive (legacy), Telegraf, ethers (on-chain withdraw).

### 3.2 `apps/admin` — Admin dashboard

| Layer           | Technology                                                                   |
| --------------- | ---------------------------------------------------------------------------- |
| Framework       | **Next.js 16.4.6** (App Router, Turbopack dev)                               |
| UI              | **React 19.3.0**                                                             |
| Styling         | **Tailwind CSS 4** + **MUI 9.5** + **Data Grid 9.18**                        |
| Charts          | ApexCharts 7.9, Recharts 3.11, FullCalendar 6.1                              |
| Data            | **TanStack React Query 5.108**, Axios 1.20                                   |
| Auth            | **Cloudflare Access** (Google Workspace / passkey) at the edge, verified at the origin (`src/lib/cloudflareAccess.ts`); **NextAuth 4.24** session with the API |
| Hosting         | **OpenNext for Cloudflare** (`@opennextjs/cloudflare` ^1.20) + **wrangler 4.158** |
| Firebase client | **firebase 12.19**                                                           |
| Lint            | **Oxlint ^1.94**                                                             |
| Testing         | **Vitest 4.1**, Testing Library, happy-dom                                   |

**Data modes:** real API when `NEXT_PUBLIC_API_URL` is set; in-memory `/api/mock` otherwise.

**RBAC:** tiered + dynamic roles (`src/lib/rbac`).

### 3.3 `apps/app` — Customer app

| Layer         | Technology                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------- |
| Framework     | **Expo SDK 58** (`expo ~58.0.23`)                                                                           |
| Native        | **React Native 0.88.1**                                                                                     |
| Web           | **react-native-web ~0.21.4**, served by the `gogocash-customer-web` Cloudflare Worker                       |
| UI            | **React 19.3.0**                                                                                            |
| Routing       | **expo-router ~58.0.30**                                                                                    |
| Data          | TanStack React Query 5.108, custom API client                                                               |
| Auth          | **Firebase 12.19** phone OTP → `POST /auth/log-in` → API session                                            |
| Storage       | expo-secure-store ~58.0 (native), localStorage (web)                                                        |
| i18n          | react-intl 12 + web ICU catalogs                                                                            |
| Notifications | expo-notifications ~58.1; iOS Live Activity through **expo-widgets ~58.0**                                  |
| Observability | Sentry RN ~8.28, PostHog RN 5.0                                                                             |
| Android       | `compileSdkVersion` **37**, `targetSdkVersion` **36** (`app.config.js`)                                     |
| Native        | **GoGoTrack** detector module (Android, EAS dev client)                                                     |
| Testing       | Vitest 4.1 (logic + render), Playwright 1.65 (Expo web)                                                     |
| Builds        | **EAS** (`eas.json`: development → dev API, preview/closed-test → staging API, production → production API) |

**Data modes:** `fixtures` | `backend` | `disabled` via `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE`.

---

## 4. Deployment architecture

Source of truth: [production cutover status](../knowledge/delivery/production-cutover-status.md)
(verified 2026-12-10) and [environments](../knowledge/delivery/environments.md).

### 4.1 Production

| Surface      | Host                                              | Runtime                                                                  |
| ------------ | ------------------------------------------------- | ------------------------------------------------------------------------ |
| Customer web | `https://app.gogocash.co`, `gogocash.co`, `www`   | Cloudflare Worker `gogocash-customer-web`                                |
| Admin        | `https://admin.gogocash.co`                       | Cloudflare Worker `gogocash-admin` (OpenNext, behind Cloudflare Access)   |
| API          | `https://api.gogocash.co`                         | Cloudflare Container `gogocash-api` (Singapore, `CRON_ENABLED=false`)     |
| Worker       | no public HTTP                                    | Cloudflare Container `gogocash-worker` (owns the cron-gated schedules; deploy with `enable_crons=true`) |
| Database     | —                                                 | Neon PostgreSQL 19, branch `production` (AWS Singapore `ap-southeast-1`) |

Containers use `scheduling_policy: "durable_object"` with `locationHint: "apac-se"`
(`standard-1` instances), which places them in Singapore next to Neon.

### 4.2 Preview (staging)

Staging is the preview environment. `admin-staging` and `app-staging` were
retired on 25 Nov 2026, on Fronk's word; `api-staging` is still an alias of
the preview API.

| Service      | Host                                | Runtime                                        |
| ------------ | ----------------------------------- | ---------------------------------------------- |
| API          | `https://api-preview.gogocash.co`   | Cloudflare Container `gogocash-api-preview`    |
| Admin        | `https://admin-preview.gogocash.co` | Cloudflare Worker `gogocash-admin-preview`     |
| Customer web | `https://preview.gogocash.co`       | Cloudflare Worker `gogocash-customer-web-preview` |
| Database     | —                                   | Neon PostgreSQL 19, branch `preview`           |

### 4.3 CI/CD

All scheduled CI/CD runs on **Depot CI** (`.depot/workflows/`). GitHub Actions is
retired except `native-ios-macos.yml` (manual macOS iOS builds).

- **CI:** `ci.yml` — path-filtered PR gate into `main` (`CI gate`)
- **Edge deploy:** `cloudflare-workers.yml` — push to `preview` / `production` builds and deploys the admin (OpenNext) and customer web Workers, then verifies them live
- **API deploy:** `cloudflare-api-container.yml` — manual; builds `apps/api/Dockerfile` on Depot, deploys the Container Worker, verifies `/health`, `/health/ready` and `/offer/deployment-proof`, and rolls back with `wrangler rollback` on failure
- **Database:** `postgres-migrate.yml` (auto-apply on `preview`, dry-run drift gate on `production`, manual `main`-only apply), `postgres-backup.yml` (daily encrypted dump to R2), `postgres-restore-drill.yml` (weekly)
- **Native:** `native-android.yml`, `native-ios.yml` (EAS)

See [`.depot/workflows/README.md`](../.depot/workflows/README.md) and
[deploy lanes](../knowledge/delivery/deploy-lanes.md).

### 4.4 Rollback and archive

- **Edge, API, worker:** Cloudflare Worker version rollback (`wrangler rollback`).
- **Database:** Railway `MongoDB` + `mongo-backup` kept as a read-only historical copy from 2026-12-10. It stopped at cutover, so it lacks every write made in Neon since. Do not roll back to it (`DATA_STORE=mongo`) until a founder-approved reconciliation procedure is documented. It may be deleted after about 2026-12-17, once the Neon and R2 backups have soaked cleanly (founder's call). See [production cutover status](../knowledge/delivery/production-cutover-status.md) and [kill switches](../knowledge/delivery/kill-switches.md).
- **Parked:** GCP Cloud Run (scale to zero) and MongoDB Atlas. See [legacy GCP](../knowledge/delivery/legacy-gcp.md) and [`docs/gcp-cicd.md`](./gcp-cicd.md).
- Never run schedulers on two stacks at once.

### 4.5 Local development

| Service             | Port  | Notes                                                                 |
| ------------------- | ----- | --------------------------------------------------------------------- |
| API                 | 8080  | `npm run start:dev` in `apps/api`                                     |
| Admin               | 3000  | `npm run dev` in `apps/admin`                                         |
| Customer (Expo web) | 8081  | `npx expo start --web --port 8081`                                    |
| Database            | 27017 | Local Mongo replica set `rs0` (`DATA_STORE` unset); or a local Postgres with `DATA_STORE=postgres` + `POSTGRES_URL` |

See [`docs/E2E_QA_PLAN.md`](./E2E_QA_PLAN.md) and [Cursor Cloud](../knowledge/delivery/cursor-cloud.md) for local setup.

### 4.6 Secrets & config

Cloudflare Container and Worker deploys read their runtime values from
Cloudflare (lane-scoped vars and secrets); deploy credentials are Depot CI
secrets scoped per workflow and branch. Neon connection strings are
branch-scoped (see [Neon rules](../knowledge/platform/neon.md)). GCP Secret
Manager only backs the parked Cloud Run services.

Admin uses `NEXTAUTH_SECRET`, `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD` and the
public `NEXT_PUBLIC_API_URL`. Customer uses `EXPO_PUBLIC_*` baked at build time.

---

## 5. Data architecture

### 5.1 Primary store

| Environment | Store                                             | Notes                                                    |
| ----------- | ------------------------------------------------- | -------------------------------------------------------- |
| Production  | Neon PostgreSQL 19, project `gogocash`, branch `production` | `DATA_STORE=postgres`, `POSTGRES_PRODUCTION_ENABLED=1` since the 9 Dec 2026 cutover |
| Preview     | Neon PostgreSQL 19, branch `preview`              | Migrations auto-apply on `preview` pushes                |
| Local       | Mongo `rs0` or local Postgres                     | Code default is `mongo` when `DATA_STORE` is unset       |
| Archive     | Railway MongoDB (read-only)                       | Copy as of cutover, lacks Neon writes; see §4.4          |

**Single logical database** — all apps read/write through the API; admin never talks to the database directly.
Modules reach the database through ports with a Postgres and a Mongo adapter each; see
[data-access pattern](../knowledge/practice/data-access-pattern.md).

### 5.2 Media

- **Primary:** Cloudflare R2, per-environment buckets (see [media buckets](../knowledge/delivery/media-buckets.md))
- **Legacy:** Google Drive file IDs (still render/delete on replace)
- Served via `StoredMediaService` (`apps/api/src/media/`)

### 5.3 Core domains (conceptual)

| Domain          | Examples                                           | Owner module        |
| --------------- | -------------------------------------------------- | ------------------- |
| Users           | `users`, MyCashback links                          | `user/`             |
| Admins          | `useradmins`                                       | `admin/user-admin/` |
| Offers & brands | `offers`, categories, coupons, banners, top brands | `offer/`, `brand/`  |
| Affiliates      | deeplinks, conversions                             | `involve/`          |
| Money           | withdrawals, methods, conversions, fee rates       | `withdraw/`         |
| Engagement      | points, quests, referrals                          | `point/`            |
| Ops             | missing orders, wallet adjustments, search config  | `admin/*`           |
| GoGoTrack       | merchant detection config                          | `gototrack/`        |

The names are the historical collection names; on Postgres each lives in tables
created by the numbered migrations.

---

## 6. API architecture (NestJS monolith)

### 6.1 Module map

```text
apps/api/src/
├── main.ts              # bootstrap, CORS, Swagger, ValidationPipe
├── app.module.ts        # root wiring
├── worker.ts            # gogocash-worker entry (schedules, no public HTTP)
├── data-access/         # ports + Postgres/Mongo adapters, migrations, expiry sweep
├── auth/                # customer + shared guards
├── user/                # profiles, MyCashback
├── offer/               # catalog, favorites, banners, coupons
├── brand/               # brand catalog
├── catalog/             # commerce catalog, carts, Stripe commerce payments
├── involve/             # Involve Asia sync, deeplinks, postbacks
├── withdraw/            # balance, methods, bank/on-chain withdraw, crons
├── point/               # points, quests, referral points
├── admin/               # all admin-facing REST (see below)
├── analytics/           # PostHog
├── media/               # R2 uploads (StoredMediaService)
├── google-drive/        # legacy Drive integration (migration path)
├── email/               # Resend
├── customer-billing/    # Stripe
├── gototrack/           # detection merchants API
├── policy/              # policy terms
├── tasks/               # admin break-glass job triggers
└── telegram-bot/        # optional Telegraf module
```

### 6.2 Request lifecycle

```mermaid
sequenceDiagram
  participant C as Client
  participant Ctrl as Controller
  participant G as Guard
  participant S as Service
  participant DB as Neon Postgres
  participant Ext as External API

  C->>Ctrl: HTTP request
  Ctrl->>G: canActivate()
  alt Customer route
    G->>G: JWT or Firebase ID token
  else Admin route
    G->>G: JWT_ADMIN + RolesGuard
  end
  G->>Ctrl: user context
  Ctrl->>S: business logic
  S->>DB: data-access port (pg)
  S->>Ext: optional (Involve, FX, chain, etc.)
  S->>Ctrl: DTO response
  Ctrl->>C: JSON
```

### 6.3 Admin API surface (`admin/`)

Controllers include: dashboard, transactions, wallets, missing orders, referrals, credit scores, membership, subscriptions, discover, search, commission management, plus core admin auth/user CRUD on `AdminController`.

**Also at root level (not under `admin/`):** `catalog/` exposes public catalog/commerce routes and admin catalog/commerce controllers (`CatalogController`, `AdminCatalogController`, `CommerceController`, etc.).

Guards: **AuthAdminGuard** (`jwt-auth-admin.guard.ts`), **RolesGuard**, **RateLimitGuard**. Customer routes use **FirebaseAuthGuard** / **JwtAuthGuard**.

### 6.4 Background jobs

- **Cron** via `@nestjs/schedule` in `withdraw/cronjob/` and elsewhere (conversion sync, points, offer updates). The legacy cron gate runs them unless `CRON_ENABLED` is the literal `false` (unset means on). Only the `gogocash-worker` container should run them. `gogocash-api` always deploys with `CRON_ENABLED=false`. `gogocash-worker` gets `CRON_ENABLED=true` only when its deploy passes `enable_crons=true`; a worker deploy with default inputs writes `CRON_ENABLED=false` and the scheduled jobs stop without an error. `.depot/workflows/cloudflare-api-container.yml` pins `SCHEDULER_LOCK_ENABLED=1` on every API container deploy. See [kill switches](../knowledge/delivery/kill-switches.md)
- **Quest auto-close cron** (`point/quest-auto-close.cron.ts`) — runs every
  minute and stores `status: 'close'` on quests whose end date has passed,
  applying the same date-derived rule (`deriveQuestStatus`) the admin renders
  from, so the stored field can lag the screen by a minute but never disagree
  with it. Gated by `QUEST_AUTO_CLOSE_ENABLED` (only the literal string `false`
  disables) on top of the `CRON_ENABLED` legacy-cron gate. Disabling it
  re-strands every month-end until an operator closes the quest by hand.
- **Not behind the cron gate:** the Involve token prewarm (`involve/involve-token-prewarm.cron.ts`) runs in every API process, the API container included; quest task-v2 jobs follow `QUEST_TASK_V2_ENABLED`.
- **Telegram poller:** On Cloudflare, `.depot/workflows/cloudflare-api-container.yml` pins `TELEGRAM_POLLER_ENABLED=false` on every API container deploy, the worker included, and `enable_crons=true` does not change it, so as deployed no container runs the poller (read from the workflow on 2026-12-12). Which service should own it is an open decision.
- **HTTP triggers** via `TasksController` for admin break-glass (protected by admin auth)
- **Quest task-v2 outbox consumer** — drains `affiliate_conversion` outbox
  rows and credits quests transactionally; gated by `QUEST_TASK_V2_ENABLED`.
  As of 2026-07-18 (Mongo era) it was true on dev + staging and not enabled in
  production; its state on the Postgres stack was not rechecked for this
  edition. Note: if a required index conflicts (e.g.
  `conversion_id_1` still unique), `assertReady()` failures are swallowed by
  the drain loop and outbox rows sit `status: pending, attempts: 0` with no
  error logs.

---

## 7. Authentication architecture

Two separate identity paths converge on the same API.

### 7.1 Customer (Expo app)

```mermaid
sequenceDiagram
  participant U as User
  participant App as Expo app
  participant FB as Firebase Auth
  participant API as NestJS API

  U->>App: Phone OTP on /login
  App->>FB: verify phone
  FB-->>App: Firebase ID token
  App->>API: POST /auth/log-in (Firebase token)
  API->>API: verify token, upsert user
  API-->>App: backend JWT + user (15 session fields)
  App->>App: persist session (SecureStore / localStorage)
  App->>API: Bearer JWT on protected routes
```

**Guard:** `FirebaseAuthGuard` — accepts backend JWT **or** Firebase ID token (auto-refresh path).

**Mobile backend mode excludes:** Crossmint, Web3/ethers, on-chain withdraw, crypto payout tab.

### 7.2 Admin (Next.js)

```mermaid
sequenceDiagram
  participant U as Admin user
  participant CFA as Cloudflare Access
  participant UI as Next.js admin
  participant NA as NextAuth
  participant API as NestJS API

  U->>CFA: Google Workspace / passkey
  CFA->>UI: request + Cf-Access-Jwt-Assertion (verified at origin)
  U->>UI: /signin
  UI->>NA: Credentials provider
  NA->>API: POST /admin/login
  API-->>NA: admin JWT + role
  NA->>UI: NextAuth JWT session (7d)
  UI->>API: Authorization Bearer (accessToken)
```

**Enforcement layers (admin UI):**

0. **Edge** — Cloudflare Access in front of `admin.gogocash.co` and `admin-preview`, re-verified at the origin (`src/lib/cloudflareAccess.ts`)
1. **UI** — `usePermissions()`, `<Can>`, sidebar filtering
2. **Route proxy** — `src/proxy.ts` → `/403` by built-in role tiers
3. **API** — `RolesGuard` + permission checks on write routes

---

## 8. Customer app architecture

### 8.1 Layering

```text
app/                     # expo-router file routes
src/
├── screens/             # route screen components
├── components/          # shared UI (BrandCard, shells, etc.)
├── account/             # customerAccountResource — fixtures vs backend seam
├── api/                 # client, mappers, DTO types
├── auth/                # session store, guards, Firebase login
├── navigation/          # route catalog, auth requirements
├── design/              # web parity constants
├── theme/               # light/dark tokens
└── gototrack/           # detection UI + hooks
```

### 8.2 Data flow (backend mode)

```text
Screen
  └─ useCustomerAccountResource({ resourceId, fixtureData })
       ├─ fixtures  → synchronous fixtureData
       ├─ disabled  → empty/disabled state
       └─ backend   → React Query → createMobileApiClient(apiUrl)
                            └─ Bearer from session; 401 → clearSession
  └─ mapper transforms API DTO → same view-model as fixtures
```

**Key principle:** screens never branch on raw API shape inline — mappers normalize to fixture-shaped view models.

### 8.3 Routing & auth

- **expo-router** file-based routes under `app/`
- **Stack.Protected** in `app/_layout.tsx` for auth-gated routes
- Public: home, shops, brand, login; protected: wallet, profile, withdraw, favorites, etc.

---

## 9. Admin frontend architecture

```text
src/
├── app/
│   ├── (admin)/         # authenticated shell + sidebar
│   ├── (full-width-pages)/  # signin, errors
│   └── api/
│       ├── auth/[...nextauth]/
│       └── mock/[...path]/  # in-memory mock API (no NEXT_PUBLIC_API_URL)
├── components/<feature>/    # OffersTable, FormOffer, WithdrawDetail, …
├── layout/                  # AppSidebar, AppHeader
├── lib/
│   ├── api.ts               # ApiClient singleton
│   ├── axios/               # interceptors
│   ├── rbac/                # permissions matrix
│   └── mockApiCore.ts       # mock routing + RBAC on writes
├── proxy.ts                 # Next.js 16 edge route guard
└── types/                   # API DTO types (keep in sync with api/)
```

---

## 10. Cross-app integration (E2E contract)

For admin changes to appear in the customer app:

| Requirement   | Admin                 | Customer                                  |
| ------------- | --------------------- | ----------------------------------------- |
| Same API host | `NEXT_PUBLIC_API_URL` | `EXPO_PUBLIC_API_URL`                     |
| Real data     | not mock mode         | `EXPO_PUBLIC_ACCOUNT_DATA_SOURCE=backend` |
| Shared DB     | —                     | via API only                              |

Example propagation: **Admin enables brand + saves top brands** → `PUT /admin/top-brands` → `GET /offer/top-brands` → customer home Top Brands rail.

---

## 11. External systems

| System                      | Role                                                |
| --------------------------- | --------------------------------------------------- |
| **Involve Asia / Optimise / AccessTrade / Impact** | Offer ingestion, commissions, postbacks, deeplinks |
| **Firebase**                | Customer phone auth (staging: `gogocash-staging`)   |
| **Neon**                    | PostgreSQL 19 (production + preview branches)       |
| **Cloudflare**              | Workers, Containers, R2, Access, DNS/edge           |
| **Expo push / LINE**        | Push and LINE notifications                         |
| **Stripe**                  | Customer subscription billing (server-side)         |
| **Resend**                  | Admin invite, password reset, transactional email   |
| **PostHog**                 | Product analytics (API truth events + customer app) |
| **Telegram**                | Bot login + ops alert groups                        |
| **EVM RPC + contracts**     | On-chain withdraw (admin approve flow)              |
| **ExchangeRate API**        | FX for withdraw balance (cached, fail-closed)       |

---

## 12. CI / quality gates

| App   | Required gates                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------- |
| API   | **typecheck** · **lint** · **unit tests** (3 shards); real-database suites run outside the PR gate (`postgres-specs.yml` nightly, `mongo-recorded-nightly.yml`) |
| Admin | **typecheck** · **lint:ci** · **vitest**                                                                 |
| App   | **typecheck** · **vitest** (3 shards + merge)                                                            |
| Repo  | knowledge drift guard · Squawk on migrations · knip + links · gitleaks                                   |

Path-filtered in `.depot/workflows/ci.yml`; every job feeds `CI gate`. Deploys are **not** in CI — see §4.3.

---

## 13. Security architecture (summary)

See [`SECURITY_HARDENING.md`](../SECURITY_HARDENING.md) for full register.

| Area             | Control                                                             |
| ---------------- | ------------------------------------------------------------------- |
| Input            | Global ValidationPipe on API                                        |
| Withdraw         | Balance gate, pending + admin approve, serialized bank-transfer txn |
| IDOR             | Withdraw methods scoped to `{ _id, user_id }`                       |
| Involve AI route | Fail-closed API key (`INVOLVE_AI_API_KEY`)                          |
| Admin session    | 7-day NextAuth max age                                              |
| FX               | Cached + timeout + fail-closed (no silent zero balance)             |

---

## 14. Planned evolution

| Item                                    | Status                          |
| --------------------------------------- | ------------------------------- |
| `packages/contracts` — shared API types | Landed (#19) — offer display tags + missing-order claim; further domains incremental |
| `packages/i18n` — shared ICU catalogs   | Landed (#19) — base `en/th.json`; mobile overlays stay in `apps/app` |
| `packages/tsconfig` — shared TS bases   | Landed (#19) — `base.json` + `react-native.json` presets |
| BFF for admin token relay + revocation  | Open (#43)                      |
| Quest task-v2 (transactional quest crediting) | Enabled on dev + staging 2026-07-18 — 18 required indexes + fence doc in place, conversion identity uniqueness moved to composite index, 7/7 exact-once acceptance passed, #353 closed; production NOT yet enabled. Rollback: set `QUEST_TASK_V2_ENABLED=false` (`conversion_id_1` must stay non-unique) |
| Production cutover to Neon + Cloudflare | Done — database 9 Dec 2026, API/worker on Cloudflare Containers 10 Dec 2026 |
| Railway Mongo archive deletion          | Founder's call, after about 2026-12-17 and a clean soak of the Neon + R2 backups |

---

## 15. Key version pins (from `package.json`, 2026-12-12)

| Package                        | Version                           |
| ------------------------------ | --------------------------------- |
| Node                           | engines ≥ 24; CI/image 26.5.1     |
| npm                            | 12.0.1                            |
| TypeScript (workspaces)        | ^7.0.2                            |
| React / React DOM              | 19.3.0                            |
| NestJS (`@nestjs/common` etc.) | ^12.6.0                           |
| pg                             | 8.23.1                            |
| Mongoose / mongodb driver      | ^9.12.3 / ^7.9.1 (rollback adapters) |
| Express                        | ^5.1.0                            |
| firebase-admin (api)           | ^14.5.1                           |
| expo-server-sdk (api)          | ^8.0.0                            |
| Next.js (admin)                | 16.4.6 (pinned)                   |
| @opennextjs/cloudflare         | ^1.20.19                          |
| wrangler (admin)               | 4.158.0                           |
| next-auth                      | ^4.24.13                          |
| firebase (admin / app)         | ^12.19.0 / ^12.19.0               |
| @mui/material                  | ^9.5.0                            |
| @mui/x-data-grid               | 9.18.0                            |
| Tailwind CSS (admin)           | ^4.3.2                            |
| Expo (app)                     | ~58.0.23                          |
| expo-router                    | ~58.0.30                          |
| React Native                   | 0.88.1                            |
| react-native-web               | ~0.21.4                           |
| expo-widgets                   | ~58.0.27                          |
| Jest (api)                     | ^30.5.2                           |
| Vitest (admin / app)           | ^4.1.12 / ^4.1.12                 |
| Turbo (root)                   | ^2.11.13                          |
| Lint (API / admin)             | Oxlint ^1.94.0                    |

Full upgrade history and staged rollout gates: [`UPGRADE_PLAN.md`](../UPGRADE_PLAN.md).

---

## Related docs

- [`README.md`](../README.md) — monorepo overview
- [`docs/E2E_QA_PLAN.md`](./E2E_QA_PLAN.md) — local end-to-end QA
- [`apps/api/README.md`](../apps/api/README.md) — API module deep dive
- [`apps/app/docs/api-integration.md`](../apps/app/docs/api-integration.md) — customer backend wiring
- [`apps/admin/docs/RBAC.md`](../apps/admin/docs/RBAC.md) — admin permissions
- [`docs/gcp-cicd.md`](./gcp-cicd.md) — Cloud Build runbook (parked GCP path)
- [`knowledge/delivery/production-cutover-status.md`](../knowledge/delivery/production-cutover-status.md) — live production runtime
- [`knowledge/platform/neon.md`](../knowledge/platform/neon.md) — Neon rules and the migration runner
- [`SECURITY_HARDENING.md`](../SECURITY_HARDENING.md) — auth/money hardening
