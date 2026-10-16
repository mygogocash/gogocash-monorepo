---
type: Index
title: Admin
description: Conventions for the Next.js admin app, and the mock-mode trap that hides real bugs.
tags: [audience:internal, admin]
timestamp: 2026-10-07T00:00:00Z
---

# Admin

`apps/admin`, Next.js on port 3000, is the **only** admin. The Expo app
`apps/admin-native` was deleted on 2026-10-07 (founder request). Operators
use Next.js admin to manage offers, brands, banners, and quests.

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
- [redesign](./redesign.md) — October 2026 redesign: page designs, design guide and build source in docs/design/admin-redesign/
