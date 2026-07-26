---
type: Policy
title: Learn CMS
description: Payload 3 guides hub on a dedicated Mongo. Never the money-path database.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Learn CMS

`apps/cms` (`@gogocash/cms`), Payload 3 on port 3002. Collections:
`learn-categories`, `learn-articles`, media. It is a **guides hub** — a list page
and article pages for marketing Learn.

## Database boundary

Use a **dedicated Learn Mongo** (e.g. `gogocash-learn`). **Never the money-path
API database.** A CMS migration must not be able to touch wallet or point data.

## Seeding

Seed from `https://gogocash.gitbook.io/doc` via:

```
npm run seed:learn-from-gitbook -w @gogocash/cms
```

Add `:dry` for a preview run. The workspace also ships `seed:seo-pillars`.

Prefer the **GitBook API** over scraping `llms.txt`. Store the stable
`gitbookPageId` — Thai pages otherwise produce `/undefined` slugs.

## What Learn is not

The monorepo footer **Learn** link stays **external**, pointing at
`https://gogocash.co/learn`. Do not bolt Payload or Learn into the Expo app.

The landing site (`gogocash-landing-page`) fetches Payload at **static build
time**, not at runtime.

## Runbook

[learn-cms-payload.md](../../docs/learn-cms-payload.md)
