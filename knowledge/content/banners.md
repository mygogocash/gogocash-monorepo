---
type: Entity
title: Banners and popups
description: Banners live in Mongo. Modal popups live only in a browser and cannot be restored.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Banners and popups

## Banners — durable

Home banners live in the Mongo **`banners`** collection, including the `link_*`
fields. They survive a restore from a database dump.

## Modal popups — not durable

Admin **Modal popups** and their history are **browser `localStorage` only**.
They are **not in Mongo**.

⚠️ **They cannot be restored from a database dump.** If an operator clears
browser storage or moves machine, that configuration is gone. Treat any popup
setup as disposable, and do not promise a customer-visible popup will survive.

## Home promo rails

`Travel Deals` and `Makeup Must Have` stay **hidden on production customer
hosts** (`gogocash.co`, `www`, `app`, `beta`) via `homePromoVisibility`.
