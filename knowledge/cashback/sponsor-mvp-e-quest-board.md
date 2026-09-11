---
type: Concept
title: GoGoQuest Sponsor MVP-E shopper board
description: Quest-board SponsoredMission cards reuse Week A mint path; badge gate blocks live without sponsored_badge_required.
tags: [audience:public, cashback, rewards, sponsor]
timestamp: 2026-09-11T00:00:00Z
---

# GoGoQuest Sponsor MVP-E shopper board

Child of epic [#2463](https://github.com/mygogocash/gogocash-monorepo/issues/2463) /
[#2465](https://github.com/mygogocash/gogocash-monorepo/issues/2465). Data path
was [#2464](https://github.com/mygogocash/gogocash-monorepo/issues/2464).

## Required

- Live `SponsoredMission` on the **Quest board only** shows a **Sponsored** badge.
- Tap → `/go/{code}` → mint-on-session (authed) or login-then-mint (guest). Never
  `continued_without_cashback`. Never open `destination_url` raw.
- `assertSponsoredBadgeGate` refuses mission → `live` when
  `sponsored_badge_required !== true`.
- Shopper visibility is fail-closed behind `EXPO_PUBLIC_ENABLE_SPONSOR_MVP_E`
  (product name `sponsor_mvp_e_enabled`). Unset means hidden.
- Public feed `GET /sponsor/missions/live` returns only live + quest_board +
  badge-required + active link code. No PII. No Partner Connect events API.

## Forbidden

- Homepage / wallet Sponsored modules in MVP.
- Scaffolding `POST /v1/partner/events` (MVP-S #2467).
- Conflating prize `quest_type: "sponsor"` with `SponsoredMission` CPA cards.

## Source

- `packages/contracts/src/sponsor.ts` — badge + slot live gates
- `apps/api/src/sponsor/sponsor-missions.controller.ts`
- `apps/app/src/components/SponsoredMissionCard.tsx`
- `apps/app/src/screens/CustomerSponsorGoScreen.tsx`
- PRD: `docs/prd/PRD-gogoquest-sponsor-partner-connect-ENG-READY-2026-09-06.md`
