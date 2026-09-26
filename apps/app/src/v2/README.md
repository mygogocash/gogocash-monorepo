# GoGoCash 2.0 Mobile Frontend

Status: Foundation implementation
Owner surface: `apps/app`
Framework: Expo + React Native + Expo Router
Primary target: Native iOS/Android
Secondary target: LINE / Telegram mini-app shell
Desktop: maintenance mode only

## 1. Goal

Create a mobile-first GoGoCash frontend that can add new commerce, rewards, wallet,
loyalty, travel, AI-shopping, saving, and lending capabilities without repeatedly
changing the primary navigation or inventing new UI patterns.

The 2.0 frontend must preserve current API contracts while the infrastructure remains
unchanged.

## 2. Design direction

The system combines three patterns:

1. Grab-style modular composition: stable shell, reusable service/product modules, and
   personalized content slots.
2. Gojek-style launcher: a small high-frequency quick-action row plus a scalable More
   directory rather than exposing every feature on Home.
3. LINE mini-app discipline: lighter shell, fast first useful render, safe-area-aware
   controls, and shopping-first flows.

Mobbin enrichment is pending because the connected Mobbin account currently rejects MCP
searches without a paid plan. The code intentionally uses a reference-agnostic design
system so exact Mobbin references can refine visual details later without changing the
architecture.

## 3. Product domains

Native shell:

- Home
- Shop
- Earn
- Wallet
- Me

Mini-app shell:

- Home
- Shop
- Wallet
- Me

The product-domain contract lives in:

`src/v2/navigation/productDomains.ts`

During migration, each new domain maps to a stable existing route:

| 2.0 domain | Existing route |
| --- | --- |
| Home | `/` |
| Shop | `/discover` |
| Earn | `/quest` |
| Wallet | `/wallet` |
| Me | `/profile` |

This prevents a redesign from breaking existing deep links, auth callbacks, referral
links, analytics, or Mini App handoffs.

## 4. Current 2.0 implementation

Internal preview routes:

- `/v2-preview` — native 5-domain shell
- `/v2-mini-preview` — compact Mini App 4-domain shell

The previews are intentionally separate from production routes.

Implemented foundations:

- structural design tokens
- stable product-domain navigation contract
- native/mini shell navigation model
- cashback balance hero
- five-action launcher
- merchant recommendation cards
- category chips
- quest progress cards
- transaction rows
- account menu rows
- section headers
- Home 2.0
- Shop 2.0
- Earn 2.0
- Wallet 2.0
- Me 2.0
- complete switchable preview shell
- accessible 2.0 bottom bar
- domain contract tests

## 5. Design-system rules

### Foundations before components

All new 2.0 components must consume shared tokens.

Do not introduce arbitrary spacing, radius, or control-size values when a token exists.

Structural tokens:

- spacing: 4 / 8 / 12 / 16 / 24 / 32 / 40
- control radius: 12
- card radius: 16
- hero radius: 20
- sheet radius: 24
- pill radius: full
- minimum tap target: 44

Colors remain theme-aware and must come from the existing `ThemeProvider`. The 2.0
layer must not create a second color system.

### Reusable product components

The next component families should follow the same pattern as the first 2.0 components:

- CashbackBadge
- MerchantCard
- OfferCard
- QuestCard
- RewardCard
- BalanceCard
- TransactionRow
- CashbackStatus
- CategoryTile
- CampaignCard
- RecommendationCard
- PremiumBadge

Every component should define a small, intentional state model instead of creating a new
screen-specific variant.

## 6. Home 2.0 hierarchy

Home must prioritize:

1. available / pending cashback
2. search
3. quick actions
4. personalized cashback opportunity
5. active quest / reward progress
6. continue-shopping or recently viewed content

Home must not become an unbounded promotional feed.

Recommended decision count at first paint: approximately 7–10 meaningful actions.

### User story

As a returning shopper, I want to understand my available reward balance and reach a
merchant quickly so I can start a cashback purchase with minimal effort.

### Acceptance criteria

- available cashback is visible without scrolling
- search is visible without scrolling
- no more than five quick actions are shown
- Shop, Deals, Quests, Travel, and More are tappable
- merchant recommendations are horizontally scrollable
- quest progress is visually measurable and accessible
- all interactive targets meet the minimum touch target
- light and dark theme remain supported
- Thai/English typography must use the existing locale-aware font system
- Home does not depend on desktop breakpoint logic

## 7. Shop 2.0

Shop becomes the canonical discovery domain.

Target information architecture:

- For You
- Categories
- Best Cashback
- Trending
- Travel
- Electronics
- New
- All Stores

Existing `/discover` and `/shops` functionality should be composed under this domain
before either route is retired.

### User story

As a shopper, I want one place to search merchants, categories, offers, and travel so I
do not need to know which legacy directory contains the thing I want.

### Acceptance criteria

- all current merchant/catalog destinations remain reachable
- merchant list uses reusable 2.0 cards
- search state is preserved while opening and returning from a merchant
- category browsing does not introduce a new top-level tab
- loading, empty, partial, and error states are explicit
- merchant handoff remains available within three meaningful interactions for a
  returning user

## 8. Merchant detail 2.0

Merchant detail is the main shopping-conversion surface.

Visual priority:

1. merchant identity
2. cashback amount/rate
3. clear explanation of expected value
4. primary Shop & Earn Cashback CTA
5. tracking confidence/status
6. rate breakdown
7. relevant quest
8. terms

### Acceptance criteria

- cashback value is more visually prominent than descriptive merchant copy
- primary CTA remains reachable without hunting through the page
- frozen/inactive merchants preserve current safe-failure behavior
- affiliate minting and GoToTrack flows keep current backend contracts
- returning from an external merchant preserves enough context to resume
- existing affiliate analytics remain intact

## 9. Earn 2.0

Earn is a product domain, not merely a rename of Quest.

It can contain:

- quests
- daily rewards
- seasonal campaigns
- streaks
- referrals
- loyalty levels
- partner missions

Current `/quest` remains the migration route.

### Acceptance criteria

- existing quests remain reachable
- future reward types can be added without adding another bottom-navigation tab
- progress states are visually consistent
- locked, available, in-progress, completed, claimed, and expired states can be
  represented by reusable components

## 10. Wallet 2.0

First version should answer:

- How much cashback is available?
- How much is pending?
- Can I withdraw now?
- Where did this reward come from?

Avoid adding future financial-product complexity before those questions are clear.

### Acceptance criteria

- Available and Pending are visually distinct
- Withdraw is obvious when eligible
- transactions use one reusable row pattern
- pending-state explanation remains available
- existing withdrawal guards and corrections remain intact
- future Saving+ / Lending modules can be inserted below the core wallet without
  changing the primary Wallet architecture

## 11. Me 2.0

Me consolidates account-oriented destinations:

- profile
- membership
- favorites
- missing cashback
- referrals
- support
- language
- privacy
- settings

Current `/profile` stays the migration route.

## 12. Mini-app adaptation

Mini App is not a pixel-identical copy of Native.

Native shell:
Home / Shop / Earn / Wallet / Me

Mini shell:
Home / Shop / Wallet / Me

Earn content can surface contextually on Home and Shop in the mini shell.

Shared:

- design tokens
- product-domain definitions
- API/domain models
- analytics names
- merchant/reward presentation models

Allowed to diverge:

- navigation chrome
- motion intensity
- layout density
- platform handoff patterns

## 13. Analytics contract

New 2.0 components should emit standardized events through the existing analytics layer.

Proposed event families:

- `home_module_viewed`
- `home_module_clicked`
- `quick_action_clicked`
- `merchant_card_viewed`
- `merchant_opened`
- `cashback_activation_started`
- `affiliate_link_opened`
- `quest_viewed`
- `quest_started`
- `quest_completed`
- `wallet_viewed`
- `withdraw_started`

Do not introduce duplicate synonyms for existing canonical events when an existing event
already captures the behavior.

## 14. Rollout strategy

The migration is incremental.

Phase A — Foundation
- tokens
- product domains
- reusable primitives
- preview route

Phase B — Home
- connect existing live resources to `GoGoV2HomeScreen`
- instrument module views/clicks
- internal QA
- measured rollout

Phase C — Shop + Merchant
- compose current discover/shops into Shop domain
- migrate merchant detail
- preserve affiliate flows

Phase D — Earn + Wallet
- migrate quests/rewards
- migrate wallet presentation
- preserve protected-route/auth behavior

Phase E — Me
- consolidate profile/account destinations

Phase F — Mini App
- reuse product core
- apply compact shell

Phase G — Legacy cleanup
- remove old UI only after parity and analytics acceptance

## 15. Rollout acceptance gates

A legacy screen is removed only when:

- the 2.0 replacement passes render and flow tests
- accessibility/touch-target checks pass
- auth/deep-link behavior remains intact
- error/loading/empty states have parity
- analytics are present
- conversion/engagement does not materially regress
- rollback path exists

## 16. Desktop policy

Desktop stays supported for:

- security fixes
- critical auth fixes
- critical shopping/cashback fixes
- responsive compatibility

Do not create:

- new desktop-only features
- desktop-only navigation
- a separate desktop design system
- a separate desktop roadmap

## 17. Development rules for AI agents

When extending GoGoCash 2.0:

1. inspect existing components before creating a new one
2. use existing theme colors and typography
3. use `src/v2/foundation/tokens.ts` for new spacing/radius/layout decisions
4. prefer composition over screen-specific styling
5. preserve stable routes during migration
6. preserve backend/API contracts unless the task explicitly changes them
7. do not bypass existing auth guards for Wallet or Me
8. do not bypass existing affiliate safety logic
9. add tests for navigation/state contracts
10. keep `/v2-preview` usable until production migration is complete

## 18. Next implementation tickets

P1 — connect live Home resources to the 2.0 view model
P2 — build More directory
P3 — build Shop hub from existing discovery resources
P4 — build Merchant Detail 2.0
P5 — build Wallet 2.0 presentation adapters
P6 — build Earn hub around current quest resources
P7 — consolidate Me
P8 — add 2.0 analytics adapters
P9 — add screenshot/render coverage
P10 — create Mini App shell
