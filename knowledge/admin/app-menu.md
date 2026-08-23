---
type: Surface
title: App menu
description: Per-country features and how they show on the mobile bar and desktop header.
tags: [audience:internal, admin, surfaces]
timestamp: 2026-08-23T12:00:00Z
---

# App menu

Admin → **Markets** → **App menu** controls which products are on for a country
and how the customer chrome shows them. It does **not** pause payouts or start
a quest campaign — that lives on Availability and Quest admin.

Surface: `apps/admin/src/components/market/AppMenuPanel.tsx`.
API: `GET/PATCH /admin/app-chrome`. Customers read `GET /app-chrome?market=`.
Collection: `market_app_chrome`, one row per `(market, slot)`.

## Two layers

| Layer | Slots | Meaning |
| --- | --- | --- |
| Features | `feature.golink` (`hidden` / `coming_soon` / `live`), `feature.quest` (`hidden` / `live`) | Is the product available. |
| Placement | `bottom_nav_4` (`quest` / `favorites` / `hidden`) | Which closed destination owns the 4th mobile tab. |
| Density | `mobile.density` (`5` / `3`) | Country default for how many phone tabs to draw. |

5 tabs = Home · GoGoLink · Wallet · 4th tab · Profile. 3 tabs = Home · Wallet · Profile. Wallet stays mint-centre. Members can override 3 vs 5 on this device in Account Settings → Navigation bar; the override cannot show a product the country turned off.

Derived: desktop Quest pill and Profile → GoGoQuest History follow **GoGoQuest on**, not the 4th tab. Favorite Brands always stays in Profile.

Rails: cannot put Quest on the 4th tab while GoGoQuest is off (409). Home, Wallet, Profile never move. `EXPO_PUBLIC_ENABLE_GOLINK=0` still hides GoGoLink everywhere.

## PH example

GoGoLink live, GoGoQuest on, 4th tab Quest, density 5 → mobile `Home · GoGoLink · Wallet · Quest · Me`, desktop Quest pill on, History on.

## Defaults

Empty collection = Thailand: both features on, 4th tab Quest, 5 tabs. VN/PH seed only the 4th tab to Favorites; Quest stays on until an operator turns it off.
