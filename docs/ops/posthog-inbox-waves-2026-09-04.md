# PostHog Inbox waves 0–D closeout (2026-09-04)

Source queue: [PostHog Inbox project 214303](https://us.posthog.com/project/214303/inbox/reports).
This PR ships code for Waves A–C where the repo can close the loop, and
records Gate-2 / founder Decision Briefs for ops items that must not be
solo-applied.

## Wave 0 — dismiss / already addressed (ops in PostHog UI)

| Item | Disposition |
|---|---|
| Withdraw PATCH/DELETE scaffold | Routes already 404 — mark Inbox addressed |
| Service desk Enterprise / Convex | Stale Error Tracking — resolve in ET |
| Play Families age screen | Waiting on Google review — not code |
| Store territories tracking | Docs/ops inventory — not a product bug |
| Android OTP `auth/session-expired` | Already in `OTP_CODE_EXPIRED_ERROR_CODES` — verify OTA then dismiss |
| Search brand card double-tap | `SearchSuggestionsGrid` → `/shop/[id]` (#1126) — verify live then dismiss |

## Wave A — money & cashback

| Item | Status in this PR |
|---|---|
| A1 Involve postbacks / `conversion_recorded=0` | **Diagnosed, not fixed in code.** HogQL still 0/day with live activations; no Railway HTTP hits for `/involve/postback` from this worktree; production Mongo via `mongodb.railway.internal` unreachable locally. **Needs founder:** Involve dashboard postback URL + production Mongo conversion counts since 2026-08-20. |
| A2 Gate 100% mint-fail brands | **Shipped** — circuit open also sets `partner_availability: unavailable` (respects liveness skip). |
| A3 Reject unresolvable mint IDs | **Shipped** — named refusals + public detail requires positive `offer_id`/`merchant_id`. |

## Wave B — markets catalog

| Item | Status |
|---|---|
| B1 Stop TH home fallback | **Shipped** — non-TH rails/top-brands/CMS ladder no longer inherit TH. |
| B2 Drop `INTERNATIONAL`/`GLOBAL` string floor | **Gate 2 — not in this PR.** Expand/`is_global` dual-read already shipped (#2201). Dropping tokens needs parity proof across catalog + mint filters. |
| B3 Launch-readiness surface | **Shipped** — 5-gate checklist on market CMS occupancy. |
| B4 i18n `shipped` switch | **Shipped (sync list)** — `brandLocaleRegion.languages` is `SHIPPED_LOCALE_LANGUAGE_ROWS`, documented to stay locked with `COUNTRY_LOCALE_PACKS` `shipped: true`. Live import blocked by brand-shell typecheck isolation from contracts `.ts` barrel. |

## Wave C — product UX

| Item | Status |
|---|---|
| C1 LINE home store launch | **Shipped** — re-enabled in LINE mini-app; App Store + Play links; copy updated. |
| C2 Homepage badges vs Paste-and-Go | **Founder/design gate** — no store-badge assets in-repo; keep Paste-and-Go until design supplies badges + placement. |
| C3 Cloudflare image transform same-zone | **Ops — probe still FAIL on production same-zone** (`expected=transformed status=404`). Staging same-zone PASS. External/loopback/link-local correctly rejected. Needs CF dashboard / media URL fix; no wrangler control in this PR. |

## Wave D — Decision Briefs (do not solo-apply)

### D1 — P0 migrated-user wallet linking
- **Problem:** Inbox P0 asks for restore via account linking; MCB linking is product-disabled.
- **Option A:** Re-enable linking apply-mode and restore wallets — money-path risk, needs policy + QA.
- **Option B (pick):** Keep linking disabled; close Inbox with “blocked on product policy” until founder re-opens MCB linking.
- **Reversibility:** Enabling apply-mode without a rollback plan is high risk.

### D2 — Android production Firebase / EAS
- **Problem:** Production Firebase project + EAS secrets for Play production.
- **Pick:** Founder provisions secrets in EAS/Firebase; agent wires only after named secret setup is authorized.
- **Reversibility:** Secret rotation requires Gate 2.

### D3 — Railway dedicated preview services
- **Problem:** Preview env sharing production-adjacent resources.
- **Pick:** Founder provisions dedicated preview services; agent does not create billable Railway resources without Gate 2.

### D4 — R2 restore creds + BetterStack monitors
- **Problem:** Offsite restore + monitor coverage gaps.
- **Pick:** Founder supplies R2 restore credentials and BetterStack monitors; agent documents coverage only.

### D5 — Legacy `market` backfill vs read-side-only
- **Pick:** Prefer read-side dual-read until a measured backfill window is approved (Gate 1).

### D6 — Non-APAC affiliate network
- **Pick:** Commercial/vendor decision — out of engineering scope until vendor chosen.
