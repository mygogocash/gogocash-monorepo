---
name: gogocash-i18n-thai
description: >
  Safely change user-facing English copy in the GoGoCash mobile app (apps/app)
  without silently deleting its Thai translation. Use before editing, rewording,
  or adding any customer-visible string in the app, or when touching i18n,
  translation catalogs, tc(), or useCopy(). Canonical skill is gogocash-i18n
  (Thai + Vietnamese overlay).
---

# Alias → gogocash-i18n

Load **`gogocash-i18n`**. Same English-keyed `tc()` trap; overlay files are
`mobile-overlay.{en,th,vi}.json`. Thai-only trigger kept so existing routing
still fires.
