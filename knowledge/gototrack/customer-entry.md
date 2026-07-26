---
type: Surface
title: Customer entry points
description: How a user reaches GoGoTrack, the desktop rail submenu, and the agentic copy.
tags: [audience:internal, gototrack, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Customer entry points

## Primary route

**Profile → GoGoTrack**, wired through `profileHubMenuItems` to `/gototrack`.

## Desktop rail submenu

On desktop the profile rail renders an **accordion submenu** from
`profileHubGoGoTrackSubNavItems`:

```
overview · setup · permissions · timeline · settings · recovery
```

The rail comes from `AccountPageShell` — see
[account-page-shell](../surfaces/account-page-shell.md), including the
`showProfileRail` fallback when pathname detection fails.

## Agentic copy

The pitch-facing copy is fixed. Use these strings verbatim:

- **AI NOTIFICATION**
- **BRAND**
- **3 STEPS SUMMARY** — BROWSE → ACTIVATE → EARN

Source: [gototrack-agentic-architecture.md](../../docs/gototrack-agentic-architecture.md).

## CI gates

```
npm run test:gototrack
npm run test:gototrack:api -w @gogocash/mobile
```

Neither is named in `.githooks/pre-push`; they run only inside the app
workspace's own suite when `apps/app/` is touched.
