---
type: Policy
title: Catalog WebMCP
description: Page site tools on customer web for catalog Shop Now. Not GoGoTrack MCP.
tags: [audience:public, cashback, webmcp]
timestamp: 2026-08-28T00:00:00Z
---

# Catalog WebMCP

Customer web (`app.gogocash.co` / `preview.gogocash.co`) may register
`document.modelContext` site tools so ChatGPT’s in-app browser can search the
**catalog offer** directory the member is looking at.

This is **not** `@gogocash/gototrack-mcp` and **not**
`/agent/v1/gototrack/*`. Offer ≠ GoGoTrack merchant — see [offer](./offer.md).

## Required order

1. `search_offers` / `filter_catalog` — browse
2. `match_shop` — bind this-session catalog `shopId`
3. `stage_activate` — open the confirm sheet. **Does not mint**
4. Human taps **Turn on tracking**
5. Existing Shop Now mint (`POST /affiliate/tracking-link`) runs
6. `open_tracked_checkout` — only after that mint, only for the shop the
   shopper confirmed, and once per confirmation. Moving to another shop drops
   the confirmation

## Agent must refuse

- Guessed `shopId` values
- Composing an Involve / merchant URL
- Calling mint without the human confirm

## Flag

`EXPO_PUBLIC_ENABLE_WEBMCP` is fail-closed. Only the literal `"1"` registers
tools. `docker-bake` sets preview (`app-web-preview`) to `"1"` and production
to `"0"`. Dockerfile ARG and EAS store profiles stay `"0"`.

## Related

[rate-display](./rate-display.md), [activation policy](../gototrack/activation-policy.md)
