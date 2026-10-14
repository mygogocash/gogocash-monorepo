# GoGoCash Admin Dashboard (Internal — Mock only)

> **Internal use only.** This build uses **mock data only**. All data is from `/api/mock` (550+ users, offers, withdrawals, conversions, coupons). No real API is used.  
> **Framework**: Next.js 16.2.9 · React 19 · TypeScript  
> **UI**: Tailwind CSS 4 + Material-UI 9 · ApexCharts · FullCalendar  
> **Auth**: NextAuth v4 (Credentials → JWT); mock sign-in: `admin@gogocash.co` / `1234`  
> **Branch:** Push to **staging** only: `git push origin main:staging` (or your branch → `origin/staging`).

Admin dashboard for managing GoGoCash operations — users, offers, withdrawals, conversions, fee settings, banners, coupons, and KPI monitoring.

---

## Quick Start

1. Install dependencies: `npm install` (or `yarn install`).
2. Create local env: `npm run setup:local` (generates `.env.local` from `.env.example` with a random `NEXTAUTH_SECRET`; skipped if `.env.local` already exists).
3. Run the dashboard: `npm run dev` → [http://localhost:3000](http://localhost:3000) (or `npm run dev:3001` and set `NEXTAUTH_URL=http://localhost:3001` in `.env.local`).
4. Sign in with **`admin@gogocash.co`** / **`1234`**. All data is mock (internal use only).

## Related Workspaces

This app is part of the `gogocash-monorepo`. Sibling workspaces:

- `../api` (`gogocash-api`, NestJS): backend contract source of truth for admin auth, metrics, offers, users, withdrawals, and configuration data.
- `../app` (`@gogocash/mobile`, Expo): customer-facing app that consumes many of the same API payloads but has a separate UX and auth flow.

## AI Handoff

- Read these files first: `src/app/(admin)/layout.tsx`, `src/lib/api.ts`, `src/hooks/useApi.ts`, `src/components/auth/AuthGuard.tsx`, `src/proxy.ts`, `docs/CODE_REVIEW.md`.
- Most pages are thin wrappers around API payloads. If a backend field changes, update both the table view and the matching form/detail component.
- Admin login issues usually start at `POST /admin/login` in the API repo, not in this UI layer.
- When you add, rename, or remove an admin capability, update this README and the matching API documentation in the backend repo in the same task.

---

## Table of Contents

- [Quick Start](#quick-start)
- [Related Workspaces](#related-workspaces)
- [AI Handoff](#ai-handoff)
- [Architecture Overview](#architecture-overview)
- [Directory Structure](#directory-structure)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Authentication](#authentication)
- [Routes & Pages](#routes--pages)
- [Provider Hierarchy](#provider-hierarchy)
- [API Integration](#api-integration)
- [Component Library](#component-library)
- [Dashboard Features](#dashboard-features)
- [State Management](#state-management)
- [Styling](#styling)
- [Type Definitions](#type-definitions)
- [Deployment](#deployment)
- [Key Libraries](#key-libraries)

---

## Architecture Overview

```text
┌─────────────────────────────────────────────────────────┐
│                    Next.js 16 App Router                 │
├─────────────────────────────────────────────────────────┤
│                                                         │
│   (full-width-pages)/        (admin)/                   │
│   ┌───────────────┐         ┌──────────────────────┐    │
│   │ /signin       │         │ AuthGuard            │    │
│   │ /signup       │         │   ┌──────────────┐   │    │
│   │ /error-404    │         │   │ AppSidebar   │   │    │
│   └───────────────┘         │   │ AppHeader    │   │    │
│                             │   │ ┌──────────┐ │   │    │
│                             │   │ │  Page    │ │   │    │
│                             │   │ │ Content  │ │   │    │
│                             │   │ └──────────┘ │   │    │
│                             │   └──────────────┘   │    │
│                             └──────────────────────┘    │
│                                                         │
│   api/auth/[...nextauth]    ← NextAuth API route        │
│                                                         │
├─────────────────────────────────────────────────────────┤
│                Provider Stack                            │
│  QueryClientProvider → SessionProvider → ThemeProvider   │
│    → Toaster → SidebarProvider → {children}             │
├─────────────────────────────────────────────────────────┤
│                                                         │
│   lib/api.ts (ApiClient)  →  Mock API routes           │
│   hooks/useApi.ts         →  `/api/mock` (internal)    │
│                                                         │
└─────────────────────────────────────────────────────────┘
```

---

## Directory Structure

```text
src/
├── app/
│   ├── globals.css                       # Tailwind CSS global styles
│   ├── layout.tsx                        # Root layout (Outfit font, providers)
│   ├── not-found.tsx                     # 404 page
│   │
│   ├── (admin)/                          # 🔒 Protected admin area
│   │   ├── layout.tsx                    # Admin shell (AuthGuard + Sidebar + Header)
│   │   ├── page.tsx                      # Dashboard (KPI metrics, charts)
│   │   └── (others-pages)/
│   │       ├── admin-users/page.tsx      # Admin user management
│   │       ├── users/page.tsx            # Regular user management
│   │       ├── offers/page.tsx           # Offer listing
│   │       ├── offers/[id]/page.tsx      # Offer detail/edit
│   │       ├── offers/pending/[id]/page.tsx # Pending offer review (full page)
│   │       ├── withdraw/page.tsx         # Withdrawal requests
│   │       ├── withdraw/[id]/page.tsx    # Withdrawal detail/approval
│   │       ├── conversion/page.tsx       # Conversion tracking
│   │       ├── banner/page.tsx           # Banner management
│   │       ├── category/page.tsx         # Category management
│   │       ├── coupon/page.tsx           # Coupon management
│   │       ├── fee/page.tsx              # Fee rate settings
│   │       ├── profile/page.tsx          # Admin profile
│   │       └── calendar/page.tsx         # Calendar view
│   │
│   ├── (full-width-pages)/               # 🔓 Public pages (no sidebar)
│   │   ├── layout.tsx                    # Minimal layout
│   │   ├── (auth)/
│   │   │   ├── signin/page.tsx           # Login page
│   │   │   └── signup/page.tsx           # Registration page
│   │   └── (error-pages)/
│   │       └── error-404/page.tsx        # Error page
│   │
│   └── api/
│       └── auth/[...nextauth]/route.ts   # NextAuth API handler
│
├── components/
│   ├── admin/
│   │   └── AdminUsersTable.tsx           # Admin user CRUD table
│   ├── auth/
│   │   ├── AuthGuard.tsx                 # Auth protection wrapper
│   │   ├── SignInForm.tsx                # Login form
│   │   └── SignUpForm.tsx                # Registration form
│   ├── banner/                           # Banner management components
│   ├── category/                         # Category management components
│   ├── charts/
│   │   ├── bar/                          # Bar chart components
│   │   └── line/                         # Line chart components
│   ├── common/
│   │   ├── PageBreadCrumb.tsx            # Breadcrumb navigation
│   │   ├── SearchTable.tsx               # Table search input
│   │   ├── Card.tsx                      # Generic card
│   │   ├── ComponentCard.tsx             # Component showcase wrapper
│   │   └── ThemeToggleButton.tsx         # Light/dark mode toggle
│   ├── conversion/
│   │   └── ConversionTable.tsx           # Conversion tracking table
│   ├── coupon/                           # Coupon CRUD components
│   ├── ecommerce/
│   │   ├── ExecutiveSummary.tsx           # Dashboard KPI summary
│   │   ├── DashboardInsightsAnalytics.tsx # Insight analytics panels
│   │   ├── StatisticsChart.tsx            # Statistics visualization (ApexCharts)
│   │   └── RecentActivity.tsx             # Latest activity feed
│   ├── fee/
│   │   └── FeeForm.tsx                   # Fee rate settings form
│   ├── form/
│   │   ├── Form.tsx, Label.tsx           # Form primitives
│   │   ├── Input/                        # Input components
│   │   ├── Select.tsx, MultiSelect.tsx   # Select components
│   │   ├── Switch/                       # Toggle switches
│   │   └── date-picker.tsx               # Flatpickr date picker
│   ├── header/
│   │   ├── NotificationDropdown.tsx      # Notification bell
│   │   └── UserDropdown.tsx              # User menu (profile, logout)
│   ├── offer/
│   │   ├── OffersTable.tsx               # Offer listing with search
│   │   ├── Detail.tsx                    # Offer detail view
│   │   └── FormOffer.tsx                 # Offer edit form
│   ├── providers/
│   │   └── ClientProviders.tsx           # Provider composition
│   ├── tables/
│   │   ├── BasicTableOne.tsx             # Generic table
│   │   └── Pagination.tsx                # Pagination controls
│   ├── ui/
│   │   ├── alert/, badge/, button/       # UI primitives
│   │   ├── dropdown/, modal/             # Interactive components
│   │   ├── table/                        # Table components
│   │   └── avatar/, images/, video/      # Media components
│   ├── user/
│   │   ├── UsersTable.tsx                # User listing table
│   │   ├── FormUpdate.tsx                # User edit form
│   │   └── ViewMyCashback.tsx            # User cashback details
│   └── withdraw/
│       ├── WithdrawTable.tsx             # Withdrawal requests table
│       ├── WithdrawDetail.tsx            # Approval/rejection view
│       └── ModalWithdraw.tsx             # Withdrawal modal
│
├── context/
│   ├── SidebarContext.tsx                # Sidebar expand/collapse state
│   └── ThemeContext.tsx                  # Light/dark theme state
│
├── hooks/
│   ├── useApi.ts                        # API client hook (CRUD methods)
│   ├── useGoBack.ts                     # Navigation back helper
│   └── useModal.ts                      # Modal open/close state
│
├── layout/
│   ├── AppSidebar.tsx                   # Sidebar navigation
│   └── AppHeader.tsx                    # Top header bar
│
├── lib/
│   ├── api.ts                           # ApiClient singleton (Axios)
│   └── query/
│       └── queryClient.ts              # TanStack Query config
│
├── types/
│   ├── api.ts                           # API request/response types
│   └── user.ts                          # User-related types
│
└── utils/                               # Utility functions
```

---

## Getting Started

### Prerequisites

- Node.js 26
- npm 12.0.1 (managed from the monorepo root)

### Install & Run

```bash
npm install
npm run setup:local   # creates .env.local once (see .env.example)

# Development (default port 3000 — must match NEXTAUTH_URL in .env.local)
npm run dev

# Alternative port
npm run dev:3001      # then set NEXTAUTH_URL=http://localhost:3001 in .env.local

# Production build
npm run build
npm start
```

---

## Environment Variables

Run `npm run setup:local` to create `.env.local` with a generated `NEXTAUTH_SECRET`, or copy `.env.example` manually.

This build is **internal-only** and uses **mock data only**. The app always calls `/api/mock`; no real backend or `NEXT_PUBLIC_API_URL` is used.

```bash
# ─── Required ───
NEXTAUTH_SECRET=<random-secret-string>          # NextAuth encryption key (auto-filled by setup:local)
NEXTAUTH_URL=http://localhost:3000              # Must match dev server URL (port)
NODE_ENV=development
NEXT_TELEMETRY_DISABLED=1
```

---

## Authentication

### NextAuth Configuration

```text
Provider:   Credentials (email + password)
Strategy:   JWT (no database sessions)
Max Age:    7 days (idle window; rolls forward on activity, updateAge 1h)
Login API:  POST /admin/login → { _id, username, email, token }
```

### Auth Flow

```text
┌──────────────┐    email/password    ┌────────────────┐
│  SignInForm   │ ──────────────────→  │  NextAuth API   │
│  /signin     │                      │  /api/auth/...  │
└──────────────┘                      └────────┬───────┘
                                               │
                        POST /admin/login      │
                                               ▼
                                      ┌────────────────┐
                                      │  GoGoCash API  │
                                      │  (Backend)     │
                                      └────────┬───────┘
                                               │
                        { token, user data }   │
                                               ▼
                                      ┌────────────────┐
                                      │  JWT Session   │
                                      │  (7d idle exp) │
                                      └────────┬───────┘
                                               │
          accessToken stored in session        │
                                               ▼
                                      ┌────────────────┐
                                      │  AuthGuard     │
                                      │  (protects     │
                                      │   all /admin)  │
                                      └────────────────┘
```

### AuthGuard Component

Wraps all admin routes in `(admin)/layout.tsx`:

- Checks `useSession()` status
- Redirects unauthenticated users to `/signin`
- Shows loading spinner during session check
- Prevents page render until authenticated

### Session Shape

```typescript
interface Session {
  expires: string;
  accessToken?: string; // JWT from GoGoCash API
}
```

---

## Routes & Pages

### Protected Admin Routes (`/`)

| Path                              | Component                                                | Description                                                                                                                                                                         |
| --------------------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                               | `EcommerceMetrics` + Charts                              | Dashboard with KPIs, sales charts, demographics                                                                                                                                     |
| `/admin-users`                    | `AdminUsersTable`                                        | Manage admin user accounts (CRUD)                                                                                                                                                   |
| `/users`                          | `UsersTable`                                             | View & manage regular users                                                                                                                                                         |
| `/brands`                         | `OffersTable`                                            | Browse & manage merchant brands                                                                                                                                                     |
| `/brands/create-brand`            | `CreateBrandForm`                                        | Create brand from affiliate tracking + app tracking link                                                                                                                            |
| `/brands?tab=top-brands`          | `TopBrandManagementPanel`                                | Homepage top-brand order (mock API)                                                                                                                                                 |
| `/brands/[id]`                    | `Detail` + `FormOffer`                                   | Individual brand detail & editing                                                                                                                                                   |
| `/brands/pending/[id]`            | `PendingOfferReviewRouteClient`                          | Full-page review for merchant-submitted (pending) brands                                                                                                                            |
| `/withdraw`                       | `WithdrawTable`                                          | View withdrawal requests                                                                                                                                                            |
| `/withdraw/[id]`                  | `WithdrawDetail`                                         | Tabbed user/withdrawal detail (User Info, Benefits & Scoring, Conversions, Finance, Login Tracking, Delete user data) — approve/reject withdrawals plus the Cashback Wallet section |
| `/conversion`                     | `ConversionTable`                                        | Track affiliate conversions                                                                                                                                                         |
| `/banner`                         | `BannerTable` ×2                                         | Main homepage carousel + small-banner strip (separate mock APIs)                                                                                                                    |
| `/banner/all-brand-page?target=…` | `SpecificPageBannerManager` + `BannerTable`              | Separate three-slide carousels for All Brands, All Shops, and Product Discovery; `target` keeps the selected page shareable                                                         |
| `/banner/modal-popups`            | `AppOpenPopupSettingsForm`                               | App-open modal popups — loads/saves `/admin/app-open-popups`, uploads artwork to `/admin/app-open-popups/media`                                                                     |
| `/banner/popup-history`           | `AppOpenPopupStatusTable` + `BannerInactiveSlotsSection` | Live popup status (showing now / scheduled / ended / disabled) — the API stores the current set only, so there are no past snapshots                                                |
| `/category`                       | Category components                                      | Brand category management                                                                                                                                                           |
| `/coupon`                         | Coupon components                                        | Coupon code management                                                                                                                                                              |
| `/fee`                            | `FeeForm`                                                | System fee rate configuration                                                                                                                                                       |
| `/profile`                        | Profile page                                             | Admin profile settings                                                                                                                                                              |
| `/calendar`                       | FullCalendar                                             | Calendar view                                                                                                                                                                       |

### Public Routes

| Path         | Component    | Description        |
| ------------ | ------------ | ------------------ |
| `/signin`    | `SignInForm` | Admin login        |
| `/signup`    | `SignUpForm` | Admin registration |
| `/error-404` | Error page   | Not found          |

---

## Provider Hierarchy

```tsx
// src/components/providers/ClientProviders.tsx

<QueryClientProvider client={queryClient}>
  {" "}
  // TanStack React Query
  <SessionProvider>
    {" "}
    // NextAuth session
    <ThemeProvider>
      {" "}
      // Light/dark mode
      <Toaster /> // react-hot-toast notifications
      <SidebarProvider>
        {" "}
        // Sidebar expand/collapse
        {children} // App content
      </SidebarProvider>
    </ThemeProvider>
  </SessionProvider>
</QueryClientProvider>
```

---

## API Integration

### ApiClient Singleton (`src/lib/api.ts`)

`src/lib/api.ts` is a small barrel that creates the `apiClient` singleton. The methods live in per-domain files under `src/lib/api/client/` (`core.ts` holds base URL resolution and `request`; `offers.ts`, `brands.ts`, `withdraws.ts` and so on hold the endpoints).

Base URL: **`/api/mock`** only (internal build; all data is mock).

All requests include `Authorization: Bearer {token}` from the NextAuth session.

### Available API Methods (via `useApi` hook)

```typescript
// src/hooks/useApi.ts

const api = useApi();

// ─── Auth ───
api.login(email, password)         // POST /admin/login
api.register(data)                 // POST /admin/register
api.getProfile()                   // GET /auth/profile
api.updateProfile(data)            // PUT /user/profile

// ─── Admin Users ───
api.getAdminUsers(query?)          // GET /admin?limit=12&page=1&search=
api.createAdminUser(data)          // POST /admin
api.updateAdminUser(id, data)      // PUT /admin/:id
api.deleteAdminUser(id)            // DELETE /admin/:id

// ─── Regular Users ───
api.getUsers(query?)               // GET /user?limit=12&page=1&search=
api.createUser(data)               // POST /user
api.updateUser(id, data)           // PUT /user/:id
api.deleteUser(id)                 // DELETE /user/:id

// ─── Offers ───
api.getOffers(query?)              // GET /offer/admin?search=&limit=&page=
api.createOffer(data)              // POST /offer
api.updateOffer(id, data)          // PUT /offer/:id
api.deleteOffer(id)                // DELETE /offer/:id
api.updateListOffer(token)         // Sync offers from Involve Asia

// ─── Withdrawals & Conversions ───
api.getWithdraws(query, token)     // GET /admin/withdraw-all?limit=&page=
api.getConversion(query, token)    // GET /admin/conversion-all?limit=&page=

// ─── Fee Settings ───
api.getFee(token)                  // GET /admin/get-fee-rate
api.updateFee(form, token)         // PATCH /admin/update-fee-rate/:id

// ─── State ───
api.loading                        // boolean
api.error                          // string | null
api.clearError()
```

### TanStack Query Configuration

```typescript
// src/lib/query/queryClient.ts

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      refetchOnMount: false,
      refetchOnReconnect: false,
      staleTime: 0,
    },
  },
});
```

---

## Component Library

### Table Components

All management pages follow a consistent pattern:

```text
┌──────────────────────────────────────────┐
│  PageBreadCrumb (navigation trail)       │
├──────────────────────────────────────────┤
│  SearchTable (search input + actions)    │
├──────────────────────────────────────────┤
│  DataTable/BasicTableOne                 │
│  ┌─────┬──────────┬──────────┬────────┐  │
│  │ #   │ Name     │ Status   │ Action │  │
│  ├─────┼──────────┼──────────┼────────┤  │
│  │ 1   │ ...      │ ...      │ ✏️ 🗑️ │  │
│  │ 2   │ ...      │ ...      │ ✏️ 🗑️ │  │
│  └─────┴──────────┴──────────┴────────┘  │
├──────────────────────────────────────────┤
│  Pagination (prev/next, page numbers)    │
└──────────────────────────────────────────┘
```

### Form Components

| Component     | File                   | Description                |
| ------------- | ---------------------- | -------------------------- |
| `Input`       | `form/Input/`          | Text, number, email inputs |
| `Select`      | `form/Select.tsx`      | Single select dropdown     |
| `MultiSelect` | `form/MultiSelect.tsx` | Multi-select with tags     |
| `Switch`      | `form/Switch/`         | Toggle switches            |
| `DatePicker`  | `form/date-picker.tsx` | Flatpickr date input       |
| `Label`       | `form/Label.tsx`       | Form field labels          |

### UI Components

| Component  | Path           | Description                        |
| ---------- | -------------- | ---------------------------------- |
| `Alert`    | `ui/alert/`    | Info/success/warning/error banners |
| `Badge`    | `ui/badge/`    | Status badges with variants        |
| `Button`   | `ui/button/`   | Primary/secondary/ghost buttons    |
| `Dropdown` | `ui/dropdown/` | Dropdown menus                     |
| `Modal`    | `ui/modal/`    | Dialog overlays                    |
| `Table`    | `ui/table/`    | Styled table components            |

---

## Dashboard Features

The main dashboard (`/`) displays:

```text
┌──────────────────────────────────────────────────┐
│              EcommerceMetrics                      │
│  ┌──────┐ ┌──────┐ ┌──────┐ ┌──────┐            │
│  │Users │ │Sales │ │Orders│ │Growth│             │
│  │ 1.2K │ │ $24K │ │ 580  │ │ +12% │            │
│  └──────┘ └──────┘ └──────┘ └──────┘            │
├──────────────────────────────────────────────────┤
│                                                   │
│  ┌─────────────────────┐ ┌──────────────────────┐│
│  │ MonthlySalesChart   │ │ StatisticsChart      ││
│  │ (ApexCharts Line)   │ │ (ApexCharts Bar)     ││
│  └─────────────────────┘ └──────────────────────┘│
│                                                   │
│  ┌─────────────────────┐ ┌──────────────────────┐│
│  │ MonthlyTarget       │ │ DemographicCard      ││
│  │ (Progress ring)     │ │ (User breakdown)     ││
│  └─────────────────────┘ └──────────────────────┘│
│                                                   │
│  ┌─────────────────────┐ ┌──────────────────────┐│
│  │ RecentOrders        │ │ CountryMap           ││
│  │ (Latest activity)   │ │ (jvectormap world)   ││
│  └─────────────────────┘ └──────────────────────┘│
└──────────────────────────────────────────────────┘
```

---

## State Management

### React Context

- **`SidebarContext`** (`context/SidebarContext.tsx`):
  `isExpanded`, `isMobileOpen`, `isHovered`, `activeItem`, `openSubmenu`
- **`ThemeContext`** (`context/ThemeContext.tsx`):
  `theme` ("light" / "dark"), persisted to `localStorage`

### TanStack React Query

Used for server state caching. Configured with no auto-refetching to give admin users full control
over data freshness.

### NextAuth Session

JWT-based session with `accessToken` for API authorization. 7-day idle expiry (rolls forward on activity; `updateAge` 1h).

---

## Styling

### Tailwind CSS 4 + Dark Mode

- **PostCSS plugin**: `@tailwindcss/postcss`
- **Dark mode**: Class-based (`dark:` prefix), toggled via `ThemeContext`
- **Auto-sort**: Prettier plugin `prettier-plugin-tailwindcss`

### Material-UI 9

- `@mui/material` for DataGrid and complex components
- `@emotion/react` + `@emotion/styled` for CSS-in-JS

### Path Aliases

```json
// tsconfig.json
{ "@/*": "./src/*" }
```

---

## Type Definitions

### Key Types (`src/types/api.ts`)

```typescript
// Auth
interface LoginRequest { email: string; password: string }
interface LoginResponse { _id, username, email, token, createdAt, updatedAt }

// Admin Users
interface DataAdminUsers { _id, username, password, email, createdAt, updatedAt }
interface AdminUsersResponse { data: DataAdminUsers[], pagination: Pagination }

// Regular Users
interface RegularUser {
  _id, address, email, username, mobile?, id_firebase, id_crossmint,
  id_twitter, country?, gender?, birthdate?, createdAt, updatedAt
}

// Offers
interface Offer {
  _id, offer_id, offer_name, categories, countries, currency,
  logo, logo_desktop, logo_mobile, banner, tracking_link, ...
}

// Withdrawals
interface DataWithdrawsList {
  user_id, amount_total, amount_net, percent_fee, status,
  method, tx_hash, conversion_id[], slip_file, ...
}

// Conversions
interface DataConversion {
  conversion_id, offer_id, aff_sub1, conversion_status,
  currency, sale_amount, payout, user, ...
}

// Fee Settings
interface ResponseFee {
  _id, system, minimum_withdraw_thb, minimum_withdraw_usd,
  fee_withdraw_thb, fee_withdraw_usd
}

// Pagination
interface Pagination { page, limit, total, totalPages }
```

---

## Deployment

Railway is the configured web-panel host (`railway.json` and the monorepo
[environment matrix](../../docs/railway-env-matrix.md)). The legacy deployment
guides below are reference material. The `packages/admin-mcp` Cloudflare Worker
is a separate operator service; it does not host this dashboard.

### Cloudflare preview: source spike and runtime gate

The admin builds for Cloudflare Workers with OpenNext **1.20.7** and Wrangler
**4.146.0**. Both are pinned exactly and installed under the repository's normal
npm policy (`min-release-age=7`, no exception). Next stays **16.3.8**. The
adapter also moves nine shared AWS SDK/Smithy versions that `apps/api` uses; the
API media and storage specs pass with them. `wrangler.preview.jsonc` is the
preview Worker:

- no route
- `workers_dev` and `preview_urls` off
- no server inputs in the file
- `nodejs_compat` and `enable_request_signal`, so the BFF's cancellation (#3416)
  works

`open-next.config.ts` keeps no persistent caches, because every admin page and
the BFF are dynamic. Build it with `npm run cloudflare:build -w gogocash-admin`.

**Local runtime evidence (2026-10-09).** The build ran under `wrangler dev`
(Workers runtime plus the static-assets layer, synthetic upstream and values
only) with a real Chromium. It passed **21 of 23** acceptance cases, including:

- NextAuth credentials, secure encrypted cookies, CSRF, RBAC, logout and
  revocation
- 24 concurrent requests from two sessions
- 11 MiB and 32 MiB multipart uploads, and 413 above the cap
- the BFF cookie and private-cache policy
- browser sign-in with assets
- cancellation of an upstream that is still streaming when the browser
  disconnects

The two failures are idle disconnects: the browser leaves while the upstream
has not answered yet, or has gone quiet. Local `workerd` does not detect a
client that disconnects on an idle connection, even for a bare Worker with no
app code, so these two cases need a deployed preview to prove.

No deployed preview URL, hosting or identity change exists. Railway remains the
current host and rollback path. The approved program's
[frontend track](../../docs/migration/approved-program.md#f-frontend-track-parallel)
requires runtime proof before an OpenNext move.

Run the small offline checks from the monorepo root (Node >=24, no install):

```bash
npm run test:cloudflare-preview -w gogocash-admin
npm run cloudflare:preview:check -w gogocash-admin
```

The first command also runs in the ci.yml admin job and in pre-push. The second
exits **2** by design while the node-proxy check is pending, so it stays manual.

The source preflight prints a structured report and deliberately exits **2**
when blocked or unverified (**1** on inspection failure). It reads specified
source files only, never environment files or credentials. The synthetic tests
exercise existing pure BFF/session helpers with injected fetch functions, no
network or servers, and no large upload allocation. Passing these checks proves
those Node helper behaviors only; it does not prove workerd or browser behavior.

| Surface             | Finding and required proof                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework/runtime   | Next **16.3.8**, React **19.2.8**, next-auth **4.24.15** and TypeScript **7.0.2**. Next 16.3.8 meets OpenNext **1.20.7**'s Next 16 peer floor (>=16.3.6). The adapter's **Node middleware bundler is experimental and maintainer-unsupported**. Preserve Node `src/proxy.ts`, authentication, recovery allowlist, callback query, legacy redirects and RBAC until deployed workerd proof passes. See the [candidate peer range](https://github.com/opennextjs/opennextjs-cloudflare/blob/%40opennextjs/cloudflare%401.20.7/packages/cloudflare/package.json), [experimental bundler](https://github.com/opennextjs/opennextjs-cloudflare/blob/%40opennextjs/cloudflare%401.20.7/packages/cloudflare/src/cli/build/open-next/bundle-node-middleware.ts) and [Next Proxy runtime](https://nextjs.org/docs/app/api-reference/file-conventions/proxy#runtime). |
| Toolchain/SSR       | OpenNext **1.20.7** and Wrangler **4.146.0** are pinned in `apps/admin`. The build bundles the Node Proxy and passes TypeScript checking, and it fetches Google Fonts at build time. Preserve App Router and dynamic auth/BFF handlers; Firebase static export removes required server behavior. A Node dev server is insufficient runtime evidence.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Auth/cookies        | Keep NextAuth credentials/JWT, the shared server secret resolver, server-only backend bearer, role/scope claims, API-side permissions, expiry and logout revocation. Use distinct preview-only session material and the exact preview origin. Prove HttpOnly/Secure/SameSite and host/path scope, CSRF, large/chunked session cookies, both remember windows, logout and revoked/expired tokens on workerd. Never enable `ALLOW_MOCK_ADMIN_PASSWORD` on a hosted preview: its explicit opt-in currently overrides a real API URL.                                                                                                                                                                                                                                                                                                                          |
| Access/identity     | Retain staff Access protection outside NextAuth on every preview path, including assets and API routes. Test missing/invalid/wrong-audience Access identity and customer-versus-admin isolation. Keep `workers_dev` and `preview_urls` false, no PR preview URLs and no Workers Builds. Access alone does not replace application RBAC. No existing Access audience, cookie domain or backend origin allowlist changes are authorized here.                                                                                                                                                                                                                                                                                                                                                                                                                |
| Backend routing     | Railway's private API hostname is unreachable from Workers. **Preview D2 (approved 2026-10-10):** on Workers, sign-in and the BFF use one service binding: `ADMIN_API_UPSTREAM` to the gateway (D2 phase 2) or the `ADMIN_SYNTHETIC_API` fallback. They fail closed (503) without one, or with `API_URL` also set. URL upstreams and the in-process mock password are never used there, so `NEXT_PUBLIC_API_URL` is only the browser's BFF-mode signal. Since D2 phase 2 the gateway's `AdminUpstream` rebuilds the staff-IP/edge headers for rate limits and audit; validating Access identity on this path is a later, separate review (the BFF strips `cf-*`, browser Cookie and Authorization). Never forward browser service-auth credentials. Keep the direct-browser session prototype disabled and preserve the backend refresh Origin gate.       |
| Assets/cache        | Serve the adapter's generated assets; test static chunks, SVGs, fonts, redirects and base path. Cache immutable `/_next/static/*` only. Prove two sessions cannot share cached HTML, RSC, auth, BFF or admin data; verify cookie-bearing responses and API errors are not cached. Decide whether persistent ISR storage is needed after inspecting the build. Do not add an R2/KV/DO binding merely to make a sample configuration match. Next Images needs a reviewed Images binding or loader, preserving the existing source allowlist; see [image guidance](https://opennext.js.org/cloudflare/howtos/image).                                                                                                                                                                                                                                          |
| Uploads             | Preserve multipart boundaries and the **32 MiB total BFF body ceiling**. The route buffers with `arrayBuffer`; demonstrate exact bytes, a successful near-limit multipart request, 413 above the ceiling and on truncation, and peak memory/concurrency inside a **128 MB isolate**. Local workerd proved single-request multipart round trips at 11 MiB and exactly 32 MiB, with matching byte counts/digests, 413 above the cap, and no upstream forwarding of a disconnected partial body. Upload concurrency and the deployed isolate memory budget remain unverified. Storage remains backend-owned, with synthetic-only media and no production bucket or credentials.                                                                                                                                                                               |
| Environment/release | `NEXT_PUBLIC_*` values are build-time inputs; `API_URL`, `NEXTAUTH_URL` and the session secret are server inputs. Never reuse a production build or production session secret. Preserve the env manifest's lane/revision proof and feature-flag defaults. Mock in-memory fixtures are process-local UI fixtures, not persistent backend-contract or data-provenance evidence. Keep `BUILD_FOR_FIREBASE` and `NEXT_PUBLIC_FIREBASE_STATIC` off.                                                                                                                                                                                                                                                                                                                                                                                                             |

#### Synthetic upstream (preview D2)

`synthetic-api/` is a second Worker, `gogocash-admin-synthetic-api-preview`, and the admin's fallback upstream: it is reachable only through a service binding named `ADMIN_SYNTHETIC_API`, which the committed `wrangler.preview.jsonc` no longer declares (D2 phase 2, below). It has no route and no `workers_dev`, and it makes no outbound call. It answers the NestJS paths from the same fixtures as `/api/mock` (`handleMockApiRequest`):

- **Sign-in:** checks the `SYNTHETIC_ADMIN_PASSWORD` secret (at least 16 characters) for a fixture admin's email. When the secret is unset, every sign-in is refused. The mock's fixed password is never accepted.
- **Other paths:** need the bearer that sign-in returned, except the BFF's public recovery paths. The caller's role comes from that admin, so the fixtures' RBAC checks still apply.
- **Paths the fixtures don't model:** BFF sign-out, the recovery paths and the caller's own profile answer as the real API does.
- **Closed on Workers:** the in-process `/api/mock` route answers 404, and the API client refuses to build a server-side URL. A sign-in that fails because the binding is missing or `API_URL` is set logs the cause.
- **State:** fixture writes last only as long as the isolate. This is synthetic UI evidence, not backend-contract evidence.

To use it again, put the `ADMIN_SYNTHETIC_API` binding back and upload this Worker before the admin, because a service binding's target must exist.

Run both on the local Workers runtime in two terminals. Keep each env file outside the repository with mode 600; `.dev.vars` is gitignored too.

```bash
cd apps/admin/synthetic-api
npx wrangler dev --config wrangler.preview.jsonc --port 8797 --env-file <file with SYNTHETIC_ADMIN_PASSWORD>
```

```bash
cd apps/admin
NEXT_PUBLIC_API_URL=https://api-preview.gogocash.co npm run cloudflare:build
npx wrangler dev --config wrangler.preview.jsonc --port 8796 --env-file <file with NEXTAUTH_URL and NEXTAUTH_SECRET>
```

Local evidence (2026-10-10, local workerd):

- The binding showed `[connected]`.
- Sign-in with the secret set a session carrying the fixture admin's role. The mock password and a wrong password were refused.
- The BFF's `/admin/dashboard/stats` answered from the fixtures with `private, no-store`. Without a session, the BFF answered 401 itself.
- The dashboard rendered in a browser, signed in through the binding.

#### Real upstream (preview D2 phase 2, switched on 2026-10-10)

The admin can reach the real preview API through the gateway Worker instead of the synthetic one. The admin Worker calls the gateway's `AdminUpstream` RPC entrypoint over a service binding (`ADMIN_API_UPSTREAM`), so the public route cannot call it. The gateway then calls the API origin at `ORIGIN_BASE` over HTTPS, like any API client; that leg crosses the internet. The admin passes the staff member's IP from its own `cf-connecting-ip`. The gateway pins that IP into `x-real-ip` and `x-forwarded-for` for the API's rate limits and audit, and refuses (503) without one. It also strips `cookie`, every `cf-*` header and every `x-middleware-*` header itself, and sends no `cf-connecting-ip`.

The RPC call carries no AbortSignal: workerd cannot serialize one into an RPC call. So in this mode, a staff member closing the page does not cancel the origin call.

Exactly one binding is allowed. Both at once, or `API_URL` next to either, fails closed.

Local proof (2026-10-10, workerd, a hand-written caller bound with `entrypoint: "AdminUpstream"`, not the OpenNext build, which is why the AbortSignal failure the security review found did not show):

- The binding connected, and the request reached the origin with its body and server bearer intact.
- A spoofed `x-forwarded-for` was replaced by the pinned IP.
- An IP list was refused with 503.

Switched on 2026-10-10 at the founder's request: `wrangler.preview.jsonc` binds `ADMIN_API_UPSTREAM` to the gateway's `AdminUpstream` entrypoint.

Step 4 evidence (2026-10-10): six failed `/admin/login` calls for a made-up email went through the gateway on the preview API host. The sixth got 429, and the guard logged `rate-limit hit /admin/login::<the caller's own public IPv4> (5/5) bucket=client`, not a Cloudflare address. The admin path pins the same IP into `x-real-ip` and `x-forwarded-for` and sends no `cf-connecting-ip`.

To return to fixture data, put the `ADMIN_SYNTHETIC_API` binding back in `wrangler.preview.jsonc` and upload the admin again.

The switch-on steps, for the record:

1. In `wrangler.preview.jsonc`, replace the `services` entry with `{ "binding": "ADMIN_API_UPSTREAM", "service": "gogocash-gateway-preview", "entrypoint": "AdminUpstream" }`.
2. Upload the gateway, then the admin.
3. On the Access-protected test host, sign in with a staff account and load a data page through the OpenNext build (not a hand-written caller).
4. Prove which IP the API's rate limit keys on. Railway's request log shows the TCP peer, not the header the guard reads, so it cannot prove this. Instead, fail `/admin/login` N+1 times from one staff IP and read the guard's `rate-limit hit <route>::<key>` log. The key must be the staff IP, not a Cloudflare egress address such as `2a06:98c0:3600::103`. If Cloudflare sets `cf-connecting-ip` on the gateway's subrequest, the API must prefer the gateway-pinned value. That change goes behind an off-by-default switch and needs its own security review (see the gateway README's open item).
5. Cut over the preview admin host, then retire the Railway admin service (Amendment A1.18).

Known limit: the API's BFF sign-out checks the request's Origin against the admin origins. Test sign-out on the real preview admin host, not the test host.

#### Local evidence and remaining acceptance

- The 102 targeted auth/BFF/upstream/RBAC tests and the 10 source helper
  tests pass. The helper tests include the preview Worker config guardrails.
  Admin lint, TypeScript and the OpenNext build pass.
- The API media and storage specs (10 suites, 176 tests) pass with the AWS
  SDK/Smithy versions the adapter brings.
- **Client cancellation (diagnosed 2026-10-09, local workerd `2026-10-06`):**
  - When workerd detects the disconnect, the full chain works: an upstream
    that keeps streaming is cancelled through workerd, OpenNext, Next's route
    `request.signal` and the BFF fetch.
  - Local `workerd serve` does not notice a client that disconnects while the
    connection is idle (before response headers, or a stream that has gone
    quiet). A bare Worker that passes `request.signal` straight to `fetch`
    behaves the same way, with no OpenNext or Next code involved.
  - The two original disconnect cases use an upstream that stays silent for
    3 s, so on raw workerd they cannot pass, whatever the app code does.
  - Whether the Cloudflare edge cancels an idle disconnected request needs a
    deployed preview; that proof is part of the separate deployment approval.
  - No adapter or runtime change is needed for the BFF fix.
- **Still unverified:** custom roles across pages and backend calls,
  large/chunked session cookies, backend token lifetime windows, cold
  authenticated module-loading
  races, Images behavior, feature smoke tests, parallel upload memory in the
  deployed isolate, staff Access identity, trusted upstream transport and
  rollback receipts. No live data or hosting APIs were used for acceptance.
- `wrangler.preview.jsonc` and `open-next.config.ts` are in the repository. No
  deployment, upload or remote cache population has been run.
- Keep auth/Proxy/RBAC source intact until a reviewed fix and equivalent runtime
  behavior pass. Do not use the automatic `migrate` command or copy environment
  files or credentials. Record status/byte counts and PASS/FAIL evidence without
  bearer, cookie or password values.

#### Deployment dependencies and approval boundary

After the local runtime gate passes, request explicit authorization for **one
admin web-panel preview Worker**, its exact existing preview origin and
synthetic backend target. Preview deployment still needs verified data
provenance, the reviewed upstream transport and trusted-IP contract, a tested
asset/image/cache configuration, preview-only session material, existing staff
Access coverage, negative identity tests and a reviewed rollback receipt.

The [P0 credential gate](../../docs/migration/approved-program.md#p0-hard-gate)
requires evidence that H0 step 3 is complete before **any new Cloudflare
credential**. A future Depot deployment identity must be scoped to the specified
preview Worker, with routes/DNS human-held. Provisioning a secret, binding,
service-auth identity, route, Access policy or deployment is a separate action
requiring approval; none was created or read here. Depot is the approved delivery
lane; no workflow was edited or dispatched. PR/commit/push, production hosting,
DNS changes and production-derived data remain outside this initial task.

#### Rollback

There is nothing deployed to roll back. Discard only this isolated preparation
if it is rejected. Keep Railway configuration and unrelated work intact.

For a later approved preview move, capture the current preview origin mapping,
Railway revision/image, build manifest, Access policy and environment names
before changing a route. Keep the Railway preview available. If auth/RBAC,
upstream identity, upload memory, cache isolation or asset acceptance fails,
the authorized operator restores **only the preview** origin mapping to that
Railway revision, verifies sign-in/401/403 and a synthetic upload, and withdraws
the failed Worker version. Preserve production and backend state. Cookie/secret
differences may require preview users to sign in again; never share production
session material to avoid that. Do not decommission Railway on spike evidence.

The repo also retains deployment references for Docker/Cloud Run, Firebase
(App Hosting or static export), and Vercel. See the dedicated legacy guides:

- [`DEPLOY_FIREBASE.md`](./DEPLOY_FIREBASE.md) — Firebase App Hosting (frontend + mock API) or static export.
- [`DEPLOY_VERCEL.md`](./DEPLOY_VERCEL.md) — Vercel deploy.
- [`DEPLOYMENT.md`](./DEPLOYMENT.md) — general Google Cloud notes.

### Docker → Cloud Run

The repo ships a multi-stage [`Dockerfile`](./Dockerfile) that builds the Next.js
**standalone** output. Key facts:

- **Build context is the monorepo root**, not `apps/admin` (the single root
  `package-lock.json` drives the npm workspace install):
  ```bash
  docker build -f apps/admin/Dockerfile -t gogocash-admin .
  # Pre-launch surfaces default VISIBLE; add these to hide them (only "0" hides):
  #   --build-arg NEXT_PUBLIC_ENABLE_CREDIT_SCORE=0 --build-arg NEXT_PUBLIC_ENABLE_GOGOPASS=0
  docker run -p 8080:8080 --env-file .env gogocash-admin
  ```
- Base image **`node:26.5.1-slim`**, digest-pinned; install via **`npm ci --legacy-peer-deps`**; build
  via `npm run build:standalone -w gogocash-admin`.
- Runs as non-root (`nextjs:nodejs`); entrypoint `node apps/admin/server.js`; listens on **port 8080**.
- Target image/region: `asia-southeast1-docker.pkg.dev/gogocash-staging/gogocash/gogocash-admin` (Cloud Run, asia-southeast1).
- `NEXT_PUBLIC_API_URL` is inlined at build time and defaults to the **staging API**
  (so the container talks to the real staging backend, not the in-process mock);
  override with `--build-arg NEXT_PUBLIC_API_URL=...`.

> **Note:** there is no admin-specific `cloudbuild.yaml` or `k8s/` directory in this
> app today (the only `cloudbuild.yaml` in the repo belongs to `apps/api`). Earlier
> versions of this README described Cloud Build, GKE, and `gcr.io`/`us-central1`
> flows that no longer match the repo.

### App Engine (`app.yaml`)

An [`app.yaml`](./app.yaml) is present:

- Runtime: **Node.js 26**
- Auto-scaling: 0–10 instances, CPU target 60%
- Resources: 1 CPU, 0.5 GB RAM

```bash
gcloud app deploy app.yaml
```

---

## Sidebar Navigation Structure

```text
Dashboard
├── Ecommerce (/)

Users Management
├── Users Admin (/admin-users)
└── Users (/users)

Brands Management
├── Create brand (/brands/create-brand)
├── Brands (/brands)
├── Commission Management (/brands?tab=commission)
├── Policy Management (/brands?tab=policy)
├── User tracking link (/brands?tab=deeplink)
└── Top brands (/brands?tab=top-brands)

Category Management
└── Category (/category)

Withdraw Management
└── Withdraw (/withdraw)

Conversion Management
└── Conversion (/conversion)

Banner Homepage
└── Banner (/banner)

Coupon
└── Coupon (/coupon)

Others
└── Fee rate (/fee)
```

---

## Key Libraries

| Library                 | Version | Purpose                            |
| ----------------------- | ------- | ---------------------------------- |
| `next`                  | 16.3.5  | React framework (App Router, SSR)  |
| `react`                 | 19.2.8  | UI library                         |
| `next-auth`             | 4.24.13 | Authentication (JWT + Credentials) |
| `@tanstack/react-query` | 5.103.1 | Server state management            |
| `axios`                 | 1.20.0  | HTTP client                        |
| `tailwindcss`           | 4.3.2   | Utility-first CSS                  |
| `@mui/material`         | 9.4.0   | Component library                  |
| `apexcharts`            | 7.1.0   | Interactive charts                 |
| `react-hot-toast`       | 2.6.1   | Toast notifications                |
| `flatpickr`             | 4.6.13  | Date/time picker                   |
| `libphonenumber-js`     | 1.13.13 | Phone number formatting            |
| `tailwind-merge`        | 3.7.0   | Merge Tailwind classes             |

---

## Developer Onboarding

1. **Start here**: Read [Authentication](#authentication) and [Routes & Pages](#routes--pages) to understand the app structure.
2. **Run locally**: `npm run dev` → open [http://localhost:3000](http://localhost:3000) → sign in with admin credentials.
3. **Key files to read first**:
   - `src/app/(admin)/layout.tsx` — Admin shell layout
   - `src/lib/api.ts` — API client barrel; endpoints in `src/lib/api/client/*.ts`
   - `src/hooks/useApi.ts` — React hook wrapping the API client
   - `src/components/auth/AuthGuard.tsx` — Route protection
4. **Adding a new management page**:
   - Create route: `src/app/(admin)/(others-pages)/your-page/page.tsx`
   - Create component: `src/components/your-feature/YourTable.tsx`
   - Add API methods to the matching `lib/api/client/*.ts` domain file and `hooks/useApi.ts`
   - Add sidebar entry in `layout/AppSidebarContent.tsx` (`navItems` / `othersItems`)
5. **Follow the pattern**: Every management page uses `SearchTable` + data table + `Pagination`.
