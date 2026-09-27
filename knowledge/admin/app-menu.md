---
type: Surface
title: App menu
description: Per-country features and how they show on the mobile bar and desktop header.
tags: [audience:internal, admin, surfaces]
timestamp: 2026-08-23T12:00:00Z
---

# App menu

Admin → **Markets** → a country page (for example `/markets/PH`) controls which
products are on for a country and how the customer chrome shows them. It does
**not** pause payouts or start a quest campaign — that lives on Placement &
payouts on the same page, and on Quest admin. `/app-menu` redirects to
`/markets`.

Surface: `apps/admin/src/components/market/AppMenuPanel.tsx`.
API: `GET/PATCH /admin/app-chrome`. Customers read `GET /app-chrome?market=`.
Collection: `market_app_chrome`, one row per `(market, slot)`.

## Two layers

| Layer      | Slots                                                                                                                                                                                                                                                             | Meaning                                                                                                                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Features   | `feature.golink` (`hidden` / `coming_soon` / `live`); `feature.quest`, `feature.gogopass`, `feature.gototrack`, `feature.referral`, `feature.credit_score`, `feature.missing_order`, `feature.spend`, `feature.compare`, `feature.onboarding` (`hidden` / `live`) | Is the product available in this country. A store `EXPO_PUBLIC_*` kill switch still hides it everywhere. `feature.spend`, `feature.compare` and `feature.onboarding` compiled defaults are **hidden**.                         |
| Beta badge | Optional `badge` on each feature row (`none` / `beta`); resolved as `feature_badges.*`                                                                                                                                                                            | When a feature is **live**, admin can check **Show Beta badge**. Customer Profile rows only (hub, desktop rail, profile menu). Not bottom-nav. Distinct from GoLink **Soon** (`coming_soon`). Off / non-live clears the badge. |
| Placement  | `bottom_nav_4` (`quest` / `favorites` / `hidden`)                                                                                                                                                                                                                 | Which closed destination owns the 4th mobile tab.                                                                                                                                                                              |
| Density    | `mobile.density` (`5` / `3`)                                                                                                                                                                                                                                      | Country default for how many phone tabs to draw.                                                                                                                                                                               |

5 tabs = Home · GoGoLink · Wallet · 4th tab · Profile. 3 tabs = Home · Wallet · Profile. Wallet stays mint-centre. Members can override 3 vs 5 on this device in Account Settings → Navigation bar; the override cannot show a product the country turned off.

Derived: desktop Quest pill and Profile → GoGoQuest History follow **GoGoQuest on**, not the 4th tab. Favorite Brands always stays in Profile.

Who can use Spend/Compare (Off / Allowlist / Everyone) is on the same country App menu block as the On/Off radios, and also on **Markets → Product access** (`/product-access`) for named grants. Empty allowlist means nobody. Country On plus who Off still means nobody. Save the country radios; Who PATCHes immediately.

Rails: cannot put Quest on the 4th tab while GoGoQuest is off (409). Home, Wallet, Profile never move. No 6th tab. `EXPO_PUBLIC_ENABLE_GOLINK=0` still hides GoGoLink everywhere. The same ceiling applies to GoGoPass, GoGoTrack, referral reward, credit score, missing-order evidence, GoGoSpend, and GoGoCompare — admin country On cannot override a binary hide.

## First-launch onboarding

`feature.onboarding` is the welcome tour a brand-new install sees once before it
signs in. Off (the compiled default, so a market nobody has touched shows no
tour) means straight to Home.

It is the one feature that fails **closed**: every other slot defaults live so a
missing answer never makes the bottom bar worse than an offline build, but an
offline device has nothing to introduce, and showing the tour anyway burns a
one-shot screen that marks itself seen when dismissed. A device that cannot
reach `GET /app-chrome` therefore shows no tour.

It never interrupts a signed-in member, an invite link (`?referral_id=` or
`?ref=`), a deep link into any other screen, or the web app. Seen-ness is per
device (key `gogocash.onboarding.seen.v1`), not per account.

Above this sits the PostHog kill switch `onboarding-v1` (default **on**): it
stops the tour in every market at once without a deploy. Country On plus the
kill switch Off means nobody — the same shape as Spend/Compare's Who rule.

No Beta badge: the tour has no Profile row to pin a pill to.

## PH example

GoGoLink live, GoGoQuest on, 4th tab Quest, density 5 → mobile `Home · GoGoLink · Wallet · Quest · Me`, desktop Quest pill on, History on.

## Defaults

Empty collection = Thailand: features on (including the Phase 1 catalog), 4th tab Quest, 5 tabs. VN/PH seed only the 4th tab to Favorites; Quest stays on until an operator turns it off.


## Customer shell v2 (implementation, rollout off by default)

The UI-only `customer-shell-v2` variant is sampled once at the first ready app
render. Only the exact value `v2` selects the new mobile shell. A missing flag,
missing analytics consent/client, or malformed value keeps legacy. Flags loaded
later take effect on the next app launch; login and consent changes cannot move
the dock mid-journey. No remote flag was enabled by this implementation.

V2 uses four fixed destinations: Home `/`, Deals `/coupons`, Activity `/wallet`,
and Me `/profile`. It ignores `bottom_nav_4`, `mobile.density`, and the saved
3/5 preference for placement only. The saved preference is retained, and Account
Settings explains the fixed layout. Rollback restores legacy placement without
changing any URLs, session, or stored preference. Desktop retains legacy chrome.

Home and `/services` reuse feature, binary, platform, and product-access gates.
Coming-soon GoLink is disabled; hidden services are omitted. Rewards has no
independent supported destination and is not added merely to fill the grid.
The v2 CMS hero uses only main banners. Operator Home-module visibility remains
authoritative. Following the 2026-09-26 device design review, v2 pins an enabled
Top Brands module after the shop launcher/CTA and before membership/promotions
so merchants appear earlier. Remaining CMS modules keep their configured order;
legacy and desktop ordering are unchanged. Quest remains publicly browsable.

Local development can set `EXPO_PUBLIC_CUSTOMER_SHELL_PREVIEW=v2` for Metro.
This override is guarded by `__DEV__` and cannot enable a release bundle.
Before production exposure, require native login/handoff/return receipts and
legacy rollback on the exact runtime; automated web mocks are insufficient.
