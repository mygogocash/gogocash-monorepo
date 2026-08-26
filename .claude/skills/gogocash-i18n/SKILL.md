---
name: gogocash-i18n
description: >
  Change user-facing copy in the GoGoCash customer app without silently
  dropping Thai or Vietnamese. Use before editing, rewording, or adding any
  customer-visible string, or when touching i18n, tc(), useCopy(),
  mobile-overlay, or packages/i18n catalogs.
---

# Don't let an English edit delete translations

In the customer app, translation is keyed by the **English text itself**, not
a stable id. `tc(englishString)` (from `useCopy()`) resolves via
`translateCopy(english, locale)` in `apps/app/src/i18n/messages.ts`, which
looks the English up in `EN_VALUE_TO_KEY`.

Rewording English is a **translation deletion**. The new text has no catalog
key, `tc()` falls back to English, and nothing fails — no key error, no red
test. A Thai or Vietnamese member just silently reads English.

Locales in overlay: `en`, `th`, `vi`.

## Before changing any user-facing string

1. Check whether the old string resolved: `EN_VALUE_TO_KEY.get(old)` →
   `MESSAGES.th[key]` / `MESSAGES.vi[key]`. If it had reviewed copy, a naive
   reword drops it.
2. If wording must change, add **new English + Thai + Vietnamese together, in
   the same edit**, to `apps/app/src/messages/mobile-overlay.{en,th,vi}.json`.
3. Pin it with a test asserting `translateCopy(newEnglish, "th")` and
   `translateCopy(newEnglish, "vi")` return the translated strings.

The **overlay** is the right home for mobile-only copy: `sync:i18n` overwrites
`packages/i18n/messages/*.json` but leaves the overlay alone.

## Shared catalog

`packages/i18n/messages/{en,th,vi}.json` is used by the **web app too**.
Reword there and the web copy changes with it. To keep a change mobile-only,
use the overlay — and tell the owner the two surfaces now differ.

## Owner's rule

Gate strings behind flags rather than reword them when a reword would orphan
reviewed translation. Prefer adding a new overlay entry over editing a shared
one.

Skill `gogocash-i18n-thai` is an alias of this file (Thai-only trigger).
