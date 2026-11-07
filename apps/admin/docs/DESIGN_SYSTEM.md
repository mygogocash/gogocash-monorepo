# Design System — GoGoCash Admin

The single source of truth for design tokens is **`src/app/globals.css`** (Tailwind CSS v4 `@theme` block). This doc explains how those tokens are used in practice so a new contributor (human or AI) can build screens that match the rest of the app. When in doubt, read `globals.css` and grep an existing component — every pattern below is taken from real code.

> Base template: this UI started from **TailAdmin** (Next.js). Conventions below reflect how the GoGoCash team has used/extended it.

---

## 1. Foundations

- **Framework:** Tailwind CSS v4. Tokens are CSS variables under `@theme` and are consumed as normal Tailwind utilities (`bg-brand-500`, `text-title-sm`, `shadow-theme-md`, `xsm:flex`, …).
- **Font:** `Outfit` (`--font-outfit`), applied to `<body>` via `font-outfit`. Body default: `font-normal … bg-gray-50`.
- **Dark mode:** class-based. A `.dark` class on `<html>` toggles it (`@custom-variant dark (&:where(.dark, .dark *))`). **Always pair light + dark utilities** (e.g. `text-gray-800 dark:text-white/90`). Theme state lives in `src/context/ThemeContext.tsx`; toggles in `src/components/common/ThemeToggleButton.tsx`.

#### The pairing rule is enforced, not just advised

`npm run lint:dark-pairs` (in `lint` and `lint:ci`, so Depot CI runs it) fails the
build on a light surface with no `dark:` twin. It was added after four dashboard
cards shipped white-on-dark: `DashboardActionCenter.tsx` and
`DashboardInsightDetails.tsx` contained **zero** `dark:` tokens, and nothing in
`lint`, `typecheck`, or `test` noticed.

- Rule lives in `scripts/dark-pairing.mjs`, shared by the CLI gate and the runtime
  assertion in `DashboardAvailability.test.tsx`, so the two cannot drift.
- Flags light **backgrounds** (`bg-white`, `bg-*-25…200`), dark **ink**
  (`text-black`, `text-*-700…950`), and light **hairlines** (`border-*-50…200`,
  `divide-*-25…200`) when the same string has no `dark:` token of the same
  property family. Family-level, not shade-level — a dark twin may change shade.
- **Resting state only.** `hover:` / `focus:` / `group-*` / `data-*` are out of
  scope: the resting state carries the theme. `border-*-300` is excluded too — it
  is the standard input border and reads acceptably in both themes.
- Test files are skipped (they quote class names as assertion data).
- Escape hatch: a `dark-ok:` comment on the line or within five lines above, **with
  the reason**. Current uses are all the same shape — a white pip on a coloured
  track (`Switch`, `Radio`, `Calendar`, `CommissionManagementClient`) or a white
  plate behind a merchant logo (`PendingOfferReviewContent`). Deliberately not a
  path allowlist: allowlisting a file blinds the gate to its next real bug.
- Fixtures in `lint-fixtures/dark-mode/` pin both verdicts; `src/lib/darkModeContract.test.ts`
  spawns the real script against them.

- **Raw colours in `src/redesign/`** (#5705). The redesign paints with `ggc`
  tokens, which carry a light and a dark value. A Tailwind arbitrary colour
  (`bg-[#EAF0FB]`, `border-[rgb(…)]`) carries one, so inside `src/redesign/` it
  needs a `dark:` twin for the same property and variants (any `ggc` token, ramp
  or arbitrary colour, such as `dark:bg-ggc-info-soft`), whatever its shade and
  whatever its variant (`placeholder:` and `hover:` included). A deliberate
  board swatch carries the reason instead: a `dark-ok:` comment that **names
  the colour** and says why it reads in dark
  (`// dark-ok: #00AA80 reads 5.6:1 on the dark surface…`), so a reason for one
  swatch never excuses the next one added below it. The reason is the text
  after `dark-ok:` up to the end of its comment (a block, or a run of `//`
  lines) or the next marker, and its colours must equal the class's colour:
  a reason for `#FFF8E1` says nothing of `#fff`. The `design-ok:` comment
  does not count here, not even under a `dark-ok:` reason: the design-token
  ratchet asks for it on every new raw hex, and it names that hex, so
  accepting it would excuse every raw colour that passes the ratchet. A new
  board swatch therefore carries both comments, and its `dark-ok:` reason
  names it. The rule is
  `unpairedRawColourTokens` in `scripts/dark-pairing.mjs`; the fixtures under
  `lint-fixtures/dark-mode/src/redesign/` pin it. The Member hub tiles as they
  shipped before #5729 (`bg-[#EAF0FB] text-ggc-info`, design-ok comment and
  all) fail.

Outside `src/redesign/` it cannot see arbitrary values (`bg-[#fff]`); the
design-token ratchet (`scripts/design-tokens/audit.mjs`, #3357) counts those.
It cannot see computed class names or `.css` anywhere.

#### Which dark treatment for a semantic colour

Two conventions are live, and they are not interchangeable — pick by surface size:

| Surface               | Treatment                                                        | Reference                           |
| --------------------- | ---------------------------------------------------------------- | ----------------------------------- |
| Badge / pill          | `dark:bg-error-500/15 dark:text-error-400`                       | `src/lib/adminPayoutStatus.ts`      |
| Bordered alert / tile | `dark:border-error-800 dark:bg-error-950/30 dark:text-error-200` | `src/lib/dashboardAlertSeverity.ts` |

Keep such maps in `src/lib/` rather than inline in a component: a class map in a
module is assertable by a plain string test, whereas one nested in a component is
only reachable through a render.

### Breakpoints (custom — note the extras)

| Token  | Width  | Notes                                                        |
| ------ | ------ | ------------------------------------------------------------ |
| `2xsm` | 375px  | small phones                                                 |
| `xsm`  | 425px  | **project-specific** — use this, not Tailwind's default `xs` |
| `sm`   | 640px  |
| `md`   | 768px  |
| `lg`   | 1024px |
| `xl`   | 1280px |
| `2xl`  | 1536px |
| `3xl`  | 2000px | ultra-wide                                                   |

**Phone / tablet vs desktop nav:** overlay drawer below **`lg` (1024px)**. JS and CSS must use the same cutoff (`ADMIN_DESKTOP_NAV_MIN_PX` in `src/context/SidebarContext.tsx`).

### Responsive lists (phone + tablet)

- **Frame:** **bottom dock** + right **More** overlay below 1024px; desktop left side menu from 1024px up (desktop header keeps the collapse control). Dock shortcuts: Dashboard, Users, Brands, Withdraw, More (More opens the full MENU as a **right** modal drawer — not a left hamburger alias). Phone header: brand + always-on bell + trailing account avatar (no ⋯ expand row; theme lives in the avatar menu). Implemented in `src/layout/AdminDockNav.tsx`, `AppSidebarContent.tsx`, `AppHeader.tsx`. Pad page content with `ADMIN_DOCK_CONTENT_PAD_CLASS`. Overlay and dimmer use `ADMIN_OVERLAY_GAP_CLASS` so they sit between the header and the dock, not on top of the dock.
- **Phone + tablet (`< lg`):** each list row is an `AdminListCard` (`src/components/common/AdminListCard.tsx`). Gate with `useAdminCardList()` (same 1024px cutoff as the overlay menu). Card shows title, status, 2–4 facts, and the same Actions menu as the table row.
- **Desktop (`lg`+):** keep the table. Wrap it in `ADMIN_TABLE_SCROLL_CLASS` (`src/lib/adminResponsive.ts`) so a wide table swipes inside the card, not the page.
- **Toolbars:** `flex flex-col gap-3 sm:flex-row sm:flex-wrap`. Never a fixed large gap (`gap-20`).
- **Pagination:** `AdminPaginationBar` stacks on a phone (`flex-col` → `sm:flex-row`).
- **Primary actions:** full width on a phone (`w-full sm:w-auto`).

---

## 2. Typography

Two scales coexist: **`title-*`** (display/marketing sizes) and **`theme-*`** (UI text), alongside Tailwind's default `text-*`.

| Token                              | Size / line-height | Typical use                                             |
| ---------------------------------- | ------------------ | ------------------------------------------------------- |
| `text-title-2xl` → `text-title-sm` | 72/90 → 30/38      | Big display numbers, hero stats                         |
| `text-theme-xl`                    | 20/30              | emphasis text                                           |
| `text-theme-sm`                    | 14/20              | **default UI text** (menu items, table cells, tooltips) |
| `text-theme-xs`                    | 12/18              | captions, meta, badges                                  |

### Practical roles (copy these class strings)

- **Page title** (`<PageBreadcrumb>`): `text-xl font-semibold text-gray-800 dark:text-white/90`
- **Section / hero header** (dashboard sections): `text-xl font-semibold tracking-tight text-gray-900 dark:text-white sm:text-2xl`
- **Card title**: `text-lg font-semibold tracking-tight text-gray-900 dark:text-white` (or, lighter, `text-base font-medium text-gray-800 dark:text-white/90`)
- **KPI / big stat number**: `text-title-sm font-bold text-gray-800 dark:text-white/90`
- **Subtitle / helper text**: `text-sm text-gray-500 dark:text-gray-400`
- **Label**: `text-sm font-medium text-gray-700 dark:text-gray-300`
- **Button text**: `text-sm font-medium` (see Button component)

---

## 3. Color

Defined as full 25→950 ramps in `globals.css`. Primary families:

- **`brand`** — primary action color. `brand-500 = #465fff`. Buttons, active nav, links, focus ring.
- **`gray`** — neutrals for text/surfaces/borders. `gray-800/900` text on light; `white/90` text on dark. Extra `gray-dark = #1a2231` for dark surfaces.
- **Semantic:** `success` (green), `error` (red), `warning` (amber), `orange` (the “INTERNAL USE ONLY” banner accent), `blue-light`. Each has a 25→950 ramp; use `-50/-100` backgrounds with `-600/-700/-800` text for badges.
- **Accents:** `theme-pink-500`, `theme-purple-500`.

**Surfaces (dark mode):** cards use `bg-white` / `dark:bg-white/[0.03]`; borders `border-gray-200` / `dark:border-gray-800`; page bg `bg-gray-50` / `dark:bg-gray-900`.

Role-badge color helper (RBAC): `roleBadgeClass(id)` in `src/lib/rbac/roles.ts`.

---

## 4. Elevation, radius, spacing, z-index

- **Radius:** controls/buttons/inputs `rounded-lg`; cards `rounded-2xl`; pills `rounded-full`.
- **Shadows:** `shadow-theme-xs|sm|md|lg|xl` (token-based), plus `shadow-focus-ring` (`0 0 0 4px rgba(70,95,255,.12)`) for focus states.
- **Z-index scale:** `z-1, z-9, z-99, z-999, z-9999, z-99999, z-999999` (use these instead of arbitrary values; modals/dropdowns rely on them).

---

## 5. Canonical patterns

### Card shell (used in ~28 components)

```
rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]
```

Inner padding is usually `px-4 py-4 sm:px-6 sm:py-5`.

### Controls — the two-size system (`scripts/control-system.mjs`)

New work uses `ControlButton`, `ControlIconButton`, `ControlInput` and
`ControlSelect` from `src/components/ui/control/`. Two sizes, four colour roles,
three surfaces, enforced by `npm run lint:control-system`:

| Size                                  | Below `lg` | `lg` and up | Class         |
| ------------------------------------- | ---------- | ----------- | ------------- |
| `L` (default)                         | 44px       | 36px        | `h-11 lg:h-9` |
| `S` (dense rows, filters, pagination) | 36px       | 28px        | `h-9 lg:h-7`  |

Roles: `primary` (`bg-brand-500`, hover `brand-600`), `secondary` (bordered,
`border-gray-300` / `dark:border-gray-600`), `danger` (`bg-error-500`), `ghost`
(brand text, no fill). Raw `blue-*`, `red-*` and `green-*` fills are lint
failures — they shadow `brand`, `error` and `success`.

Surfaces: page `bg-gray-50` / `dark:bg-gray-900`; card
`dark:bg-white/[0.03]` + `dark:border-gray-800`; inset panel
`dark:bg-white/[0.02]`. Note that controls and cards use different border
weights on purpose — `dark:border-gray-600` on a control, `dark:border-gray-800`
on a card.

The components below predate this system and are still in use; they are being
converted screen by screen. See `docs/CONTROL_SYSTEM_CLEANUP_PLAN.md`.

### Button (`src/components/ui/button/Button.tsx`)

- Props: `size` `"sm" | "md"`, `variant` `"primary" | "outline"`, `startIcon`/`endIcon`, `disabled`.
- Primary: `bg-brand-500 text-white hover:bg-brand-600 disabled:bg-brand-300`; Outline: white/ring-gray-300. All `rounded-lg font-medium text-sm`.

### Sidebar menu utilities (`globals.css`)

`menu-item`, `menu-item-active`, `menu-item-inactive`, `menu-item-icon*`, `menu-dropdown-*` — reuse these for any nav surface so active/hover states stay consistent.

### Scrollbars & motion

- `custom-scrollbar` (thin, theme-colored) / `no-scrollbar`.
- Page enter animation: `page-transition-enter` / `page-transition-enter-fade`.

### Images

Never hand-roll image fallbacks: use `pathImage()` (`src/utils/helper.ts`) for URLs and `<RemoteOrBlobImage>` (`src/components/common/`) for previews. For object URLs from `File`s, use the `useObjectUrl` hook (`src/hooks/useObjectUrl.ts`) — never `URL.createObjectURL` inline in render (leaks).

---

## 6. Shared component inventory

**`src/components/ui/`** — primitives: `alert`, `avatar`, `badge`, `button`, `dropdown`, `images`, `modal`, `table`, `video`, `CopyButton`, `StatusTag`.

`StatusTag` (`src/components/ui/StatusTag.tsx`) wraps `STATUS_BADGE_BASE` (see §6.1) — pass per-status color classes via `className`; children are the status text.

**`src/components/ui/button/`** — design-system buttons (no barrel; import each directly). All fixed-height, flexible-width:

| Component         | Shape                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `PrimaryButton`   | 44px (`h-11`), `px-4`. `variant`: `default` (white outline + shadow), `blue` (brand-filled), `outline` (white fill + 2px `brand-500` border) |
| `SecondaryButton` | 36px (`h-9`), `px-3`. `variant`: `default` / `blue`                                                                                          |
| `SupportButton`   | 28px (`h-7`), `text-xs` outline, rendered as a Next `Link` (also exports `SUPPORT_BUTTON_CLASS` for native `<button>`s, e.g. pagination)     |
| `TextButton`      | 36px borderless brand-blue text-link (inline actions)                                                                                        |
| `SearchBar`       | 36px compact `text-xs` text input (`w-full min-w-0` on phone, `sm:w-auto`)                                                                   |
| `SortByDropdown`  | 36px compact `text-xs` `<select>` (`w-full min-w-0` on phone, `sm:w-auto`)                                                                   |

**`src/components/common/`** — app building blocks:

| Component                | Purpose                                                                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PageBreadCrumb`         | Page title + breadcrumb row                                                                                                                                                       |
| `ComponentCard` / `Card` | Card containers. **Note:** `ComponentCard` is a TailAdmin demo wrapper (renders a hardcoded sample table) — use the §5 card shell for real features. See `COMPONENTCARD_USAGE.md` |
| `SectionTabs`            | Reusable underlined sub-nav tab row (used by Users/Admin management tabs)                                                                                                         |
| `ChartTab`               | Day/Week/Monthly/Quarterly/Annually chart toggle                                                                                                                                  |
| `AdminPaginationBar`     | Standard list pagination                                                                                                                                                          |
| `AdminListCard`          | Phone/tablet stand-in for one table row (title, facts, status, actions)                                                                                                           |
| `AdminTableSkeleton`     | Loading state for tables                                                                                                                                                          |
| `AdminQueryError`        | Standard error state for queries                                                                                                                                                  |
| `SearchTable`            | Search input for tables                                                                                                                                                           |
| `NoData`                 | Standard empty-state placeholder (dashed box, "No Data" headline + optional subtext)                                                                                              |
| `StackedDateTime`        | Two-line table cell: `dd/mm/yyyy` date over a lighter 24-hour time (invalid/empty → "—")                                                                                          |
| `RemoteOrBlobImage`      | Image that handles remote URLs + blob previews                                                                                                                                    |
| `ThemeToggleButton`      | Light/dark toggle                                                                                                                                                                 |
| `GridShape`              | Decorative background                                                                                                                                                             |

### 6.1 Formatting conventions (always use these helpers)

- **Dates** render `dd/mm/yyyy` via `src/lib/dateFormat.ts` (`formatDate`, `formatMonthYear`, `formatTime`, `formatDateTime` — all 24-hour, invalid/empty → `—`). Never `toLocaleDateString` inline.
- **Money** shows the ISO currency code as a suffix (e.g. `149 THB`), never a symbol (฿/$), via `formatMoney(amount, currency)` in `src/lib/currencyFormat.ts`.
- **Status badges** share one shape/size from `STATUS_BADGE_BASE` (`src/lib/statusBadge.ts`, a rounded-rect `text-xs` pill) and differ only by color; render via `StatusTag` or `${STATUS_BADGE_BASE} ${colorClasses}`. Cycle/tier badges stay `rounded-full` pills.
- **`Switch`** (`src/components/form/switch/Switch.tsx`) accepts an optional `activeLabelClassName` to recolor the label text while checked (e.g. `text-brand-500`).

---

## 7. Adding a new page/section (checklist)

1. Route under `src/app/(admin)/(others-pages)/<name>/page.tsx`.
2. Top of page: `<PageBreadcrumb pageTitle="…" />`.
3. If the section has siblings, add a `SectionTabs` row (mirror the sidebar — see the sub-nav pattern in `AGENTS.md`).
4. Wrap content in the **card shell** above; use the typography roles in §2.
5. Add a sidebar entry in `src/layout/AppSidebarContent.tsx` (gate it with a `permission` if access-controlled — see `docs/RBAC.md`).
6. Add the route's view permission to `ROUTE_VIEW_PERMISSION` in `src/lib/rbac/permissions.ts` if it should be access-gated.
7. Pair every color/utility with its `dark:` variant.
