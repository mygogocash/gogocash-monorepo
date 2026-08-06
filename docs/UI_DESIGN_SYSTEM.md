# GoGoCash UI design system — mobile controls

Locked by the product owner on **2026-08-05** from the customer sign-in screen.

**Scope:** shapes and sizes only. Colour is *not* covered here yet.
**Platform:** phone/mobile layout. Desktop keeps its own metrics.

---

## 1. Control height — 44pt minimum

**44pt is the floor for anything a finger touches.** It is the minimum tap target
in Apple's Human Interface Guidelines and WCAG 2.5.8, and it is also the default
height for primary controls:

| Control | Example |
|---|---|
| Dropdown | Country selector |
| Text input | Phone number field |
| Info box | `+66` dial-code box |
| Primary button | Sign in |

In code this is the single constant `CONTROL_HEIGHT` in
[CustomerAuthScreen.tsx](../apps/app/src/screens/CustomerAuthScreen.tsx) — the four
controls all reference it so they cannot drift apart.

> **History:** the owner set 40pt on 2026-08-05 and reversed it the same day once
> the accessibility cost was clear. **Never lower an interactive control below 44pt
> for visual compactness.** A purely decorative box may be any size — the rule is
> about what you tap, not what you look at.

## 2. Primary button — fully rounded

Height 44pt, **fully rounded pill** (ends are half-circles).

Uses the shared `radii.chip` token. The owner specified "360"; any radius past
half the control height renders identically, and reusing the existing token keeps
the mobile and web token sets in step — a second token would split them for no
visual difference.

## 3. Text button — always underlined

A text button is underlined so it reads as a link rather than a disabled button.
Example: **Use email instead**.

Also applies to the cookie banner's **Cookie settings**, which additionally
carries an outbound ↗ arrow because it navigates away from the surface.

## 4. Tick frame — the standard checkbox

The square check frame used on the legal-consent rows is the standard everywhere.
Do not invent a second checkbox style.

Test id: `legal-consent-checkbox-mark`.

## 5. Attention frame — height fits content

The bordered box that wraps a consent statement sizes to its content; it has no
fixed height, so longer copy or larger text simply makes it taller.

Test id: `legal-consent-row`.

## 6. Icon button

Bare icon, no container. Example: the ⓘ info icon.

## 7. Circle button

Icon inside a filled circle, 40×40. Example: the search button in the home header.

---

## Consent controls (cookie banner)

Accept and Reject sit on **one row at equal width**, using equal flex shares so
neither can out-size the other however long the labels get. Equal weight between
the two choices is the part consent regulators look at — do not make one visually
dominant.

## Where this is enforced

| Rule | Test |
|---|---|
| Control heights, pill radius, underline | `src/__tests__/auth-design-parity.test.ts` |
| Cookie banner layout | `src/__tests__/customer-cookie-consent.render.test.tsx` |
| Shared token set matches web | `src/__tests__/web-design-parity.test.ts` |

## The 44pt sweep, 2026-08-05

Every `height: 40` / `minHeight: 40` in the app was classified as either a tap
target or decoration, and each proposed change was re-checked by a second pass.

| | Count |
|---|---|
| 40pt boxes found | 37 |
| Ruled decoration in the first pass — logos, avatars, badges, inner boxes inside a larger pressable | 9 |
| Raised to 44 | 26 |
| Proposed but reversed on review | 2 |

**Two exceptions were held back at the time; one has since been closed:**

1. `productShopButton` in `customerDiscoveryStyles.ts` — dead code, never
   rendered. Left at 40.
2. `productDiscoveryShopNowButton` in `customerDiscoveryStyles.ts` — **now fixed
   at 44.** It was held back because the discovery cards render in a virtualised
   `FlashList`, which reserves each row's height in advance via
   `getProductDiscoveryCardHeight`. That function's trailing constant is a
   hand-counted sum of everything below the card image — the button included —
   so raising the button alone would have overflowed the reserved row and
   clipped the card. Both numbers moved together (40 → 44, 148 → 152).

> **If you change the height of anything inside a discovery card**, change the
> trailing constant in `getProductDiscoveryCardHeight` in the same commit. The
> list reserves the row from that number; content that grows past it is clipped
> rather than pushing the row taller. Two tests are paired to enforce this.

**Every interactive control in the app now meets the 44pt floor.**

## Corner radius — not specified

An 8pt radius was applied across inputs, dropdowns, info frames, social buttons and category
cards on 2026-08-06 and **reversed the same day** at the owner's request. Corner radius is
therefore **not part of this spec** — each surface keeps the radius it already had (16 for inputs
and dropdowns, 14 for info frames and social buttons, 24 for cards and sheets).

The two radii that *are* specified remain: the primary button's full pill (§2) and the tick
frame's 7 (§4).

## Not yet converted

Other design rules in this spec — the pill primary button, underlined text
buttons, the tick and attention frames — are applied on the **customer sign-in
screen and cookie banner only**. Other screens keep their previous treatment
until migrated. Only the 44pt tap-target floor is applied app-wide.
