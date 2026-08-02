# AI Context Stack — Design Spec

| | |
|---|---|
| **Date** | 2026-07-26 |
| **Status** | Design approved. Not yet planned, not yet implemented. |
| **Branch** | `preview` |
| **R-tier** | R2 (phases 1–2), R1 (phase 3) |

---

## 1. Problem

Agents working with GoGoCash — both third-party product agents and internal dev agents — repeatedly
fail in four observed ways:

| # | Failure | Evidence in repo |
|---|---|---|
| 1 | **Offer/activation picking** — hallucinated `offerId` / `networkMerchantId` / cashback rate, or a fabricated deeplink | `activate_cashback` takes three correlated ids the agent must carry forward from `match_merchant`; `Offer.commissions` are Involve-shaped objects (`{ Commission: "5%" }`), not strings |
| 2 | **Env / deploy matrix** — wrong host, branch, or lane; OTA vs native rebuild confusion | Dominates `AGENTS.md` by volume, i.e. it keeps being re-taught |
| 3 | **Cross-system cashback trace** — guessing at state across Involve postback → point → wallet | Three separate reconciliation runbooks exist in `docs/` |
| 4 | **UI ownership / duplication** — editing the wrong surface | Two `CustomerMobileBottomNav` implementations that must stay in sync |

The knowledge that would prevent all four exists, but it is stored in forms agents cannot retrieve:
`AGENTS.md` is **21 KB compressed into 29 lines** of run-on paragraphs, `docs/` holds 44 loose files,
and load-bearing domain rules live only in source comments.

**Non-problem:** the live operational reach already exists. `packages/gototrack-mcp` is a working MCP
server (`@modelcontextprotocol/sdk` ^1.29.0, stdio, tested) exposing four tools against `/agent/v1/gototrack/*`.
What is missing is the durable-knowledge half.

## 2. Decisions

| Decision | Chosen | Rejected alternatives |
|---|---|---|
| Tree organization | **Domain-first**, `type` in frontmatter | Type-first (scatters one question across four dirs); audience-first (duplicates every shared fact) |
| Audience split | **A tag, not a folder** | Separate `public/` and `internal/` trees — reintroduces the drift problem |
| `AGENTS.md` | **Generated** from the tree; CI fails on drift | Manual migration + delete (risks losing 21 KB of hard-won facts); leave as-is (two knowledge bases) |
| Dev-side MCP server | **Not built** | Dev agents read files off disk; a tool call adds a hop and buys nothing |
| Knowledge search tool | **Not built** | `index.md` progressive disclosure is OKF's own answer; revisit at ~100 concepts |
| `resource:` URI scheme | **Real HTTPS endpoints** | Inventing an `mcp://` scheme — the endpoint→tool mapping already exists in the server README |

## 3. OKF conformance

Targets **Open Knowledge Format v0.1** (Google Cloud, published 2026-06-12).

Conformance points:
- Concepts are markdown files in a directory; **the file path is the concept's identity**.
- Reserved filenames honoured: `index.md` (progressive disclosure), `log.md` (chronological history).
- `type` is the only required frontmatter field.
- Concepts cross-reference with ordinary markdown links.

**Known spec gap:** OKF v0.1 defines no registered type vocabulary — Google deferred registered types,
link vocabularies, and declared profiles to later versions. Our `type` values are therefore *local
convention*, and `knowledge/index.md` MUST declare them so the tree is self-describing to a foreign agent.

**Known non-relationship:** Google's OKF announcement does not mention MCP. The OKF + MCP pairing is a
community framing, not a joint specification. All glue between the two layers is ours to build and maintain.

## 4. Tree

Rooted at `knowledge/` in the repo root. 31 concept files at launch (7 of which are `index.md`).

`log.md` is **root-only**. Per-directory change history is out of scope for v1 — one chronological log for
the whole tree, appended when concepts are added, retired, or materially changed.

```
knowledge/
├── index.md                      type: Index    ← declares the local type vocabulary
├── log.md                        (reserved: chronological change history)
│
├── cashback/
│   ├── index.md
│   ├── offer.md                  Entity   resource: …/agent/v1/gototrack/merchants/search
│   ├── commission-parsing.md     Policy   Involve objects {Commission:"5%"}, never plain strings
│   ├── rate-display.md           Policy   compact "2.02%" — no "Up to " prefix
│   └── logo-resolution.md        Policy   resolvePublicOfferLogo fallback order
│
├── gototrack/
│   ├── index.md
│   ├── merchant.md               Entity   collection is gogosense_merchants, keyed by brand_id
│   ├── detection-event.md        Entity   the id that must survive into activation
│   ├── activation.md             Flow     resource: …/agent/v1/gototrack/activate-cashback
│   ├── activation-policy.md      Policy   ← content owed by founder (§9)
│   ├── rate-limit-budget.md      Policy   shared budget across both activate routes
│   └── platform-support.md       Policy   Android UsageStats only; no NotificationListener
│
├── ledger/
│   ├── index.md
│   ├── postback-pipeline.md      Flow     Involve postback → point → wallet
│   ├── wallet-state.md           Entity   data:[] is zero-balance, NOT an empty state
│   └── reconciliation.md         Runbook  resource: docs/affiliate-mint-reconciliation.md
│
├── delivery/
│   ├── index.md
│   ├── environments.md           Environment  dev/staging/prod hosts (hyphen, not dot)
│   ├── deploy-lanes.md           Policy   Railway auto-deploys; GH Actions are CI gates only
│   ├── ota-vs-native.md          Policy   what OTA can and cannot ship
│   └── legacy-gcp.md             Environment  rollback only — do not decommission
│
├── surfaces/
│   ├── index.md
│   ├── account-page-shell.md     Surface
│   ├── bottom-nav-duplication.md Policy   two implementations that must stay in sync
│   └── theme-scope.md            Policy   dark mode is apps/app only
│
└── identity/
    ├── index.md
    ├── auth-providers.md         Policy
    ├── token-precedence.md       Policy   native uses SecureStore JWT, not Firebase ID token
    └── guard-ordering.md         Policy   FirebaseAuthGuard before RateLimitGuard, deliberately
```

Coverage against §1: `cashback` + `gototrack` → failure 1; `delivery` → failure 2; `ledger` → failure 3;
`surfaces` → failure 4.

**Type vocabulary** (declared in `knowledge/index.md`): `Index`, `Entity`, `Policy`, `Flow`,
`Environment`, `Surface`, `Runbook`.

## 5. Frontmatter contract

OKF's six fields. No extensions.

```yaml
---
type: Policy
title: Commission parsing
description: Offer.commissions are Involve-shaped objects, not strings.
resource: https://api.gogocash.co/agent/v1/gototrack/merchants/search
tags: [audience:internal, cashback, involve, money-path]
timestamp: 2026-07-26T00:00:00Z
---
```

Rules:
- `type` is required and MUST be in the declared vocabulary.
- `tags` MUST contain exactly one `audience:` tag.
- **`audience:public` iff** the concept describes behaviour a third-party agent can observe, or a rule it
  must obey when calling `/agent/v1/*`. **Everything else defaults to `audience:internal`.** Default-deny.
- `resource`, when present and pointing at `/agent/v1/*`, MUST match a live route.

## 6. MCP surface

Extend `packages/gototrack-mcp`. Do not create new servers.

| Capability | Status | Notes |
|---|---|---|
| `search_merchants`, `match_merchant`, `activate_cashback`, `get_timeline` | **exists — untouched** | money path stays frozen |
| `resources/list` | **new** | returns only concepts tagged `audience:public` |
| `resources/read` | **new** | serves raw markdown + frontmatter |

Ships behind an env flag, default **off**.

## 7. Execution flow — agent activates cashback

The money-path walkthrough, chosen because it is where hallucination costs real money.

1. Agent calls `resources/list` → sees `cashback/index.md`, `gototrack/index.md` (public only).
2. Reads `gototrack/index.md` — small. Learns activation exists and requires a prior match.
3. Reads `gototrack/activation.md`. Frontmatter carries `resource: …/activate-cashback`; body states the
   hard rule: **`detectionEventId`, `merchantId`, `offerId`, `networkMerchantId` must all originate from a
   single `match_merchant` response — never constructed.**
4. Agent calls `match_merchant` → receives the correlated id set.
5. Agent reads `cashback/commission-parsing.md` before quoting any rate, so `{ Commission: "5%" }` renders
   correctly instead of being stringified.
6. Agent calls `activate_cashback`, ids carried verbatim → receives the Involve deeplink.
7. Agent surfaces the deeplink. **It never composes one.**

The knowledge layer's job at step 3 is converting *"the agent guessed an offerId"* into *"the agent knows
guessing is prohibited, and knows where the real one comes from."*

## 8. Generation, validation, testing

`scripts/knowledge/` gets two entry points:

- **`validate.mjs`** — every file has a `type`; `type` is in the declared vocabulary; exactly one `audience:`
  tag; every markdown link resolves. *(Route cross-checking moves to phase 3 — see below.)*
- **`generate-agents-md.mjs`** — renders `AGENTS.md` from the tree.

> **⚠️ Correction (2026-07-26, post-approval).** The original draft said "CI fails on drift."
> **There is no CI.** GitHub Actions was retired for cost on 2026-07-25; `.github/workflows/` is empty
> and only `dependabot.yml` remains (see [`docs/GITHUB-ACTIONS-RETIREMENT.md`](../../GITHUB-ACTIONS-RETIREMENT.md)).
> The **only** automated gates in this repo are the versioned git hooks:
> `.githooks/pre-commit` (gitleaks) and `.githooks/pre-push` (path-filtered typecheck/lint/test/knip).
>
> The drift check therefore lands in **`.githooks/pre-push`**, behind a new `^knowledge/` /
> `^scripts/knowledge/` path filter. Same guarantee, different enforcement point — and honest about
> the fact that a `--no-verify` push bypasses it.

**Second gate gap found while planning:** `.githooks/pre-push` maps any `^packages/` change to the
api/app/admin suites but **never runs `@gogocash/gototrack-mcp`'s own tests**. The `audience:internal`
leak test would therefore never run automatically. Phase 3 must add an `MCP` path filter running
`npm run test -w @gogocash/gototrack-mcp`, or the critical-path security test is decorative.

**Phasing refinement:** `resource:` route cross-checking requires a single source of truth for the four
`/agent/v1/*` paths, which means touching `packages/gototrack-mcp`. That work moves to **phase 3** so
phase 1 stays a pure, zero-runtime-risk addition.

Tests, RED before implementation, following the existing `node --test dist/*.test.js` pattern:

| Test | Why it is critical path |
|---|---|
| validator rejects missing `type` | spec conformance |
| validator rejects `resource:` with no matching route | catches drift when routes are renamed |
| `resources/list` **never** returns an `audience:internal` concept | **security** — the leak test |
| generated `AGENTS.md` is byte-stable | anti-drift guarantee |

## 9. Phasing and risk

| Phase | Scope | Tier | Rollback |
|---|---|---|---|
| 1 | `knowledge/` tree + structural `validate.mjs` | R2 | `git revert`; no runtime code touched |
| 2 | `generate-agents-md.mjs` + `pre-push` drift gate | R2 | `git revert`; `AGENTS.md` restored from history |
| 3 | Route cross-check + MCP Resources, env-flagged off; `pre-push` runs MCP tests | R1 | flip flag off; announce before enabling |

**Cost note:** the `pre-push` hook fans any `^packages/` change out to the full api + app + admin suites.
Phase 3 pushes will therefore be slow. Phases 1–2 touch only `knowledge/` and `scripts/`, so with the new
path filter they run the drift check alone.

**No money-path code changes.** `activate_cashback` and the Involve integration are read *about*, not rewritten.

## 10. Open items

- **`knowledge/gototrack/activation-policy.md` content is owed by the founder.** Scaffolded with frontmatter
  and a `TODO` in phase 1; must be filled before phase 3 exposes anything publicly. Open questions:
  when multiple offers match one merchant, does highest rate or longest cookie window win? When must an
  agent refuse to activate rather than proceed? Is re-activating an already-active session safe, or does it
  break attribution?

## 11. Out of scope

- **`docs/` is not migrated.** Its 44 files stay put. OKF concepts *link* to them via `resource:`.
  The tree holds rules; `docs/` holds runbooks.
- **`knowledge/` does not replace `docs/`.** Different jobs, both retained.
- No changes to `apps/api` routes, DTOs, or guards.
- No new MCP servers.
- No knowledge-search tooling.

## 12. References

- OKF v0.1 announcement — <https://cloud.google.com/blog/products/data-analytics/how-the-open-knowledge-format-can-improve-data-sharing>
- Existing MCP server — [`packages/gototrack-mcp/README.md`](../../../packages/gototrack-mcp/README.md)
- Agent route definitions — [`apps/api/src/gototrack/gototrack-agent.controller.ts`](../../../apps/api/src/gototrack/gototrack-agent.controller.ts)
- Agentic architecture overview — [`docs/gototrack-agentic-architecture.md`](../../gototrack-agentic-architecture.md)
