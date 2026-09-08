---
type: Policy
title: Customer inbox
description: LINE OA and Facebook Messenger DMs in admin. Human Send. Agent drafts later.
tags: [audience:internal, product, support]
timestamp: 2026-08-28T00:00:00Z
---

# Customer inbox

Admin `/customer-inbox` is the send path for customer DMs on **LINE Official Account** and **Facebook Messenger**.

Do not reply from LINE OA Manager or Meta Inbox for those threads — two senders fork the conversation.

## Slice 1–2 (now)

Ingest signed webhooks. List/thread in admin. Human types Send. No LLM.

LINE OA `channel_user_id` matching `User.id_line` auto-links. Messenger is never auto-linked (PSID ≠ Facebook Login id). Admin can attach a user id. Snapshot is country + last conversion status + open missing-order count. Wallet figures stay on the user page — no second cashback formula.

- `POST /webhooks/line-messaging` — `X-Line-Signature`
- `GET`/`POST /webhooks/facebook-messenger` — hub verify + `X-Hub-Signature-256`
- `GET /admin/customer-inbox`, `GET /admin/customer-inbox/:id` (`viewer+`)
- `POST /admin/customer-inbox/:id/send` (`support+`)

LINE send uses **Push**, not `replyToken` (token dies in seconds).

Messenger Send is blocked after the 24-hour window.

## Not this surface

Admin `/support` remains the admin-panel guide. Agent auto-draft is a later slice. X/TikTok/Discord are out. Wallet/mint/withdraw tools are forbidden.

LINE OA HITL is **CS-only**. Do not publish LINE OA promo until Krit writes
the LINE PDPA pack and the founder unlocks. See
[phase-1-channels](../compliance/phase-1-channels.md).
