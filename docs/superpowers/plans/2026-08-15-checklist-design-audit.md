# Design-quality audit program against checklist.design

## Context

Founder request 2026-08-15: run the GoGoCash surfaces against
[checklist.design](https://www.checklist.design) (112 checklists across
mobile app, web app, website, design system, and flows) and turn misses into
improvements.

## Method — per checklist, one loop

1. **Audit**: source scan + live simulator/browser screenshot of the surface.
2. **Gap table**: checklist item → pass / gap / not-applicable, with the file
   reference. Not-applicable needs one sentence of why (e.g. Cart — no cart).
3. **Fix as thin PRs**: one surface per PR, guard-test pins for anything
   contract-worthy (the `motion-120hz.test.ts` pattern), sim/browser proof on
   the PR.
4. Never regress an existing guard: PDPA consent gating, the iOS 4.8 rail,
   copy-control Thai, dark-mode parity, and reduced-motion are standing
   constraints every fix must honor.

## First result — mobile Login vs CustomerAuthScreen (audited live today)

| Checklist item | State |
| --- | --- |
| Social sign-in (Apple required when others offered) | **PASS, exceeds** — availability matrix + server/client 4.8 rail (#1823–#1825) |
| Email field | PASS — "Use email instead" path |
| Passwordless sign-in | PASS — phone OTP is the primary path |
| Biometric re-auth (Face ID after first login) | **GAP** — no biometric fast path for returning members |
| Credential autofill (`textContentType` / `autoComplete`) | **AUDIT** — verify phone, email, password, and OTP inputs carry the native autofill attributes (`oneTimeCode` for OTP) |
| Forgot password link | **AUDIT** — email path's reset flow reachability |
| Error states distinguish wrong-email vs wrong-password | **AUDIT** — #1785 gave failures stable kinds server-side; check the UI copy maps them rather than showing one generic failure |

## Crosscheck results — customer app, guest-reachable surfaces (2026-08-15)

**Login (8 items)**: social sign-in PASS-exceeds (4.8 rail), email PASS,
passwordless PASS (phone OTP), forgot-password PASS (Firebase reset email),
error states PASS-with-rationale (wrong-password / user-not-found /
invalid-credential deliberately merge into one message — anti-enumeration,
matching Firebase's own consolidation; the checklist's advice loses to the
security posture), credential autofill **FIXED** (email/password/phone carried
Android `autoComplete` only; iOS `textContentType` added, pinned in
`login-autofill-attrs.test.ts`), biometric re-auth **OPEN — Gate 1** (new
native capability).

**Tab bar (7 items)**: count/icons/labels/active-state PASS (selection is
already progress-animated), tap targets PASS (Thai label wrap is measured, not
clipped), haptic feedback **FIXED** (`Haptics.selectionAsync` on tab press,
native-only, fire-and-forget, pinned in `motion-120hz.test.ts`), fixed
presence DELIBERATE DEVIATION (nav collapses on scroll by design; toast
clearance is built around it), badge counts N/A today (nothing produces a
count; revisit with notifications).

**Search (8 items)**: sticky bar, recents with clear/remove, suggestions,
trending, live results PASS; keyboard auto-focus and skeleton/no-results
states left as slice A4 audit items.

**Splash (6 items)**: expo-splash-screen configured (logo, contain) PASS;
"brand background" is white rather than brand green — design call, queued as
a one-line question for the founder, not a defect.

## Crosscheck results — admin panel (2026-08-15)

Against checklist.design "Admin Panel — Web app" (7 items), audited in source
and against the live authenticated admin:

| Item | Verdict |
| --- | --- |
| Role-based access | **PASS, exceeds** — 4-tier RBAC enforced server-side on every route (the route inventory pins zero ungated admin routes), 19KB client permission catalog with enforcement tests, plus the 4-control native-write gate |
| User management | PASS — invite, role change, disable, delete in AdminUsersTable + admin-invite service |
| Organisation settings | N/A — single-tenant admin; product config lives in dedicated pages (fee, policy, search-config) |
| Usage overview | **GAP — the executive dashboard serves illustrative mock data** ("Filters apply to live API once connected", 2.04M fictional users) with only faint labeling, and offers no export. Follow-up: wiring real metrics is API work beyond this checklist. |
| Billing & plan management | N/A at org level (no seats/invoices); member plans managed under gogopass/membership/subscription |
| Audit log | PASS — Platform Activity + AdminActivityService, appended atomically with money-path writes; login-event coverage unverified (minor) |
| Danger zone | **FIXED (first consumer)** — ConfirmDialog gained an opt-in `typedConfirmation` phrase gate (the checklist's exact tip); wired to the permanent offer delete. Remaining irreversible actions adopt it case by case. |

## Backlog — filed on GitHub 2026-08-15

Every remaining improvement carries acceptance criteria, test cases, and an
action plan on its issue. Recommended order:

| Priority | Issue | Area |
| --- | --- | --- |
| 1 | #1869 | Executive dashboard serves mock data — wire or gate (p1) |
| 2 | #1861 | Evidence upload UX on Missing Orders (money-path) |
| 3 | #1864 | Shared empty-state system, zero vs no-results |
| 4 | #1865 | Reset-password sent-confirmation + next steps |
| 5 | #1863 | Admin notifications mark-all-as-read |
| 6 | #1866 | Account: password change + save confirmation audit |
| 7 | #1867 | GoGoPass paywall audit (needs authed sim + RC sandbox) |
| 8 | #1868 | Toast + Loading design-system conformance |
| — | #1862 | DECISION: first-run onboarding + splash color (founder) |
| — | #1870 | DECISION: biometric re-auth, Gate 1 (founder + security review) |

## Tracks (priority order)

### A. Customer app — mobile checklists
Login (above) → Account (Profile/Account Settings) → Onboarding (first-run +
consent wall) → Search (home search + suggestions) → Splash Screen → Paywall
(GoGoPass subscription surface). Cart/checkout: N/A, no cart.

### B. Design system checklists → the shared components
Map each to its owner: Button (`MotionPressable` + on-green label locks from
#1829), Input Field (mobile-input-box parity work), Typography/Tokens
(`tokens.ts`, `motion.ts`), Modal/Action Sheet (region sheet, GoLink sheet),
Banner (consent + region banners), Toggle (admin matrix switches), Loading
(shimmers), Avatar (profile). Deliverable per component: states table
(hover/focus/disabled/pressed), dark-mode pair, a11y roles — pinned like the
existing parity tests.

### C. Flows — money-path first
Submitting a form (withdraw + missing-order claim), Uploading media
(missing-order evidence), Resetting password, Saving changes (admin matrix
already does refusal-with-reason well — extract its pattern), Entering promo
code, Filtering items (**done** — #1859's `configureStageChange`).

### D. Admin web app checklists
Admin Panel, Settings, Empty State (stuck-reservations "no rows" state is a
good model), Notifications, Billing (RevenueCat surfaces when live).

### E. Website (gogocash.co)
404, Contact Us, FAQ, Pricing — after A–D; lowest traffic risk.

## Sequencing

1. **Slice A1 — Login gaps** (biometric decision + autofill audit + error-copy
   audit + reset-flow audit). Biometric is a Gate 1 feature decision
   (new capability, native module); the three audits are fix-as-found.
2. **Slice B1 — Button + Input Field** states/pins.
3. **Slice C1 — Uploading media + Submitting a form** on Missing Orders (the
   money-path flow members feel most).
4. Then A2..E in the order above, one checklist per PR.

## Do not

- Do not bulk-audit everything before fixing anything — one checklist, one
  gap table, one PR.
- Do not add native modules (biometrics) without a Gate 1 decision.
- Do not "fix" an N/A checklist item into existence (no cart, no careers page).
- Do not weaken any standing guard to satisfy a checklist aesthetic.
