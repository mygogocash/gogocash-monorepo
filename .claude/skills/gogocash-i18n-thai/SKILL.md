---
name: gogocash-i18n-thai
description: >
  Safely change user-facing English copy in the GoGoCash mobile app (apps/app)
  without silently deleting its Thai translation. Use before editing, rewording,
  or adding any customer-visible string in the app, or when touching i18n,
  translation catalogs, tc(), or useCopy().
---

# Don't let an English edit delete the Thai

In the customer app, translation is keyed by the **English text itself**, not a
stable id. `tc(englishString)` (from `useCopy()`, ~1,480 call sites) resolves Thai
via `translateCopy(english, locale)` in `apps/app/src/i18n/messages.ts`, which
looks the English up in `EN_VALUE_TO_KEY`.

**Consequence:** rewording an English string is a *translation deletion*. The new
text has no catalog key, `tc()` falls back to English, and nothing fails — no key
error, no red test. A Thai member just silently reads English.

## Before changing any user-facing string

1. Check whether the old string resolved: `EN_VALUE_TO_KEY.get(old)` →
   `MESSAGES.th[key]`. If it had reviewed Thai, a naive reword drops it.
2. If the wording must change, add the **new English + its Thai together, in the
   same edit**, to `apps/app/src/messages/mobile-overlay.{en,th}.json`.
3. Pin it with a test asserting `translateCopy(newEnglish, "th")` returns the Thai.

The **overlay** (`mobile-overlay.{en,th}.json`) is the right home for mobile-only
copy: the `sync:i18n` script overwrites `packages/i18n/messages/*.json` but leaves
the overlay alone.

## Shared-catalog warning

`packages/i18n/messages/{en,th}.json` is used by the **web app too**. Reword there
and the web copy changes with it. To keep a change mobile-only, use the overlay —
and tell the owner the two surfaces now differ, so it's their call.

## Owner's rule

The founder is non-technical and has directed: **gate strings behind flags rather
than reword them** when a reword would orphan a reviewed translation. Prefer
adding a new overlay entry over editing a shared one.
