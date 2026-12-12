# GoGoCash 💸⚡

> **Thailand's cashback & rewards platform.** One Turborepo monorepo shipping a
> NestJS money API, a Next.js admin console, and an Expo app that runs on
> **iOS · Android · Web** from a single codebase.

<div align="center">

[![release](https://img.shields.io/badge/release-v1.0.7-00B14F?style=for-the-badge)](docs/releases/v1.0.7.md)
![node](https://img.shields.io/badge/node-%E2%89%A524-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![typescript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![tests](https://img.shields.io/badge/tests-1%2C213_files-success?style=for-the-badge)
![CI](https://img.shields.io/badge/CI-Depot-FF6B35?style=for-the-badge)

![nestjs](https://img.shields.io/badge/NestJS-11-E0234E?logo=nestjs&logoColor=white)
![nextjs](https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white)
![react](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![expo](https://img.shields.io/badge/Expo-57-000020?logo=expo&logoColor=white)
![rn](https://img.shields.io/badge/React_Native-0.86-61DAFB?logo=react&logoColor=black)
![mongo](https://img.shields.io/badge/Mongoose-9-47A248?logo=mongodb&logoColor=white)
![stripe](https://img.shields.io/badge/Stripe-22-635BFF?logo=stripe&logoColor=white)
![railway](https://img.shields.io/badge/Railway-deploy-0B0D0E?logo=railway&logoColor=white)
![cloudflare](https://img.shields.io/badge/Cloudflare-edge-F38020?logo=cloudflare&logoColor=white)
![turborepo](https://img.shields.io/badge/Turborepo-monorepo-EF4444?logo=turborepo&logoColor=white)

</div>

**188 live brands.** Real money, real users, real affiliate postbacks.
`gogocash.co` and `app.gogocash.co` both serve `apps/app` through
**Cloudflare → Railway → nginx**. This is the thing that actually pays people.

```
Node ≥24 · npm 12.0.1 workspaces · Turborepo · TypeScript · 1,213 test files
```

Current release: [v1.0.7 deep release record](docs/releases/v1.0.7.md) · [GitHub Release](https://github.com/mygogocash/gogocash-monorepo/releases/tag/v1.0.7)

---

## 📊 By the numbers

Counted from this tree, not vibes. Reproduce any of it with the one-liners in
[`docs/repo-stats.md`](docs/repo-stats.md).

| | | | |
|---|---|---|---|
| **553,322** lines TS/TSX | **318,998** source | **234,324** test | **0.73:1** test-to-source |
| **407** HTTP handlers | **51** controllers | **36** `@Module()` | **111** Mongo schemas |
| **63** expo-router routes | **3** platforms, 1 codebase | **6** shared packages | **145** prod deps |
| **2,802** commits | **16** contributors | **1,022** PRs merged | since **2025-09-13** |
| **188** live brands | **13** categories | **94** knowledge concepts | **13** knowledge domains |

### Test-to-source ratio, per workspace

The API is the money path, so it carries the heaviest coverage — nearly 1:1 with
its own source. Admin is the thinnest, and that's a known gap, not a boast.

```
apps/api    ████████████████████████████████████████████  0.97:1   122,314 / 125,561
apps/app    ██████████████████████████████████████░░░░░░  0.83:1    82,925 /  99,947
apps/admin  ████████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░  0.34:1    29,085 /  84,567
─────────────────────────────────────────────────────────────────────────────────────
overall     ██████████████████████████████████░░░░░░░░░░  0.73:1   234,324 / 318,998
```

---

## 🗺️ The map

Three apps, six shared packages. That's the whole surface area.

| Path | What it is | Stack | Ships to |
|------|-----------|-------|----------|
| `apps/api` | Money API — cashback mint, withdraw, points, quests, affiliate postbacks | **NestJS 11** · Mongoose 9 · Stripe 22 | Railway (Docker, **1 replica**) |
| `apps/app` | Customer app — discovery, wallet, GoGoQuest, GoGoTrack | **Expo 57** · expo-router 57 · RN 0.86 | EAS (iOS/Android) + Railway (web, nginx) |
| `apps/admin` | Ops console — offers, brands, fees, withdrawals, partners | **Next.js 16** · React 19 · Tailwind 4 | Railway (Docker) |

| Package | Job |
|---------|-----|
| `@gogocash/contracts` | Shared DTOs / response types — **backend and frontend stay 1:1** |
| `@gogocash/i18n` | ICU catalogs (web-synced vs mobile-overlay split preserved) |
| `@gogocash/brand-shell` | Cross-surface brand tokens, nav, destinations |
| `@gogocash/analytics-schema` | Typed event contracts so telemetry can't drift |
| `@gogocash/gototrack-mcp` | MCP server for GoGoTrack tooling |
| `@gogocash/tsconfig` | Shared base configs |

### Agent tooling (`.mcp.json`)

MCP servers available to Claude Code and other MCP clients in this repo. Each
reads its credential from your **shell environment** — no secret is ever stored
in `.mcp.json`, which holds `${VAR}` references only.

| Server | What it does | Env var needed |
|---|---|---|
| `gototrack` | GoGoTrack tooling (built from `packages/gototrack-mcp`) | `POSTHOG_PROJECT_TOKEN` (optional — analytics only) |
| `mongodb-local` | **Read-only** queries against your local dev Mongo (`mongodb://localhost:27017/gogocash`). Never points at production | none |

PostHog is deliberately not listed here: analytics access comes from a
PostHog connector configured per developer in their own client, not from this
file. Adding a second, repo-level PostHog server would only duplicate it — and
would fail to start for anyone who has not exported a personal API key.

Servers whose env var is absent simply fail to start — the rest keep working.

> **Contract-first, always.** DTOs and schemas get defined before handlers.
> Shared types live in `packages/contracts` — if the API and the app disagree
> about a shape, that's a bug, not a preference.

The marketing/landing site lives in its **own repo**
(`mygogocash/gogocash-landing-page`). Learn/docs content is on
[docs.gogocash.co](https://docs.gogocash.co/) — the former Payload Learn CMS was
retired.

---

## 🏗️ Architecture, no hand-waving

```mermaid
flowchart LR
    subgraph clients["📱 Clients"]
        IOS["iOS<br/>EAS build"]
        AND["Android<br/>EAS + GoGoTrack"]
        WEB["Web<br/>static export"]
        MINI["LINE LIFF<br/>Telegram Mini App"]
    end

    CF["☁️ Cloudflare<br/>TLS · image resize · cache"]

    subgraph railway["🚂 Railway"]
        NGX["nginx<br/>apps/app shell<br/>+ /ingest proxy"]
        API["NestJS API<br/>36 modules · 407 handlers<br/>⚠️ 1 replica"]
        ADM["Next.js admin"]
    end

    subgraph data["💾 State"]
        MDB[("MongoDB<br/>111 schemas")]
        R2[("Cloudflare R2<br/>media + backups")]
    end

    subgraph ext["🔌 External"]
        AFF["Involve · Optimise<br/>Accesstrade"]
        STR["Stripe"]
        PH["PostHog"]
        FB["Firebase auth"]
    end

    IOS & AND --> CF
    WEB & MINI --> CF
    CF --> NGX
    CF --> API
    CF --> ADM
    NGX -. "/ingest first-party" .-> PH
    API --> MDB
    API --> R2
    API <--> AFF
    API --> STR
    API --> FB
    ADM --> API
```

**API** — 36 `*.module.ts` modules across 37 top-level directories under
`apps/api/src`. That module boundary *is* the scaling unit: money-path modules
(`point`, `withdraw`, `involve`, `quest-task-engine`) stay out of presentation
concerns.

**Customer app** — one Expo codebase, three platforms. Web exports static
(`expo export --platform web`) and is served by nginx, which emits a root
`index.html` plus a per-route `index.html`; nginx tries the file, then the
directory index, then the SPA shell. nginx also reverse-proxies PostHog
first-party on `/ingest` so telemetry survives blockers. The origin is
intentionally frameable by **Telegram Mini App**, **LINE LIFF**, and
`us.posthog.com` (in-app Heatmaps embeds this origin over its overlay) — that
`frame-ancestors` allowlist is load-bearing, not decoration. Add
`X-Frame-Options: DENY` and both Mini Apps go blank. Since #1264 the same policy
drops `'unsafe-inline'` from `script-src` and carries four `sha256` pins: two for
the inline blocks left in `public/index.html`, two for Cloudflare's edge-injected
Google Tag Gateway inlines (#1247). A new inline `<script>` needs a new hash or
it is refused.

**Money path is R0.** Cashback mint, withdrawal, and reconciliation corrections
are irreversible. Tests before code, no exceptions.

```mermaid
sequenceDiagram
    autonumber
    participant U as 👤 User
    participant A as 📱 App
    participant API as ⚙️ API
    participant N as 🔗 Affiliate network
    participant M as 🏪 Merchant
    participant DB as 💾 Mongo

    U->>A: taps a brand
    A->>API: mint tracking link (aff_sub)
    API->>DB: record click + aff_sub
    API-->>A: signed deeplink
    A->>M: open (network-attributed)
    U->>M: purchase
    M->>N: conversion
    N->>API: 🔒 signed postback
    Note over API: verify signature · idempotency key<br/>reject replay · R0 from here
    API->>DB: mint pending cashback
    Note over DB: validation window<br/>(per-offer terms)
    API->>DB: confirm → points
    U->>API: withdraw request
    Note over API: immutable audit trail<br/>PDPA + GDPR
    API-->>U: 💸 payout
```

Every hop past the postback is **irreversible**. That's why the signature
check, the idempotency key and the replay rejection are all upstream of the
mint — a bad write here isn't recoverable without the offsite backup.

### ⚠️ One documented contradiction

The API runs its money cron **in-process**, which pins the API to
**1 replica** — a second would double-run the cron against the money path. So
horizontal scaling of the API is **blocked until the cron is extracted** to a
scheduler or a leader-elected worker.

`apps/api/railway.json` pins `numReplicas: 1`, and 38 `@Cron` decorators across
17 files under `apps/api/src` still register against `ScheduleModule.forRoot()`.
Nothing has been extracted. (`apps/admin` and `apps/app` are also pinned to 1
replica, but for their own reasons — neither runs a cron.)

This is recorded rather than resolved, because resolving it is real work and not
a config change. Do **not** bump the replica count to satisfy a scaling target.

---

## 🚀 Delivery lanes

```mermaid
flowchart TD
    DEV["👨‍💻 commit"] --> PC{{"🪝 pre-commit<br/>gitleaks"}}
    PC --> PP{{"🪝 pre-push<br/>typecheck · lint · coverage<br/>security · delivery · dependency<br/>knowledge · ci-workflows<br/>knip · md-links"}}
    PP --> PR["📥 Pull request"]
    PR --> DEPOT{{"🏗️ Depot CI · 8jr212srbj<br/>10 workflows"}}
    DEPOT --> MAIN["🌿 main"]
    MAIN --> PROMOTE{{"⏩ promote --ff-only<br/>admin approval"}}
    PROMOTE --> DEPLOY["🚂 Railway<br/>path-matched per service"]
    MAIN -.-> EAS["📦 EAS<br/>native builds"]
    EAS -.-> OTA["📡 OTA<br/>JS-only fixes"]

    GHA["❌ GitHub Actions"] -.->|"retired for cost"| DEPOT

    style DEPOT fill:#FF6B35,color:#fff
    style DEPLOY fill:#0B0D0E,color:#fff
    style GHA fill:#6b7280,color:#fff
    style PROMOTE fill:#00B14F,color:#fff
```

| Lane | Engine | Notes |
|------|--------|-------|
| **CI** | **Depot CI** (project `8jr212srbj`) | 10 workflows in `.depot/workflows/`: `ci` · `devsecops` · `docker-cache` · `images` · `native-android` · `native-ios` · `posthog-control-plane` · `pre-deploy-verify` · `mongo-restore-drill` · `railway-config-drift` |
| **Deploy** | **Railway** | Auto-deploys on merge to the deploy branch, path-matched per service |
| **Native** | **EAS** | Android/iOS builds; OTA for JS-only fixes to preserve native build quota |
| **Edge** | **Cloudflare** | TLS, image resizing on `media.gogocash.co`, cache purge |
| **Media** | **Cloudflare R2** | Brand banners/logos + offsite Mongo backups |

**GitHub Actions is retired.** `.github/workflows/` holds only a README plus
`_retired/` for break-glass restore. Private-repo Actions minutes bill, Depot is
already paid for, and dual-running double-fired side-effect jobs (backup
break-glass, docker bake, pre-deploy verify). `scripts/ci-workflows.test.mjs`
asserts **zero** active workflows so it can't quietly come back. Dependabot still
opens PRs — gated by Depot CI + git hooks. See
[`docs/depot.md`](docs/depot.md) and
[`docs/GITHUB-ACTIONS-RETIREMENT.md`](docs/GITHUB-ACTIONS-RETIREMENT.md).

---

## 🧪 Testing — the gates are real

**1,213 test files**: `apps/api` 466 · `apps/app` 518 · `apps/admin` 229.

```bash
rm -f bun.lock bun.lockb   # only if one is left over: Bun reads it instead of package-lock.json
bun install                # all workspaces (npm ci also works; package-lock.json stays the lockfile)
npm run build              # turbo run build
npm run lint
npm run typecheck
npm run test
```

On a branch that changes `package-lock.json` or the `trustedDependencies` or
`allowScripts` list in the root `package.json`, install with `npm ci` instead: Bun runs
install scripts by package name, npm by exact version (see
[`knowledge/platform/workspaces.md`](knowledge/platform/workspaces.md)).
`node scripts/agent-doctor.mjs` prints the command that fits the checkout it runs in.

`.githooks/` is where enforcement actually lives:

| Hook | Gates |
|------|-------|
| `pre-commit` | `scripts/check-legal-placeholders.sh`, then **gitleaks** on the staged diff — the only automated secret scan in the repo, and it blocks if the binary is missing |
| `pre-push` | Path-filtered: `typecheck` · `lint:ci` · unit + coverage (api/app/admin) · `@gogocash/analytics-schema`, `@gogocash/brand-shell` and `@gogocash/gototrack-mcp` suites · `test:delivery-scripts` · `test:knowledge` + `knowledge:validate` + `knowledge:check` · `test:ci-workflows` · `test:security`. Always, unfiltered: `test:dependency-hygiene` · `knip` dead-code · `check:links`. No secret scan runs here — that is `pre-commit`'s job |

TDD is the house rule: **no production code without a failing test that demanded
it.** Red → green → refactor. Commit at green, never commit red. *"Should work
now"* is banned — show the output or it didn't happen.

---

## 📡 Observability & integrations

- **PostHog** — product telemetry, first-party proxied through nginx `/ingest`.
  Also OTLP logs behind `POSTHOG_LOGS_ENABLED` and consent-gated web heatmaps.
- **Sentry** — installed and wired, deliberately dormant. `@sentry/react-native`
  ~7.11.0 ships in `apps/app`, and `src/observability/client.ts` calls
  `Sentry.init()` — but only when `EXPO_PUBLIC_SENTRY_DSN` resolves non-empty
  (`env.ts:37`, `app.config.js:364`). Founder policy (#1142,
  [`docs/sentry-native-eas.md`](docs/sentry-native-eas.md)) keeps that DSN unset
  in every EAS and Railway profile, so nothing is captured today. Do not delete
  the SDK, and do not switch it on without the reviewed follow-up.
- **Firebase** — auth (admin SDK 14). `EXPO_PUBLIC_*` is inlined into the client
  bundle at build time, so **nothing secret may ever carry that prefix**.
- **Stripe 22** — commerce checkout. `price_amount` is in **satang** (minor
  units) and flows into Stripe's `unit_amount` unscaled.
- **Resend** — transactional mail.
- **Affiliate networks** — Involve (+ Xtra), Optimise, Accesstrade.
- **LINE / LIFF · Telegram Mini App** — first-class embedded surfaces.

---

## 🎯 Non-negotiables

| Pillar | Target |
|--------|--------|
| **Security** | Validate every DTO at the boundary, before the DB. Zero secrets in bundles or commits. PDPA + GDPR; immutable audit trails on withdrawals. |
| **Latency** | Sub-100ms API. Indexed queries, zero N+1. A new query without a supporting index isn't finished. |
| **Motion** | **120+ Hz** on high-refresh displays. Compositor-friendly props only (`transform`, `opacity`, `clip-path`) — never layout-bound ones. Respect reduce-motion. |
| **Accuracy** | Contract-first. **Never** a destructive prod schema change. Backward-compatible migrations only. |
| **Cost** | Runway is an engineering constraint. Cache third-party calls. OTA over native builds. This is why CI moved to Depot. |

---

## 🔐 Reversibility, because money

| Tier | Meaning | Rule |
|------|---------|------|
| **R0** | Irreversible | Prod money deploys, dropping data, force-push, sending funds. **Untested code on a critical path is automatically R0.** → Stop. Ask. Wait for an explicit yes. |
| **R1** | Costly to reverse | Public API contract, schema, pricing, webhook signatures, prod env vars → do it, announce it, note the rollback path. |
| **R2** | Easily reversed | Internal refactor under green tests, UI tweaks, docs → just go. |

When in doubt, treat it as one tier higher.

---

## 📚 Where the knowledge lives

- **[`AGENTS.md`](AGENTS.md)** — factual answers about the codebase (generated)
- **[`CLAUDE.md`](CLAUDE.md)** — the agent operating mandate
- **[`knowledge/`](knowledge/index.md)** — the canonical domain tree, 13 domains:
  admin, cashback, compliance, content, delivery, gototrack, identity, ledger,
  platform, practice, rewards, surfaces, testing
- **[`SECURITY_HARDENING.md`](SECURITY_HARDENING.md)** ·
  [`UPGRADE_PLAN.md`](UPGRADE_PLAN.md) ·
  [`MONOREPO_EXECUTION_PLAN.md`](MONOREPO_EXECUTION_PLAN.md)
- **[`apps/app/README.md`](apps/app/README.md)** — GoGoTrack Android
  cashback-detection internals

---

<div align="center">

**Built lean. Shipped fast. Zero lag.** 🇹🇭

[gogocash.co](https://gogocash.co)

</div>
