---
type: Policy
title: Phase 1 channels
description: LINE OA + Facebook + X + Discord + Telegram + Product Hunt. LINE OA HITL is CS-only. Promo OUT until Krit writes the LINE PDPA pack.
tags: [audience:internal, compliance, pdpa, marketing]
timestamp: 2026-09-08T00:00:00Z
---

# Phase 1 channels

GitHub [#2507](https://github.com/mygogocash/gogocash-monorepo/issues/2507)
(Linear GGC-328 / 329 / 330).

**OUT until unlock. Do not publish LINE OA promo.**

Phase 1 channel set is six names: LINE OA, Facebook, X, Discord, Telegram,
Product Hunt. Footer discovery links are not a publish unlock. Krit writes
the LINE PDPA pack. This file does not invent that pack.

Alphasec scoping is [#2499](https://github.com/mygogocash/gogocash-monorepo/issues/2499).
LINE Certified Provider wait is
[#2506](https://github.com/mygogocash/gogocash-monorepo/issues/2506).

## LINE OA HITL — CS-only

Admin `/customer-inbox` is the LINE Official Account **and** Messenger send
path. Human types Send. No LLM. LINE send is **Push** to one
`channel_user_id` (`https://api.line.me/v2/bot/message/push`). That is 1:1
customer service, not a broadcast.

Until Krit's LINE PDPA pack exists and the founder unlocks promo:

- Do not publish LINE OA promo.
- Do not call LINE `broadcast`, `multicast`, or `narrowcast`.
- Do not reply from LINE OA Manager for those threads (two senders fork
  the conversation). See [customer-inbox](../product/customer-inbox.md).
- Do not treat the existing `lin.ee/7om5sAr` footer link as a promo green
  light.

Account Settings still shows "Notifications via Line" as Coming soon. That
row is not a sender.

## Telegram — gated

`https://t.me/GoGoCashOfficialChannel` is already in the footer. The Mini
App bot is `t.me/GoGoCashAppBot` (auth / initData), not the channel.

Gated means: do not post Phase 1 marketing on the channel until the Telegram
gate pack is written and the founder unlocks. Do not remove the footer link
in this ticket. Do not add Telegram to `/customer-inbox`.

`TELEGRAM_POLLER_ENABLED` is the Mini App getUpdates split, not a channel
publish switch. See [kill-switches](../delivery/kill-switches.md).

## The other four

Evidence is the footer and inbox code, not a media kit.

| Channel | In Phase 1 set | What exists now | Promo |
| --- | --- | --- | --- |
| LINE OA | yes | CS HITL + `lin.ee/7om5sAr` | OUT until Krit pack |
| Facebook | yes | Messenger CS HITL. Community card is image-only (no href). No page URL in `brandSocialLinks`. | OUT with LINE pack |
| X | yes | Footer `x.com/mygogocash` | No inbox send |
| Discord | yes | Footer `discord.gg/T9aydr2yFd` | No inbox send |
| Telegram | yes | Footer channel URL | posting gated |
| Product Hunt | yes | Self-hosted footer badge → `producthunt.com/products/talent-wizard` | listing already live; not LINE OA |

X / TikTok / Discord stay **out** of customer-inbox send. Do not invent a
Facebook page URL from admin mock data.

Threads, LinkedIn, GitHub, YouTube are on the footer too. They are not the
Phase 1 six. GGC-309 (Sep inbound: Threads + LINE + homepage) is a later
plan, not this unlock.

## Gate pack (human)

Krit writes the LINE PDPA pack (CS + marketing). Until that pack is in the
repo or Drive and the founder says unlock:

- No LINE OA broadcast.
- No LINE OA rich-menu promo.
- No Telegram channel promo posts from this ticket.

Do not draft the legal pack here. Do not invent a certificate.

## Forbidden

- Do not publish LINE OA promo.
- Do not add LINE broadcast / multicast / narrowcast.
- Do not expand `/customer-inbox` to X, Discord, Telegram, or TikTok.
- Do not scrape or message Spendee users (separate lock,
  [spendee-migrate-in](../product/spendee-migrate-in.md)).
- Do not treat footer presence as a marketing unlock.

## Source

`apps/api/src/support-inbox/support-provider-client.ts`,
`packages/brand-shell/src/navigation.ts`,
[customer-inbox](../product/customer-inbox.md),
[pdpa-consent](./pdpa-consent.md)
