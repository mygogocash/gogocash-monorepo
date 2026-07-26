---
type: Index
title: Content
description: Learn CMS, media storage, banners, and merchandised brand rails.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Content

Everything an operator publishes: guides, images, banners, and the curated
brand rails on the customer home screen.

**Hard boundary:** the Learn CMS uses its **own database**. It must never share
the money-path API database — see [learn-cms](./learn-cms.md).

## Concepts

- [learn-cms](./learn-cms.md) — Payload 3 guides hub, and its separate Mongo
- [media-storage](./media-storage.md) — GCS, the local fallback, and what staging needs
- [banners](./banners.md) — what lives in Mongo and what only lives in a browser
- [top-brands](./top-brands.md) — the curated home rail and how it is actually set
- [figma-assets](./figma-assets.md) — SVG import rules and the brand-logo sync scripts
