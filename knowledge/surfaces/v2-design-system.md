---
type: Policy
title: v2 design system
description: Gojek-pattern v2 shell — per-service hues, v2 tokens and primitives, colour never on money, motion rationing.
tags: [audience:internal, surfaces]
timestamp: 2026-09-27T00:00:00Z
---

# v2 design system

The v2 customer shell (Home / Promos / Activity in the bar, profile via the Home avatar, plus More and shop detail, behind
`useCustomerShellVariant() === "v2"`, phone and tablet only) follows Gojek's
patterns: pinned search header, tinted hero band, colourful service grid,
hairline cards, one sliding bar marker. Legacy and desktop never read these
tokens. Full contract:
`docs/superpowers/plans/2026-09-26-gogocash-2.0-gojek-design-system.md`.

## Rules

- **Colour finds, text confirms.** Each service owns one hue from
  `src/theme/serviceColors.ts` (`getServiceTone`). Labels stay `ink`. Pairs are
  pinned ≥3:1 in `service-colors.test.ts`; status-chip text pairs ≥4.5:1 in
  `v2-tokens-contrast.test.ts`. Retune there, never at a call site.
- **Colour never goes on money figures.** Amounts use strong ink; state lives in
  a labelled `StatusChip`.
- **Compose, don't fork.** v2 screens use `src/components/v2/*`
  (`ServiceTile`, `SectionHeaderV2`, `SurfaceCard`, `ShimmerBlock`,
  `StatusChip`, `ListRowV2`, `PillTabs`) and `SpringPressable`, with tokens from
  `src/theme/v2Tokens.ts`. Put v2 visuals in v2-only files and branch once per
  route; do not add inline `shellVariant` ternaries to shared legacy files.
- **Motion is rationed.** Entrances play once per session
  (`useSessionEntrance`); `spring.bouncy` only for good news and the tile
  greeting; loops (skeleton sweep, hero autoplay, one status pulse) stop when
  unfocused and are absent under Reduce Motion. Menu-root switches stay instant
  (500ms budget); non-menu stack routes push; secondary tabs crossfade.
- **Service tiles are illustrated.** `ServiceTile` renders bespoke SVG art from
  `src/components/v2/serviceArt/` coloured only through `getServiceArtPalette`
  (service hue + `SERVICE_ART_ACCENTS`); no hex in the art folder.
- **Link asChild needs flat styles.** expo-router's Slot throws at runtime on a
  style array (web); `v2-link-aschild-contract.test.ts` guards v2 files.
- **Gradients with transparency** go through `LinearGradientFill`, which splits
  rgba stops into `stopColor` + `stopOpacity` (`gradientStop.ts`) — Android's
  react-native-svg drops rgba alpha and painted solid bands.
- **Shop pages share one kit.** `/shops`, `/discover`, `/brand`, `/category`,
  `/category/[name]`, `/search` and `/favorite` (v2 files in
  `src/screens/v2/{shops,category,search,favorite}/`) are built from
  `src/components/v2/shops/*`: `SearchPillV2` (the only v2 text box),
  `CategoryCircle`, `FilterChip` + `SortSheet`, `ShopListStates`, and
  `BrandCardV2` (`ShopRowV2`, `ShopShelfCard`, `PromoTag`, and the
  `ShopFeatureCard` / `ShopFeatureGrid` two-up card Home's Top Brands renders)
  as the single v2 brand-card source. A feature card's hero is the store's own
  catalog tint (`shopFeatureHeroStops`), never a borrowed service hue. Rates go
  through `resolveListRate` (no rate line rather than "0%"); sorts are
  Recommended / Highest / Lowest cashback only; coupon tags count real public
  coupons; a list that loads one page shows "Showing {loaded} of {total} shops",
  never the server total as its size; `/discover` shows shops, never products
  or prices.
- **Product truth still wins.** A backend list-check whose `data` is `{}` is a
  real zero history (`resolveBackendListCheck`), not a load error; no invented
  rates, counts, benefits or ETAs; order-ID claim is never a Home CTA.

Proof: v2 render/model tests (`home-v2-*`, `activity-v2-*`, `me-v2-*`,
`deals-v2*`, `services-v2*`, `nav-v2-*`), the Playwright `home-first-shop`
journey, and the design gallery under
`.superpowers/sdd/2026-09-26-gogocash-2.0-frontend/gallery/`.
