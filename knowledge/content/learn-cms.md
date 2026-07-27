---
type: Policy
title: Learn CMS (retired)
description: Payload Learn hub retired — public docs live on GitBook.
tags: [audience:internal, content]
timestamp: 2026-07-27T00:00:00Z
---

# Learn CMS (retired)

`apps/cms` (`@gogocash/cms`) and `learn.gogocash.co` were **retired in 2026-07**
(#1029). Do not recreate the workspace or point product chrome at that host.

## Where Learn lives now

Public docs: `https://gogocash.gitbook.io/doc`.

The customer app footer **Learn Center** link is a hardcoded external constant
(`LEARN_CENTER_PUBLIC_HREF` in `@gogocash/brand-shell`) — no
`EXPO_PUBLIC_LEARN_URL` override.

Cookie Settings stay on-app at `/privacy-center`.

## Landing repo

`mygogocash/gogocash-landing-page` must not fetch Payload at build time
(`PAYLOAD_URL`). Confirm that repo before any leftover Learn infra teardown.
