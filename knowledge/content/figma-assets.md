---
type: Policy
title: Figma assets
description: SVGs for Figma need flat coordinates. Brand logos sync through a script, not by hand.
tags: [audience:internal, content]
timestamp: 2026-07-26T00:00:00Z
---

# Figma assets

## SVG imports need flat coordinates

FigJam and Figma imports — for example
`docs/assets/gototrack-agentic-architecture.svg` — require **flat absolute
coordinates**. No nested `transform` groups, or text overlaps on import.

If text still overlaps, use **File → Import** in Figma Design rather than
pasting into FigJam, and ungroup once. Delete a previously broken import before
re-importing.

## Brand logos

Logos come from Figma through scripts, not manual export:

```
npm run figma:brand-logos            # download
npm run figma:brand-logos:dry-run    # preview
npm run figma:brand-logos:sync-offers        # preview offer media sync
npm run figma:brand-logos:sync-offers:apply  # apply
```

Sync defaults to dry-run. `:apply` is the only writing form — that asymmetry is
deliberate, since the sync rewrites offer media fields.

## Related

[logo-resolution](../cashback/logo-resolution.md) — how a synced logo is chosen at render time.
