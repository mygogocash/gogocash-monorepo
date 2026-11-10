---
type: Index
title: Admin
description: Conventions for the Next.js admin app, and the mock-mode trap that hides real bugs.
tags: [audience:internal, admin]
timestamp: 2026-07-26T00:00:00Z
---

# Admin

`apps/admin`, Next.js on port 3000. Operators use it to manage offers, brands,
banners, and quests.

**Read [mock-mode](./mock-mode.md) first.** It is the single most common reason
an admin change "works" locally and changes nothing for real users.

## Concepts

- [mock-mode](./mock-mode.md) — when admin is talking to nobody
- [fee-structure](./fee-structure.md) — FeeRate system %, Max cap fallback, withdraw mins
- [form-conventions](./form-conventions.md) — time pickers, error surfacing, section saves
- [navigation](./navigation.md) — what stays one click from the sidebar; Markets cockpit is `/markets`
- [app-menu](./app-menu.md) — per-country features, 4th tab, and 3/5 phone-bar default (edited from **Markets** → country page)
- [uploads](./uploads.md) — multipart and the axios content-type trap
- [admin-mcp](./admin-mcp.md) — Cloudflare-hosted operator MCP; Access OAuth then Railway session exchange
- [webmcp](./webmcp.md) — in-page read tools for a signed-in operator's browser agent; off unless `NEXT_PUBLIC_ENABLE_WEBMCP=1`
- [agent-contract](./agent-contract.md): the accessibility tree is the agent API; one h1, one main, named controls, and the two sweeps that hold every redesign page to it
- Widths and themes (a design guide page, not a concept): [widths-and-themes](../../docs/design/admin-redesign/guide/widths-and-themes.md), what changes at each width and in each theme, and how both are checked
