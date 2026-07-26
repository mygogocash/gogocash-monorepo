---
type: Entity
title: Merchant
description: A trackable brand. Collections are still named gogosense_*, not gototrack_*.
resource: https://api.gogocash.co/agent/v1/gototrack/merchants/search
tags: [audience:public, gototrack]
timestamp: 2026-07-26T00:00:00Z
---

# Merchant

A brand GoGoTrack can detect and activate cashback for — Shopee, Lazada, and so on.

## Naming trap

GoGoSense was renamed GoGoTrack **on the `dev` branch only — `main` still says
GoGoSense.** On `dev`, routes and code use `gototrack`. **Mongo collections did
not move on either branch.**

| Layer | Name |
| --- | --- |
| Routes / code | `gototrack` |
| Mongo collection | `gogosense_merchants` |

Seeding must upsert `gogosense_merchants` with a `brand_id`. Writing to
`gototrack_merchants` creates a silently empty collection.

## Fields

| Field | Notes |
| --- | --- |
| `merchantId` | GoGoCash's own id. Not the network's. |
| `brand_id` | Links the merchant to its brand record. |
| `packageName` | Android package, e.g. `com.shopee.th`. |

## Source

`AGENTS.md` → Learned Workspace Facts (GoGoTrack section).
