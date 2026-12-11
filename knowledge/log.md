---
type: Index
title: Change log
description: Chronological history of concept additions, retirements, and material edits.
tags: [audience:internal, okf]
timestamp: 2026-07-28T00:00:00Z
---

# Change log

- **2026-12-11**: refreshed [rejection-reason-types](./cashback/rejection-reason-types.md)
  (#3131 Option A, #5455): updated from six to seven types (`shop_decided`),
  documented first-line `partnerNoteKey` and Involve keyword rules, marked
  en/th/vi member copy final (Option A, 11 Dec 2026), added admin `/mapped` and
  `/conversion/rejection-notes`, documented Neon PostgreSQL 19 storage (#8326),
  and moved the concept from `audience:public` to `audience:internal` so fraud
  rationale, admin routes, DB tables, and backfill counts are not exposed to
  third-party MCP agents.
- **2026-11-17**: [neon](./platform/neon.md) gains "The migration runner"
  (#6408 PR C, decided on #6529): how SQL files reach a Postgres database,
  recorded with their hash and safe to run twice, with the dry run first and the
  container command. Nothing ran on Neon: the first `preview` run is Part 5
  step 2 of the #6529 Plan, on the founder's go.
- **2026-11-15**: added [mutation](./testing/mutation.md) (#6454 Part 1):
  `npm run mutation:changed` runs StrykerJS (Jest runner, incremental) on the
  API files a branch changed under `audit`, `withdraw` and `point`, with each
  file's own specs only, and stops at a time budget. The page says how to read
  a surviving mutant and lists the known limits. It reports and does not block.
- **2026-11-14**: added [neon](./platform/neon.md) (#6353): the founder's
  decision of 14 Nov 2026 to move the database to Neon Postgres in Singapore,
  the state of the Neon project and the rules for touching it. Nothing has
  moved: production still runs on Railway MongoDB `rs0`. The same edit rewords
  the rule in [legacy-gcp](./delivery/legacy-gcp.md) that forbade planning a
  Postgres move.
- **2026-11-11**: added the browser-only WebMCP tool `admin_recent_problems`
  (#5710 E6) to [webmcp](./admin/webmcp.md): a row in the tool-to-page map (no
  route, floor `viewer`, pinned by `toolPageMap.doc.test.ts` and
  `toolRoleFloors.test.ts`), a "Recent problems" section and a paragraph in the
  call budget. The tool lists the admin's recent failed calls and console errors
  from this tab's problem log, with Copy for AI's redaction. It calls no API
  route and is not in the Admin MCP catalog.
- **2026-11-11**: added [agent-contract](./admin/agent-contract.md) (the
  accessibility tree is the agent API, #5708 S20) and a tool-to-page map in
  [webmcp](./admin/webmcp.md), pinned to the tool catalog, the role floors, the
  handlers' routes and the built pages by `toolPageMap.doc.test.ts`. The same
  edit corrects two stale lines in webmcp: the tool count (every tool in the
  map, not "14") and the routes limited to 60 a minute (the member summary was
  missing). The design guide gained
  [widths-and-themes](../docs/design/admin-redesign/guide/widths-and-themes.md).
- **2026-11-09**: corrected [pdpa-consent](./compliance/pdpa-consent.md)
  (Android also waits the settle window; the phones ask at each launch until a
  choice is saved) and the ATT timing in
  [rewarded-ads](./rewards/rewarded-ads.md) (first launch while rewarded ads are
  on, and on Watch while still undetermined).
- **2026-11-09**: the phone save-failed alert gained a "Not now" button (founder
  decision, "Yes, ask later"): it records nothing, and the question returns on the
  next launch. See [pdpa-consent](./compliance/pdpa-consent.md).
- **2026-11-09**: material edit to [pdpa-consent](./compliance/pdpa-consent.md)
  and [system-consent](./compliance/system-consent.md): the phone apps ask the
  in-app analytics consent with the system alert (`NativeConsentAlertPrompt`),
  after the ATT launch prompt settles on iOS. The web banner is unchanged, and
  the storage key and lifetime rule are unchanged. ATT wording now reflects the
  first-launch ask (R120, #5116).
- **2026-11-01** — Added [card-claim-lock](./practice/card-claim-lock.md) and
  the label convention in [docs/agents/claim-lock.md](../docs/agents/claim-lock.md).
  Before starting a card, stop if an open PR says `Part of #n` or a `claimed:`
  label exists. [stacked-prs](./delivery/stacked-prs.md) now forbids a new PR
  stacked on an open PR for the same card; wait until it merges, then branch
  from `main`. No check, test, review, or protected-area rule is weakened.
- **2026-10-31** — Added [quality](./quality/index.md): daily merged-PR
  sampler (`scripts/sample-merged.mjs`) and the money-arithmetic lint
  ratchet (`MinorUnits` + `scripts/lint-money-arithmetic.mjs`). Protected
  withdraw/rewards/referral/auto-pick paths are skipped, not refactored.
- **2026-10-31** — Added [stacked-prs](./delivery/stacked-prs.md): advisory
  PR-size script (`scripts/pr-size.mjs`), how to stack and put stack order in
  the PR body, and the explicit note that CI on non-`main` bases is a founder
  Depot-cost decision (not enabled). [ci-workflows](./delivery/ci-workflows.md)
  cross-links the same rule.
- **2026-10-31** — Added [agent-lessons](./practice/agent-lessons.md): shared
  AI learning loop pointing at `docs/agents/LESSONS.md`. Agents read before
  work and append a dated lesson in the same PR; warn-only
  `npm run check:lessons` is not a CI gate.

- **2026-10-23** — [design-mix-default](./delivery/design-mix-default.md):
  the new design is the default for every build and update. An unset
  `EXPO_PUBLIC_DESIGN_MIX` now turns every piece on; `none` restores the old
  design. Store builds 1.0.11 (47 / 125) had shipped the old design because
  only Railway web set `all`.
- **2026-10-21** — [affiliate-networks](./cashback/affiliate-networks.md):
  every partner link carries the member tag (#3111). AccessTrade general
  Shop Now taps mint a member-tagged custom creative landing on the shop's
  reviewed root domain, or are refused with 422
  `AFFILIATE_MEMBER_TAG_UNAVAILABLE`; the untagged quicklink is gone.

- **2026-10-17** — Added [admin webmcp](./admin/webmcp.md): in-page read
  tools for a signed-in operator's browser agent. They reuse the Admin MCP
  read catalog and redaction, register no write tools, and stay off unless
  `NEXT_PUBLIC_ENABLE_WEBMCP` is `"1"` (preview only for now).

- **2026-10-17** — [auth-providers](./identity/auth-providers.md): SEC-4 —
  `signInFirebase` stores `email` only from a verified token, and the guard's
  email fallback needs a stored `email_verified: true`. SEC-7 — sign out
  everywhere also ends Firebase logins (`sessions_revoked_at` vs `auth_time`).

- **2026-10-17** — SEC-9 money-trust fixes.
  [conversion-net](./ledger/conversion-net.md): an undated or unreadable
  `datetime_conversion` is judged by the row's `createdAt`, and capped when
  neither is readable (it used to count as pre-cutoff, so no Max cap).
  [postback-pipeline](./ledger/postback-pipeline.md): postbacks dated before
  the member's tracking link (`predates_mint`) and first-seen Involve approvals
  (`unconfirmed_first_approval`) are held; both are admin-releasable.

- **2026-10-16** — Retired `delivery/admin-native-session-review` along with
  the API's native admin session support. The `/admin/session/native/*`
  routes and every `ADMIN_NATIVE_*` flag are gone;
  [kill-switches](./delivery/kill-switches.md) keeps one "leftover" row so an
  operator knows a stale Railway value does nothing.

- **2026-09-25** — [auth-providers](./identity/auth-providers.md): Profile
  linking now refuses a Firebase login that another account holds in **any**
  of `id_firebase` / `id_google` / `id_facebook` / `id_password`, not only the
  same field (#2804), unless it is already the linking account's own main
  login. Registration (`signInFirebase`) still checks only
  `id_firebase` and the token provider's own field.

- **2026-09-12** — [system-consent](./compliance/system-consent.md) Phase 0
  **Option A lock** (#2647): founder Qs answered (Settings-only push;
  document-picker enough when Spend media denied; supported-builds Usage
  Access copy; no extra ATT market dark; shared pattern + per-feature
  primers). Residuals parked as needs-product.

- **2026-09-12** — Added [system-consent](./compliance/system-consent.md):
  mobile OS permission matrix (JIT primer + Open Settings for push and Spend
  media; ATT on Watch only; PDPA orthogonal; Usage Access store-stripped).
  Epic #2646 / T1 #2648. Matches shipped #2649 / #2650 / #2651 / #2654.

- **2026-09-10** — Added [referral-cash-bonus](./rewards/referral-cash-bonus.md): inviter earns 15% of the friend's cashback (raw split 70 / 19.5 / 10.5). Promote only as a share of the friend's cashback — never of spend, never a raw "10%", never the split. Two founder decisions left open (both-vs-one with the +50 points; which of the friend's orders pay).

- **2026-09-09** — Added [missing-quest-reward](./rewards/missing-quest-reward.md):
  CS intake then admin audit for a claimed-missing GoGoQuest reward. No
  `POST /admin/ledger/adjust`. Points vs THB prize stay separate.
- **2026-09-08** — Added [phase-1-channels](./compliance/phase-1-channels.md):
  LINE OA HITL is CS-only. Do not publish LINE OA promo until Krit's PDPA
  pack. Telegram posting gated (#2507).
- **2026-09-08** — Funnel lock from production admin (#2505 / GGC-286):
  849 users, GMV All 11,787,333.84 THB, 49,908 conversions, cashback
  150,171.72 THB, payout/GMV 1.27%. See
  [quarterly-scoreboard](../docs/linear-archive/2026-09-08/quarterly-scoreboard.md).
- **2026-09-08** — Added [spendee-migrate-in](./product/spendee-migrate-in.md):
  internal Spendee study-case (#2514). Do not ship, publish, or message
  Spendee users. In-app Spendee step says CSV or XLSX.
- **2026-09-08** — Week B (#2515 / GGC-284) unparked. Phone wallet hero is
  the withdraw entry; frozen/`block_reason=risk` copy is overlay Thai/VI.
  See [wallet-state](./ledger/wallet-state.md).
- **2026-09-08** — Added [quest-month-rollover](./rewards/quest-month-rollover.md):
  pin `CURRENT_QUEST_SCORE_SCOPE` only after the new month's quest exists;
  pinning early empties the live board (#2510 / #2424).
- **2026-09-08** — Added [affiliate-networks](./cashback/affiliate-networks.md):
  Asia platform inventory (#2512). Env names only. Credentials stay in the
  team password manager.
- **2026-09-08** — [issue-tracker](./practice/issue-tracker.md): GitHub is
  the only live tracker. Linear is a frozen archive
  (`docs/linear-archive/2026-09-08/`).
- **2026-09-07** — [app-menu](./admin/app-menu.md): admin **Show Beta badge**
  checkbox on every App-menu feature; customer Profile rows only.
- **2026-09-07** — [homepage-cta](./cashback/homepage-cta.md): hide phone/tablet
  shop-pick pill (founder); desktop filled shop-pick primary stays.
- **2026-09-07** — Restored [homepage-cta](./cashback/homepage-cta.md) Week A
  chrome after #2430 / #2454: shop-pick (`เลือกร้าน แล้วกดช้อปเลย`) is again
  the filled homepage primary; Paste and Go stays outline/covered secondary.
- **2026-09-04** — Added [order-id-claim](./cashback/order-id-claim.md): Week A
  missing-conversion order-ID claim is a recovery backstop only, not a
  homepage CTA (GGC-282 / GGC-280).
- **2026-09-04** — Added [homepage-cta](./cashback/homepage-cta.md): Week A
  homepage primary CTA is pick a shop then Shop Now
  (`เลือกร้าน แล้วกดช้อปเลย`). Paste and Go is secondary (GGC-283 / GGC-280).
- **2026-09-04** — Added [first-shop](./cashback/first-shop.md): Week A first
  shop is login then mint on session. Guest /
  `continued_without_cashback` is not the default path (GGC-281 / GGC-280).
- **2026-08-29** — Customer inbox: LINE `id_line` auto-link + admin attach;
  read-only snapshot (country, last conversion, open missing orders).
- **2026-08-28** — Added [customer-inbox](./product/customer-inbox.md): LINE OA
  + Messenger DMs in admin `/customer-inbox`. Human Send. No LLM yet.
- **2026-08-28** — GoGoSpend P1: autolog is approved cashback income (never GMV
  expense); LINE pie share unlocks after 20 successful imports; product-access
  last-good is per session so grants cannot leak across logins.
- **2026-08-28** — Admin **Product access** (`/product-access`): Spend/Compare
  Off / Allowlist / Everyone. Empty allowlist = nobody. Customer JS Compare is
  fail-open. `COMPARE_ENABLED` stays the Railway API brake.
- **2026-08-27** — Merged GoGoCompare P0/P1 (#2122) onto Spend: paste-and-rank
  `POST /compare/rank` is fail-closed (`COMPARE_ENABLED` +
  `EXPO_PUBLIC_ENABLE_COMPARE` literal `"1"`). Chrome `feature.compare` stays
  hidden. Kits, share unlock, and one reminder land behind the same flags.
- **2026-08-27** — Salt Edge pages THB posted txs and reports link status.
  Slip OCR preprocesses the image and reads Thai month dates / fee-skip.
- **2026-08-27** — Added [gogocompare](./product/gogocompare.md) (catalog
  cashback ranker; no scrape). Salt Edge Connect is keys-gated. Slip OCR is
  QR then Tesseract text.
- **2026-08-27** — Updated [gogospend](./product/gogospend.md): native picker,
  Money Lover + XLSX, PromptPay slip QR, autolog, missed-cashback CTA, LINE
  pie share; `EXPO_PUBLIC_ENABLE_SPEND` launched fail-open; allowlist empty =
  everyone; chrome `feature.spend` still hidden. Updated
  [kill-switches](./delivery/kill-switches.md).
- **2026-08-27** — Added [gogospend](./product/gogospend.md) (CSV migrate-in
  from MeowJot and Spendee; second ledger; `feature.spend` compiled hidden).
  Updated [app-menu](./admin/app-menu.md) and
  [kill-switches](./delivery/kill-switches.md).
- **2026-08-27** — Updated [app-store-review](./delivery/app-store-review.md)
  (GOGO HOLDING enrollment `4J79CNBTJZ` still Pending; Identifiers unreachable;
  Firebase Apple already Enabled; 1.0.2(27) FINISHED entitlement-off). Updated
  [auth-providers](./identity/auth-providers.md). Added
  [email-auth](./delivery/email-auth.md) (duplicate apex SPF caused LINE
  `550 5.7.0 DMARC Reject`; merged SPF + Google DKIM).
- **2026-08-22** — Added [app-store-review](./delivery/app-store-review.md).
  Updated [play-production-access](./delivery/play-production-access.md)
  (Open testing 0.9.0/81 published; Production 81 in review; version-code 81
  cannot be re-uploaded) and [eas-profiles](./delivery/eas-profiles.md)
  (`production-open` → Play `beta` draft).
- **2026-07-28** — Updated [banners](./content/banners.md) (#1116: hardcoded
  post-login text intro retired; CMS Modal popups are the only home overlay)
  and [auth-providers](./identity/auth-providers.md) (#1118: Google/Firebase
  redirect-resume sticky errors + API-key referrer ops note).
- **2026-07-28** — Docs automation pass for recent subsystems: added
  [ga4-telemetry](./platform/ga4-telemetry.md) and
  [withdraw-method-identity](./ledger/withdraw-method-identity.md); updated
  [auth-providers](./identity/auth-providers.md) (LINE sticky #1053),
  [guard-ordering](./identity/guard-ordering.md) +
  [rate-limit-budget](./gototrack/rate-limit-budget.md) (`key` /
  `authenticatedPrincipal`), and [golink](./cashback/golink.md) (client mint
  timeout).
- **2026-07-28** — Added [posthog-telemetry](./platform/posthog-telemetry.md).
  Updated [working-with-the-founder](./practice/working-with-the-founder.md) and
  [cost-budget](./practice/cost-budget.md) for Depot + PostHog grant maximize;
  reinforced Depot maximize in [ci-workflows](./delivery/ci-workflows.md).
- **2026-07-27** — Added [golink](./cashback/golink.md) (3-state rollout, client
  matcher vs API preview allowlist). Reconciled stale GoGoLink sheet-overlay
  claim in [bottom-nav-duplication](./surfaces/bottom-nav-duplication.md).
- **2026-07-26** — Tree created. 31 concepts sourced from `AGENTS.md`
  (Learned User Preferences / Learned Workspace Facts), `apps/api/src/gototrack/`,
  `packages/gototrack-mcp/README.md`, and `docs/`.
  Spec: [`docs/superpowers/specs/2026-07-26-ai-context-stack-design.md`](../docs/superpowers/specs/2026-07-26-ai-context-stack-design.md).
- **2026-07-26** — Added `Directive` to the type vocabulary and the
  [practice](./practice/index.md) domain (13 concepts): the CTO mandate, decomposed.
  `CLAUDE.md` marked as derived. Deduplicated the 120Hz target out of
  [theme-scope](./surfaces/theme-scope.md) into
  [latency-budget](./practice/latency-budget.md).
- **2026-07-26** — Coverage pass. Six new domains — [admin](./admin/index.md),
  [content](./content/index.md), [rewards](./rewards/index.md),
  [compliance](./compliance/index.md), [testing](./testing/index.md),
  [platform](./platform/index.md) — plus
  [integration-scope](./delivery/integration-scope.md), plus
  [device-acceptance](./gototrack/device-acceptance.md) and
  [figma-assets](./content/figma-assets.md) found by a self-audit.
  All ten known `AGENTS.md` gaps are closed.
- **2026-07-26** — Verification sweep. Five parallel agents fact-checked every
  concrete claim against the codebase. **12 false claims found and corrected**,
  most inherited stale from `AGENTS.md`. Notable: the server does **not** trust
  caller-supplied `offerId`/`networkMerchantId`
  ([activation](./gototrack/activation.md)); Facebook and Telegram auth were
  re-enabled ([auth-providers](./identity/auth-providers.md)); and the repo
  contradicts itself about which stack is production
  ([production-cutover-status](./delivery/production-cutover-status.md)).
  The in-process money cron claim was **confirmed**.
- **2026-07-26** — Loss check before generating `AGENTS.md`. Two agents audited
  the hand-written file for facts with no concept: **22 missing, 12 partial**.
  Closed with [ci-workflows](./delivery/ci-workflows.md),
  [eas-profiles](./delivery/eas-profiles.md),
  [customer-entry](./gototrack/customer-entry.md), and
  [working-with-the-founder](./practice/working-with-the-founder.md), plus
  detail restored across nine existing concepts.
- **2026-07-26** — Phase 2. `AGENTS.md` and `CLAUDE.md` are now **generated**
  from this tree by `scripts/knowledge/generate.mjs`. Hand edits to either will
  be overwritten and are caught by the `pre-push` drift gate.
- **2026-07-27** — #998 Max-cap grandfather + fee split. Added
  [conversion-net](./ledger/conversion-net.md) (money-path) and
  [fee-structure](./admin/fee-structure.md); linked from
  [wallet-state](./ledger/wallet-state.md),
  [postback-pipeline](./ledger/postback-pipeline.md),
  [reconciliation](./ledger/reconciliation.md),
  [offer](./cashback/offer.md), and domain indexes.
