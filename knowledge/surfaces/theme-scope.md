---
type: Policy
title: Theme scope
description: Light and dark in the customer app and the admin. Control outlines vs decorative hairlines.
tags: [audience:internal, surfaces]
timestamp: 2026-07-26T00:00:00Z
---

# Theme scope

Tri-state theme (**System / Light / Dark**) is in **`apps/app`**. The admin has light and dark too
(founder decision D2 on #4348, 31 Oct 2026; built in #4358): the saved choice wins, and with nothing saved the
computer's setting decides. The redesigned admin takes its dark values from `tokens.json`.

Do not add tri-state theming to admin as part of mobile work. Do not default to
dark mode automatically — the visual direction is a deliberate choice, not a
default.

## Wallet hero

Light keeps the 2026-08-12 mint bezel (Option B). Dark uses a **night pocket**:
`colors.card` bezel, `panelRaised` panel, `ink` type. The green band, mint id,
notch and Withdraw pill are the same in both themes. Do not restore the ENG.svg
grey/`#F7F8F7` panel on Dark — it reads as a flashlight on the night page.

### Acceptance (night pocket)

Same `AccountWalletHeroCard` on Profile and phone Wallet.

- **Dark:** bezel is `colors.card`, not `#E4E4E4`. Panel fade has no white /
  `#F7F8F7` stop. Amount / kicker / Last Updated are `ink` / `muted`. Amount vs
  darkest fade stop ≥ 4.5:1.
- **Light:** mint Option B unchanged (`#E3F4EC` bezel, fade ends `#EDF6F1`,
  amount `#123B30`).
- **Both:** band `#00AA80`, id `#83F2D6`, notch path, 14pt inset, Withdraw
  `#00CC99`.
- **System:** follows OS; no separate wallet theme. The admin follows its own setting.
  Appearance default is not Dark.

Proof: `apps/app/src/__tests__/wallet-hero-light-mint.test.ts`. Device: Dark,
Light, and System on Profile and Wallet.

## Account sub-page surfaces

Account sub-pages (e.g. Consent Preferences at `/privacy-center`) use a
`colors.card` shell with `colors.fieldMuted` nested cards.

**Not** the mint `#F3FCF9` / `primarySoft` page wash. Match Account Settings.

## Control outlines vs decorative hairlines

Customer-app `colors.border` and `colors.borderStrong` are decorative — card
frames, list dividers, text-labelled chips. They measure ~1.25:1 on the card
and are not required to hit WCAG 1.4.11.

`colors.controlLine` is the resting outline of a control whose edge is the
thing that identifies it (text fields, search shells, dropdowns, checkbox and
radio rings). It must clear 3:1 on `card`, `field`, and `fieldMuted`.

`colors.panelLine` is only the four GoGoSpend add-panel controls on the wash.
Do not reuse it on flat cards, and do not lift `border` app-wide to "fix"
fields. GitHub #2524 Option 3.

## Monochrome icons

Monochrome social icons (X, Apple) need **theme-aware fills** in dark mode.
Hardcoded black disappears against a dark surface.

## Motion

See [latency-budget](../practice/latency-budget.md) — it owns the 120Hz target
and the compositor-property rules. Implementation lives in
`apps/app/src/theme/motion.ts`.

## Related

[account-page-shell](./account-page-shell.md)
