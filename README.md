# GoGoCash 💸⚡

> **Thailand's cashback & rewards platform.** One Turborepo monorepo shipping a
> NestJS money API, a Next.js admin console, and an Expo app that runs on
> **iOS · Android · Web** from a single codebase.

<div align="center">

![release](https://img.shields.io/badge/release-v0.3.0-00B14F?style=for-the-badge)
![node](https://img.shields.io/badge/node-%E2%89%A524-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![typescript](https://img.shields.io/badge/TypeScript-strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![tests](https://img.shields.io/badge/tests-1%2C027_files-success?style=for-the-badge)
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

**217 live brands.** Real money, real users, real affiliate postbacks.
`gogocash.co` and `app.gogocash.co` both serve `apps/app` through
**Cloudflare → Railway → nginx**. This is the thing that actually pays people.

```
Node ≥24 · npm 11.18 workspaces · Turborepo · TypeScript · 1,027 test files
```

---

## 📊 By the numbers

Counted from this tree, not vibes. Reproduce any of it with the one-liners in
[`docs/repo-stats.md`](docs/repo-stats.md).

| | | | |
|---|---|---|---|
| **468,101** lines TS/TSX | **279,558** source | **188,543** test | **0.67:1** test-to-source |
| **375** HTTP handlers | **46** controllers | **33** `@Module()` | **102** Mongo schemas |
| **60** expo-router routes | **3** platforms, 1 codebase | **6** shared packages | **139** prod deps |
| **2,401** commits | **15** contributors | **1,146** PRs | since **2025-09-13** |
| **217** live brands | **13** categories | **92** knowledge concepts | **13** knowledge domains |

### Test-to-source ratio, per workspace

The API is the money path, so it carries the heaviest coverage — nearly 1:1 with
its own source. Admin is the thinnest, and that's a known gap, not a boast.

```
apps/api    ████████████████████████████████████████████  0.94:1   100,461 / 106,594
apps/app    ███████████████████████████████████░░░░░░░░░  0.73:1    62,535 /  85,330
apps/admin  ███████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░  0.32:1    25,547 /  80,222
─────────────────────────────────────────────────────────────────────────────────────
overall     ████████████████████████████████░░░░░░░░░░░░  0.67:1   188,543 / 279,558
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

> **Contract-first, always.** DTOs and schemas get defined before handlers.
> Shared types live in `packages/contracts` — if the API and the app disagree
> about a shape, that's a bug, not a preference.

The marketing/landing site lives in its **own repo**
(`mygogocash/gogocash-landing-page`). Learn/docs content is on GitBook at
[gogocash.gitbook.io/doc](https://gogocash.gitbook.io/doc) — the former Payload
Learn CMS was retired.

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
        API["NestJS API<br/>33 modules · 375 handlers<br/>⚠️ 1 replica"]
        ADM["Next.js admin"]
    end

    subgraph data["💾 State"]
        MDB[("MongoDB<br/>102 schemas")]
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

**API** — 33 `@Module()` classes across 41 top-level directories under
`apps/api/src`. That module boundary *is* the scaling unit: money-path modules
(`point`, `withdraw`, `involve`, `quest-task-engine`) stay out of presentation
concerns.

**Customer app** — one Expo codebase, three platforms. Web exports static
(`expo export --platform web`, `output: "single"`) and is served by nginx, which
also reverse-proxies PostHog first-party on `/ingest` so telemetry survives
blockers. The origin is intentionally frameable by **Telegram Mini App** and
**LINE LIFF** hosts — that `frame-ancestors` CSP is load-bearing, not decoration.
Add `X-Frame-Options: DENY` and both Mini Apps go blank.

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

The API runs its money cron **in-process**, which pins API and admin to
**1 replica** — a second would double-run the cron against the money path. So
horizontal scaling of the API is **blocked until the cron is extracted** to a
scheduler or a leader-elected worker.

This is recorded rather than resolved, because resolving it is real work and not
a config change. Do **not** bump the replica count to satisfy a scaling target.

---

## 🚀 Delivery lanes

```mermaid
flowchart TD
    DEV["👨‍💻 commit"] --> PC{{"🪝 pre-commit<br/>gitleaks"}}
    PC --> PP{{"🪝 pre-push<br/>typecheck · lint · coverage<br/>security · delivery · dependency<br/>knip · md-links"}}
    PP --> PR["📥 Pull request"]
    PR --> DEPOT{{"🏗️ Depot CI · 8jr212srbj<br/>9 workflows"}}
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
| **CI** | **Depot CI** (project `8jr212srbj`) | 9 workflows in `.depot/workflows/`: `ci` · `devsecops` · `docker-cache` · `images` · `native-android` · `posthog-control-plane` · `pre-deploy-verify` · `mongo-restore-drill` · `railway-config-drift` |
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

**1,027 test files**: `apps/api` 384 · `apps/app` 440 · `apps/admin` 203.

```bash
npm install          # all workspaces
npm run build        # turbo run build
npm run lint
npm run typecheck
npm run test
```

`.githooks/` is where enforcement actually lives:

| Hook | Gates |
|------|-------|
| `pre-commit` | **gitleaks** — the only automated secret scan in the repo |
| `pre-push` | gitleaks · `typecheck` · `lint:ci` · unit + coverage · `test:security` · `test:delivery` · `test:dependency` · `test:knowledge` · `knip` dead-code · link check |

TDD is the house rule: **no production code without a failing test that demanded
it.** Red → green → refactor. Commit at green, never commit red. *"Should work
now"* is banned — show the output or it didn't happen.

---

## 📡 Observability & integrations

- **PostHog** — product telemetry, first-party proxied through nginx `/ingest`.
  There is **no Sentry** (removed in #1142) — don't write SDK calls expecting it.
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
- **[`knowledge/`](knowledge/index.md)** — the canonical domain tree: cashback,
  ledger, identity, delivery, surfaces, compliance, gototrack, practice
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
