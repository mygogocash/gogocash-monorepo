---
type: Policy
title: PDPA consent banner
description: Dismissal is per-install, stored client-side, and must not reappear on session expiry.
tags: [audience:internal, compliance]
timestamp: 2026-07-26T00:00:00Z
---

# PDPA consent banner

## Storage

| Platform | Where |
| --- | --- |
| Native | `expo-secure-store`, key `pdpa_consent_banner_dismissed_v1` |
| Web | `localStorage` |

Implementation: `apps/app/src/pdpa/cookieConsentStorage.ts`.

## Lifetime rule

Show **once per install**, until storage is cleared.

**Not on auth session expiry.** A user logging out and back in must not see the
banner again — consent is a device-level decision, not a session-level one.
Re-prompting on session change is a bug, and an annoying one.

## Related

[data-rights](./data-rights.md) — the accept action's audit trail is still incomplete.
