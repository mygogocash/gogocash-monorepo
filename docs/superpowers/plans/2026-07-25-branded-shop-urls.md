# Branded Brand URLs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every partner brand a human-readable, shareable URL — `https://app.gogocash.co/brand/agoda` — that unfurls in iMessage/LINE/Messenger as a card carrying the brand's **banner**, so a recipient sees which brand it is before tapping.

**Architecture:** The server half already exists: `GET /brand/resolve/:slug` (`apps/api/src/brand/brand.controller.ts:34`) resolves a `brand_slug` to the country-correct offer variant, and `brand_slug` is already unique-indexed. What is missing is the client route — the one that endpoint's own doc comment references (`/open/brand/:slug`) was never built. This plan adds `/brand/:slug` to the Expo Router app, repoints the admin-generated `app_deeplink` at a host and path that actually resolve, and serves Open Graph tags so a shared link renders a brand card. It does **not** change how tracking links are minted.

**Tech Stack:** Expo Router (file-based routing, `apps/app/app/`), Expo web output via Metro, NestJS 11 + Mongoose 9, Jest.

## Why this is a separate plan

This is a product/UX feature. It shares no code with `2026-07-25-tracking-link-attribution-hardening.md`, and folding it in would mean an R0 money-path security review could not merge until URL routing was also approved. One soft coupling is noted under Global Constraints.

## Decisions (settled with the product owner — do not re-litigate)

| Question | Decision |
|---|---|
| Partner URL shape | **`app.gogocash.co/brand/agoda`** — prefixed. The bare `app.gogocash.co/agoda` form is explicitly **not** required for launch. |
| Seller URL shape | **`/brand/shopee/alpha-mall-store`** — nested under the partner. Not built here; see Task 4. |
| What "shop slug" means | The **Shopee seller** (e.g. `Alpha Mall Store`), which is `involve_shops` — **not** `Brand.shop_slug`. See the taxonomy below. |

Consequences of the prefixed choice, both good:
- **No reserved-slug denylist is needed.** An earlier draft planned a bare root `[slug].tsx` catch-all plus a denylist of every root route. That whole task is deleted — and it had already proven fragile (its first draft missed `discover`, `shops`, and `withdraw`, because `(tabs)` is a route *group* that publishes children at the root).
- **No ObjectId-vs-slug ambiguity.** `/brand/:slug` only ever carries slugs, and `/shop/:id` keeps carrying Offer ids. An earlier draft merged both into one segment discriminated by "is it 24 hex chars", which would have made a brand slugged `deadbeefdeadbeefdeadbeef` permanently unreachable.

## Background: what is actually being asked for

The reference is ShopBack's `shopback.co.th/agoda?content_uid=<opaque>`. Two things about it matter:

1. **That URL is a brand landing page on ShopBack's own domain — it is not the affiliate tracking link.** The affiliate redirect happens after the visitor taps the CTA. So this feature is an *entry* URL and touches nothing about attribution.
2. **`content_uid` is ShopBack's own content/campaign analytics id, not a per-user attribution token.** Do not imitate it by putting a per-user sub-id in a shareable URL: `aff_sub` identifies a *person*, so a forwarded or cached link would credit the wrong user. gogocash's existing design — mint the tracking link at tap time, per authenticated user — is already correct and must stay.

## Slug taxonomy — read this before writing any route

Three different things get called "shop" in this codebase, and the field *names* actively mislead.

| Level | Entity + identifier | What it really is | Addressable today | This plan |
|---|---|---|---|---|
| **L1 — Partner / advertiser** | `Brand.brand_slug` (`brand.schema.ts:18-19`, unique+sparse `:76`) | The merchant or marketplace: Shopee, Lazada, TikTok Shop, **and equally** Agoda, Apple, Nike — all the same kind of `Brand` row | API only (`GET /brand/resolve/:slug`); no app route | ✅ **`/brand/:slug`** |
| **L2 — Offer / country variant** | `Offer._id` | The per-country campaign under a Brand | ✅ `apps/app/app/shop/[id].tsx` | unchanged |
| **L3 — Marketplace seller** | `InvolveShop.shopId` — **numeric, no slug** (`involve-shop.schema.ts:25-27`) | A seller *inside* Shopee. Fixture: `Alpha Mall Store`, `Beta Preferred Store`, both under `offer_name: "Shopee Thailand"` | ❌ no slug, no detail endpoint, no route | ❌ blockers only (Task 4) |
| **L4 — First-party storefront** | `Brand.shop_slug` (`brand.schema.ts:42-43`, unique+sparse `:77`) | A **gogocash-operated Stripe storefront** — not a third-party seller | ❌ query filter only (`catalog.service.ts:93-94`) | ❌ out of scope |
| **L5 — Commerce product** | `CatalogProduct.slug` | A product in that storefront | ✅ `apps/app/app/catalog/product/[slug].tsx` | out of scope |

**`Brand.shop_slug` is NOT a marketplace seller.** It is gated by `shop_status`/`shop_visible` (`catalog.service.ts:122-138`), and its `fulfillment_owner` enum has exactly one legal value — `['gogocash']` (`brand.schema.ts:55-56`) — i.e. the schema asserts gogocash fulfils these orders. All writes are `AuthAdminGuard`-only and all money settles to one Stripe key (`catalog/providers/stripe-commerce-payment.provider.ts:98-112`). There is no seller identity, seller auth, or per-seller payout anywhere in that module. **It must never appear in a customer brand URL.**

**Related wrinkle, no action here:** the "is this a marketplace or a single brand" distinction lives on `Offer.is_platform` (`offer.schema.ts:298-305`) — whose own comment says "whether this **brand** is a PLATFORM (e.g. Shopee/Lazada/TikTok Shop)" while the field sits on `Offer`. So a `Brand` row alone cannot tell you whether a slug is a marketplace. Irrelevant to L1 URLs; relevant when L3 is built.

## Current state (verified, with citations)

| Piece | State |
|---|---|
| `Brand.brand_slug`, lowercase + unique sparse index | ✅ `brand.schema.ts:18-19`, `:76`; duplicate-checked in service (`brand.service.ts:94-101`, `:288-297`) |
| `GET /brand/resolve/:slug?country=` → `{ brand, variant }` | ✅ `brand.controller.ts:34-42`, `brand.service.ts:213-230`, response type `:45-48` |
| …but it does **not** lowercase its argument | ❌ `brand.service.ts:218` queries the raw param → `GET /brand/resolve/Agoda` 404s (Task 2 Step 5) |
| App route `/open/brand/:slug` (referenced by that endpoint's comment) | ❌ **never built** — no `open/` directory under `apps/app/app/` |
| `/brand` — the All Brands directory page | ✅ **live**, `apps/app/app/brand.tsx` → `CustomerDiscoveryScreen routeId="brand"`, with 10+ inbound links |
| `Offer.app_deeplink` = `https://gogocash.app/open/offer/<lookup_value>?…` | ❌ **dead link, two defects** — see below |
| Universal / App Links for `app.gogocash.co` + `app-staging.gogocash.co` | ✅ `apps/app/app.config.js:165-168` (iOS `associatedDomains`), `:179-189` (Android `intentFilters`, `autoVerify: true`) |
| Expo web output | ✅ `apps/app/app.config.js:195-201` (`bundler: "metro"`) |
| `Brand.banner`, `Offer.banner` (wide heroes for OG) | ✅ `brand.schema.ts:34`, `offer.schema.ts:142` |

**The `app_deeplink` defects** (`buildSuggestedAppDeeplink`, `apps/api/src/admin/commission-management/commission-partner.util.ts:77`):

- **Wrong host.** `gogocash.app` is not in `associatedDomains` or `intentFilters` (`app.gogocash.co` is), so the OS will never hand this link to the app.
- **No such route.** There is no `open/` route, so even in a browser it lands on the not-found route.

Every link this admin surface has generated is non-functional. Task 1 fixes that; it is a bug fix, not a feature.

## Global Constraints

- Universal-link host is **`app.gogocash.co`** (staging `app-staging.gogocash.co`). Any user-facing URL this plan emits must use it — never `gogocash.app`.
- Customer brand path is **`/brand/:brandSlug`**. `/shop/:offerId` stays as-is for internal id-based navigation; do not merge the two.
- **`/brand` must keep resolving to the existing All Brands directory.** It has 10+ inbound links (`TopBrandSection.tsx:81`, `CustomerQuestScreen.tsx:945`, `CustomerMissingOrdersScreen.tsx:560`, `CustomerCategoryDetailScreen.tsx:68`, `routes.ts:87-88`, `webDesignParity.ts:1178`, `:2254`) and a render test asserting `href="/brand"` (`__tests__/customer-missing-orders.render.test.tsx:390`). The *file* moves; the *path* must not change.
- `brand_slug` is stored **lowercase** (`brand.schema.ts:18`). Every lookup must lowercase its input, or a shared `/brand/Agoda` link 404s.
- Test runner: `npm test -w gogocash-api -- <path>` / `npm test -w gogocash-app -- <path>`.
- No new Mongo index — `brand_slug` is already uniquely indexed.
- Do not change how tracking links are minted. The brand page's CTA calls the **existing** mint flow unchanged.
- **Soft dependency:** if Task 10 of `2026-07-25-tracking-link-attribution-hardening.md` has landed, any brand/merchant payload this feature renders must use its `toPublicMerchant` projection rather than raw documents, so a public page does not reintroduce the internal-id exposure that task closed.
- Commit at green; never commit red.

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `apps/api/src/admin/commission-management/commission-partner.util.ts` | Emit a host+path that resolves | 1 |
| `apps/admin/src/lib/offerDeeplink.ts` | Admin twin, kept in lockstep (#517/#518) | 1 |
| `apps/app/app/brand/index.tsx` *(moved from `brand.tsx`)* | The existing All Brands directory, unchanged behaviour | 2 |
| `apps/app/app/brand/[slug]/index.tsx` *(new)* | Partner brand page | 2 |
| `apps/app/src/features/resolveBrandSlug.ts` *(new)* | Slug → brand + variant, via the existing endpoint | 2 |
| `apps/api/src/brand/brand.service.ts` | Lowercase slug lookups | 2 |
| `apps/api/src/brand/brand-og.image.ts` *(new)* | Banner-first image chain | 3 |
| `apps/api/src/brand/brand-og.template.ts` *(new)* | OG/Twitter meta document | 3 |
| `apps/api/src/brand/brand-og.controller.ts` *(new)* | `GET /brand/og/:slug` | 3 |
| `docs/branded-urls-seller-level-blockers.md` *(new)* | L3 blockers, recorded not built | 4 |

---

### Task 1: Point `app_deeplink` at a URL that resolves

**Files:**
- Modify: `apps/api/src/admin/commission-management/commission-partner.util.ts`
- Modify: `apps/api/src/admin/commission-management/commission-partner.util.spec.ts`
- Modify: `apps/admin/src/lib/offerDeeplink.ts`

**Interfaces:**
- Produces: `APP_LINK_ORIGIN = 'https://app.gogocash.co'` (exported const).
- Changes: `buildSuggestedAppDeeplink` gains `brandSlug: string` and returns `${APP_LINK_ORIGIN}/brand/${slug}?…` when a slug exists, else `${APP_LINK_ORIGIN}/shop/${offerId}?…`. Query params unchanged.

- [ ] **Step 1: Write the failing test**

Append inside the existing outermost `describe` in `apps/api/src/admin/commission-management/commission-partner.util.spec.ts`:

```ts
  describe('buildSuggestedAppDeeplink > resolvable url', () => {
    const base = {
      offerId: 'off1',
      lookupValue: 'agoda-th',
      currency: 'THB',
      commissions: [],
      affiliateNetworkId: 'involve_asia',
      bestRatePercent: 4.5,
    };

    it('given a brand slug > uses the universal-link host', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'agoda' });
      expect(url.startsWith('https://app.gogocash.co/')).toBe(true);
    });

    it('given a brand slug > never emits the unregistered gogocash.app host', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'agoda' });
      expect(url).not.toContain('gogocash.app');
    });

    it('given a brand slug > puts the readable slug under /brand/', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'agoda' });
      expect(url).toContain('/brand/agoda?');
    });

    it('given a mixed-case slug > lowercases it to match brand_slug storage', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'Agoda' });
      expect(url).toContain('/brand/agoda?');
    });

    it('given no brand slug > falls back to the offer id under /shop/', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: '' });
      expect(url).toContain('/shop/off1?');
    });

    it('given no brand slug > never emits the lookup value, which no route resolves', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: '' });
      expect(url).not.toContain('agoda-th');
    });

    it('given a slug needing encoding > encodes the path segment', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'a b/c' });
      expect(url).toContain('/brand/a%20b%2Fc?');
    });

    it('preserves the existing query parameters unchanged', () => {
      const url = buildSuggestedAppDeeplink({ ...base, brandSlug: 'agoda' });
      expect(url).toContain('bestRate=4.5');
      expect(url).toContain('currency=THB');
      expect(url).toContain('affNetwork=involve_asia');
    });
  });
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/admin/commission-management/commission-partner.util.spec.ts`
Expected: FAIL — the URL still begins `https://gogocash.app/open/offer/`.

- [ ] **Step 3: Implement**

In `commission-partner.util.ts`, add above `buildSuggestedAppDeeplink`:

```ts
/**
 * Universal-link origin. MUST match `associatedDomains` (iOS) and
 * `intentFilters` (Android) in apps/app/app.config.js — a host absent from
 * those lists is never handed to the app by the OS, which is exactly why the
 * previous `https://gogocash.app` value produced links that could not open.
 */
export const APP_LINK_ORIGIN = 'https://app.gogocash.co';
```

Add `brandSlug: string;` to the input type. Leave `lookupValue` on the type only if a caller still passes it, but stop reading it. Replace the return statement (`:66-77`) with:

```ts
  // Readable partner URL when the brand has a slug; otherwise the id route.
  //
  // NOT lookup_value: nothing resolves it as a path segment. `GET /offer/:id`
  // takes an ObjectId, and lookup_value appears only inside search regexes
  // (offer.service.ts:721, :1126, :1224, :1363). Emitting it would produce
  // another dead link — the exact defect this function is being fixed for.
  const slug = input.brandSlug.trim().toLowerCase();
  const path = slug
    ? `/brand/${encodeURIComponent(slug)}`
    : `/shop/${encodeURIComponent(input.offerId)}`;

  const params = new URLSearchParams();
  params.set('bestRate', String(input.bestRatePercent));
  params.set('currency', input.currency || 'THB');
  params.set('affNetwork', input.affiliateNetworkId.trim() || 'involve_asia');
  const storeId = (input.deeplinkStoreId ?? '').trim();
  if (storeId && storeId !== 'global') {
    params.set('store', storeId);
  }
  return `${APP_LINK_ORIGIN}${path}?${params.toString()}`;
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/admin/commission-management/commission-partner.util.spec.ts`
Expected: PASS (8 new tests).

- [ ] **Step 5: Update every caller to pass the brand slug**

```bash
grep -rn "buildSuggestedAppDeeplink" apps/api/src apps/admin/src
```

Thread each offer's brand `brand_slug` through (the offer carries `brand_id`; where the brand document is not already loaded, pass `''` and let the offer-id fallback apply rather than adding a query). Update the corresponding specs.

- [ ] **Step 6: Keep the admin twin in lockstep**

`apps/admin/src/lib/offerDeeplink.ts` is the deliberate twin of this builder — they previously diverged on the `store` parameter (bugs #517/#518, noted at `commission-partner.util.ts:58-63`). Apply the identical host/path change there and to its tests, so an admin-generated link and an API-generated link stay byte-identical.

- [ ] **Step 7: Run both suites, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm test -w gogocash-admin \
  && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/admin/commission-management/ apps/admin/src/lib/offerDeeplink.ts
git commit -m "fix(api): emit app_deeplink on the registered universal-link host"
```

- [ ] **Step 8: Note the data backfill as a follow-up**

Existing `Offer.app_deeplink` values in Mongo still hold the dead `gogocash.app/open/offer/...` URL; this task only fixes newly generated ones. Record in the PR description that a backfill (or an admin re-save per offer) is required, that it must resolve each offer's `brand_id → brand_slug` and fall back to `_id`, and whether any dead link was already published externally.

---

### Task 2: Add the `/brand/:slug` partner route

`/brand` is a live, heavily-linked page (`apps/app/app/brand.tsx` → the All Brands directory). Expo Router has **no `foo.tsx` + `foo/` sibling precedent** anywhere in this app — verified by scanning every route directory for a matching sibling file — so the clean, convention-following move is to convert the file into `brand/index.tsx` and add the dynamic child beside it. The path `/brand` keeps working; only the file location changes.

The dynamic child is created as **`brand/[slug]/index.tsx`** (a directory), not a flat `brand/[slug].tsx`, so the agreed L3 route `brand/[slug]/[seller].tsx` can be added later without moving URLs that are already in the wild.

Resulting shape:

```
apps/app/app/brand/
  index.tsx          → /brand                          (existing directory, moved)
  [slug]/
    index.tsx        → /brand/agoda                     (this task)
    [seller].tsx     → /brand/shopee/alpha-mall-store   (future, Task 4)
```

**Files:**
- Move: `apps/app/app/brand.tsx` → `apps/app/app/brand/index.tsx`
- Create: `apps/app/app/brand/[slug]/index.tsx`
- Create: `apps/app/src/features/resolveBrandSlug.ts`
- Create: `apps/app/src/features/resolveBrandSlug.test.ts`
- Modify: `apps/api/src/brand/brand.service.ts` (+ its spec)

**Interfaces:**
- Consumes: `GET /brand/resolve/:slug?country=` (exists), returning `{ brand, variant }` (`brand.service.ts:45-48`); 404s when the brand is unknown, disabled, or has no active variant (`:220`, `:229`).
- Produces: `resolveBrandSlug(slug, country, fetcher): Promise<ResolvedBrand | null>` where `ResolvedBrand = { brandSlug: string; brandName: string; offerId: string }`. Returns `null` on 404 or transport failure so the route renders one not-found state instead of throwing.

- [ ] **Step 1: Move the existing route, proving the path is unchanged**

```bash
mkdir -p apps/app/app/brand && git mv apps/app/app/brand.tsx apps/app/app/brand/index.tsx
```

The file contents need no change — it still renders `<CustomerDiscoveryScreen routeId="brand" />`.

Then confirm nothing referenced the *file path* rather than the route path, and that the route registry and conversion matrix still describe `/brand` correctly:

```bash
grep -rn "app/brand.tsx\|app/brand\b" apps/app --include="*.ts" --include="*.tsx" | grep -v node_modules
grep -n "brand" apps/app/src/navigation/routes.ts apps/app/src/navigation/expoConversionMatrix.ts
```

`routes.ts:87-88` (`webPath`/`nativePath: "/brand"`) and `expoConversionMatrix.ts:18` (`expoRouteId: "brand"`) describe the *route*, not the file, so both should need no edit — verify rather than assume.

- [ ] **Step 2: Run the app suite to prove the move is behaviour-neutral**

Run: `npm test -w gogocash-app`
Expected: PASS, including `__tests__/customer-missing-orders.render.test.tsx` which asserts `href="/brand"`. A failure here means the move changed the path — fix before continuing.

- [ ] **Step 3: Commit the move on its own**

A pure file move with no behaviour change belongs in its own commit, so the next commit's diff is only the new feature.

```bash
git add apps/app/app/brand
git commit -m "refactor(app): move brand route into a directory for nested children"
```

- [ ] **Step 4: Write the failing test for the resolver**

Create `apps/app/src/features/resolveBrandSlug.test.ts`:

```ts
import { resolveBrandSlug } from "./resolveBrandSlug";

const payload = {
  brand: { brand_slug: "agoda", brand_name: "Agoda" },
  variant: { _id: "off1" },
};

describe("resolveBrandSlug", () => {
  it("given a known slug > returns the brand and its variant", async () => {
    const fetcher = jest.fn(() => Promise.resolve(payload));
    const result = await resolveBrandSlug("agoda", "Thailand", fetcher);
    expect(result).toEqual({
      brandSlug: "agoda",
      brandName: "Agoda",
      offerId: "off1",
    });
  });

  it("given a mixed-case slug > lowercases before requesting", async () => {
    const fetcher = jest.fn(() => Promise.resolve(payload));
    await resolveBrandSlug("AGODA", null, fetcher);
    expect(fetcher).toHaveBeenCalledWith("/brand/resolve/agoda");
  });

  it("given a country > passes it as a query parameter", async () => {
    const fetcher = jest.fn(() => Promise.resolve(payload));
    await resolveBrandSlug("agoda", "Thailand", fetcher);
    expect(fetcher).toHaveBeenCalledWith(
      "/brand/resolve/agoda?country=Thailand",
    );
  });

  it("given a slug needing encoding > encodes the path segment", async () => {
    const fetcher = jest.fn(() => Promise.resolve(payload));
    await resolveBrandSlug("a b", null, fetcher);
    expect(fetcher).toHaveBeenCalledWith("/brand/resolve/a%20b");
  });

  it("given an unknown slug (404) > returns null instead of throwing", async () => {
    const fetcher = jest.fn(() => Promise.reject(new Error("404")));
    await expect(resolveBrandSlug("nope", null, fetcher)).resolves.toBeNull();
  });

  it("given an empty slug > returns null without requesting", async () => {
    const fetcher = jest.fn();
    await expect(resolveBrandSlug("  ", null, fetcher)).resolves.toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("given a malformed payload > returns null", async () => {
    const fetcher = jest.fn(() => Promise.resolve({ brand: null }));
    await expect(resolveBrandSlug("agoda", null, fetcher)).resolves.toBeNull();
  });
});
```

- [ ] **Step 5: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-app -- src/features/resolveBrandSlug.test.ts`
Expected: FAIL — cannot resolve `./resolveBrandSlug`.

- [ ] **Step 6: Implement the resolver**

Create `apps/app/src/features/resolveBrandSlug.ts`:

```ts
export type ResolvedBrand = {
  brandSlug: string;
  brandName: string;
  offerId: string;
};

type Fetcher = (path: string) => Promise<unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Resolve a readable partner slug (`Brand.brand_slug`, L1) to the offer variant
 * to show.
 *
 * `brand_slug` is stored lowercase, so the slug is lowercased before the
 * request — otherwise a shared `/brand/Agoda` link 404s. Returns null (never
 * throws) for unknown brands, brands with no active variant, and transport
 * failures alike, so the route renders one not-found state.
 */
export async function resolveBrandSlug(
  slug: string,
  country: string | null,
  fetcher: Fetcher,
): Promise<ResolvedBrand | null> {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) return null;

  const query = country ? `?country=${encodeURIComponent(country)}` : "";
  try {
    const raw = await fetcher(
      `/brand/resolve/${encodeURIComponent(normalized)}${query}`,
    );
    const record = asRecord(raw);
    const brand = asRecord(record?.brand);
    const variant = asRecord(record?.variant);
    const brandName = asText(brand?.brand_name);
    const offerId = asText(variant?._id);
    if (!brandName || !offerId) return null;
    return {
      brandSlug: asText(brand?.brand_slug) ?? normalized,
      brandName,
      offerId,
    };
  } catch {
    return null;
  }
}
```

Before writing this, read `BrandResolveResponse` and `BrandLean`/`VariantLean` in `apps/api/src/brand/brand.service.ts:45-48` and confirm the `brand_name` / `_id` field names above; correct both here and in the test if they differ.

- [ ] **Step 7: Run the test and confirm green**

Run: `npm test -w gogocash-app -- src/features/resolveBrandSlug.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 8: Fix the server's case handling (failing test first)**

Global Constraints require every slug lookup to be lowercased, but `resolveVariant` queries the raw param (`brand.service.ts:218`) and the controller passes the path segment through untouched (`brand.controller.ts:39`). So `GET /brand/resolve/Agoda` 404s. Fixing it only in the client leaves the public API case-fragile for every other caller — including Task 3's OG controller.

Add to `apps/api/src/brand/brand.service.spec.ts`:

```ts
  it('given a mixed-case slug > resolves the brand stored lowercase', async () => {
    await expect(service.resolveVariant('AGODA', null)).resolves.toMatchObject({
      brand: expect.objectContaining({ brand_slug: 'agoda' }),
    });
  });

  it('given a padded slug > trims before querying', async () => {
    await expect(service.resolveVariant('  agoda  ', null)).resolves.toBeDefined();
  });
```

Then normalise at the top of `resolveVariant` (`:213`) — `const slug = brandSlug.trim().toLowerCase();` — and query with `slug`. Reuse the spec file's existing service-construction helper rather than inventing one.

- [ ] **Step 9: Run the API suite and confirm green**

Run: `npm test -w gogocash-api -- src/brand/brand.service.spec.ts`
Expected: PASS.

- [ ] **Step 10: Add the partner route**

Create `apps/app/app/brand/[slug]/index.tsx`:

```tsx
import { useLocalSearchParams } from "expo-router";

import { normalizeRouteParam } from "@mobile/navigation/routeParams";
import { CustomerShopDetailScreen } from "@mobile/screens/CustomerShopDetailScreen";

/**
 * Partner brand page — `/brand/agoda`.
 *
 * The segment is a `Brand.brand_slug` (L1 in the slug taxonomy). It is
 * deliberately NOT `Brand.shop_slug`, which names a gogocash-operated Stripe
 * storefront (L4) despite the similar name. Offer ids keep their own route at
 * `/shop/:id`, so this segment never has to disambiguate slug from ObjectId.
 */
export default function BrandSlugRoute() {
  const { slug } = useLocalSearchParams<{ slug?: string }>();

  return <CustomerShopDetailScreen brandSlug={normalizeRouteParam(slug)} />;
}
```

Then add a `brandSlug` prop to `CustomerShopDetailScreen` that resolves through `resolveBrandSlug` to an `offerId` before its existing load path runs, leaving the current `shopId` prop untouched so every in-app caller keeps working. Read the screen's current props and data-loading hook first and follow its established pattern.

- [ ] **Step 11: Verify end to end in the browser preview**

Start the app's web target and confirm:

- `/brand` → the All Brands directory, exactly as before the move
- `/brand/agoda` → the Agoda brand page, brand name visible before any tap
- `/brand/AGODA` → same page (Step 8's normalisation)
- `/brand/definitely-not-a-brand` → not-found state, no crash
- `/shop/<existing offer id>` → unchanged

Check the console and network panels for errors, and capture a screenshot of `/brand/agoda`.

- [ ] **Step 12: Run both suites, typecheck, lint, commit**

```bash
npm test -w gogocash-app && npm test -w gogocash-api \
  && npm run typecheck -w gogocash-app && npm run lint:ci -w gogocash-api
git add apps/app/app/brand apps/app/src/features/resolveBrandSlug.ts apps/app/src/features/resolveBrandSlug.test.ts apps/app/src/screens/CustomerShopDetailScreen.tsx apps/api/src/brand/
git commit -m "feat(app): add readable /brand/:slug partner route"
```

---

### Task 3: Unfurl a shared link as a brand card with the brand's banner

This is the task that delivers the visible half of the goal. A readable path helps someone who reads URLs; what a recipient in iMessage, LINE, or Messenger actually *sees* is the unfurl card — banner, title, domain. That needs **server-rendered** Open Graph tags, because the Expo web bundle renders client-side and no crawler executes JavaScript.

**Target card:** a wide banner image, a title like `Agoda | up to 20% Cashback | GoGoCash`, and the domain beneath.

**Image source — banner first, never the square logo when a banner exists.** A square logo in `og:image` renders as a small thumbnail card, not the large banner card. The chain, all fields verified:

1. `variant.banner` — `Offer.banner` (`offer.schema.ts:142`), the country-specific wide hero. Most specific, and `resolveVariant` already returns the variant.
2. `brand.banner` — `Brand.banner` (`brand.schema.ts:34`), brand-level wide hero.
3. `variant.logo` / `brand.logo` — degraded small card, better than none.
4. Omit `og:image` entirely → platform falls back to a text card.

Notes on that chain:
- **Do not use `Offer.banner_mobile`** (`offer.schema.ts:161`) — cropped for a phone viewport, wrong aspect for a 1.91:1 card.
- **Do not use the `Banner` model** (`apps/api/src/offer/schemas/banner.schema.ts`) — despite the name it is the site-wide All-Brands carousel with five numbered slots, not per-brand art.
- Banner/logo values are R2 public URLs (`stored-media.service.ts:91-93` returns `uploaded.publicUrl`, built by `buildR2PublicUrl` from `R2_PUBLIC_BASE_URL`), so already absolute. Legacy rows may not be, so the resolver validates rather than trusts.

**Which level this covers:** L1 only, because only L1 has a route. L3 seller cards would draw on `InvolveShop.shopBanner[0]` (`involve-shop.schema.ts:44-45`) → `InvolveShop.shopImage` (`:41-42`) → parent banner. `resolveOgImageUrl` takes **no `sellerBanner` parameter** here — adding an unused parameter for an out-of-scope level is speculative generality, and the chain is a flat `??` sequence so an L3 or campaign source slots in ahead of `variantBanner` as a one-line change. Two things to carry forward: `shopBanner` is a **`string[]`** needing a "first valid https entry" rule, and those are **Shopee CDN URLs rather than R2** — which makes the https validation load-bearing at L3, not merely defensive.

**Files:**
- Create: `apps/api/src/brand/brand-og.image.ts` + `.spec.ts`
- Create: `apps/api/src/brand/brand-og.template.ts` + `.spec.ts`
- Create: `apps/api/src/brand/brand-og.controller.ts`
- Modify: `apps/api/src/brand/brand.module.ts`

**Interfaces:**
- Produces: `resolveOgImageUrl(input: { variantBanner?: string; brandBanner?: string; variantLogo?: string; brandLogo?: string }): string | null` — the chain above, absolute `https:` only.
- Produces: `renderBrandOgHtml(input: { brandName: string; imageUrl: string | null; bestRate?: string; canonicalUrl: string }): string`.
- Produces: `GET /brand/og/:slug` returning that HTML as `text/html; charset=utf-8`.

- [ ] **Step 1: Write the failing test for the image chain**

Create `apps/api/src/brand/brand-og.image.spec.ts`:

```ts
import { resolveOgImageUrl } from './brand-og.image';

const BANNER_V = 'https://cdn.example/variant-banner.jpg';
const BANNER_B = 'https://cdn.example/brand-banner.jpg';
const LOGO_V = 'https://cdn.example/variant-logo.png';
const LOGO_B = 'https://cdn.example/brand-logo.png';

describe('resolveOgImageUrl', () => {
  it('given every field > prefers the country variant banner', () => {
    expect(
      resolveOgImageUrl({
        variantBanner: BANNER_V,
        brandBanner: BANNER_B,
        variantLogo: LOGO_V,
        brandLogo: LOGO_B,
      }),
    ).toBe(BANNER_V);
  });

  it('given no variant banner > falls back to the brand banner', () => {
    expect(
      resolveOgImageUrl({ brandBanner: BANNER_B, brandLogo: LOGO_B }),
    ).toBe(BANNER_B);
  });

  it('given no banner at all > falls back to a logo', () => {
    expect(resolveOgImageUrl({ brandLogo: LOGO_B })).toBe(LOGO_B);
  });

  it('given nothing > returns null so og:image is omitted', () => {
    expect(resolveOgImageUrl({})).toBeNull();
  });

  it('given blank strings > treats them as absent', () => {
    expect(
      resolveOgImageUrl({ variantBanner: '   ', brandBanner: BANNER_B }),
    ).toBe(BANNER_B);
  });

  it('given a relative legacy path > rejects it and continues the chain', () => {
    expect(
      resolveOgImageUrl({ variantBanner: '/uploads/x.jpg', brandBanner: BANNER_B }),
    ).toBe(BANNER_B);
  });

  it('given an http url > rejects it, since crawlers require https', () => {
    expect(resolveOgImageUrl({ variantBanner: 'http://cdn.example/x.jpg' })).toBeNull();
  });

  it('given a javascript url > rejects it', () => {
    expect(resolveOgImageUrl({ variantBanner: 'javascript:alert(1)' })).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/brand/brand-og.image.spec.ts`
Expected: FAIL — `Cannot find module './brand-og.image'`.

- [ ] **Step 3: Implement the image chain**

Create `apps/api/src/brand/brand-og.image.ts`:

```ts
/**
 * Pick the image a shared brand link should unfurl with.
 *
 * Banner before logo, deliberately: a square logo in `og:image` renders as a
 * small thumbnail card, while a wide banner renders as the large card people
 * actually notice in iMessage / LINE / Messenger.
 *
 * Only absolute https URLs are returned. Crawlers fetch this URL from their own
 * infrastructure, so a relative path (possible on legacy rows predating R2) or a
 * plain-http URL yields no image at all — reject and fall through instead.
 */
function absoluteHttpsUrl(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' ? text : null;
  } catch {
    return null;
  }
}

export function resolveOgImageUrl(input: {
  variantBanner?: string;
  brandBanner?: string;
  variantLogo?: string;
  brandLogo?: string;
}): string | null {
  return (
    absoluteHttpsUrl(input.variantBanner) ??
    absoluteHttpsUrl(input.brandBanner) ??
    absoluteHttpsUrl(input.variantLogo) ??
    absoluteHttpsUrl(input.brandLogo) ??
    null
  );
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/brand/brand-og.image.spec.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Write the failing test for the template**

Create `apps/api/src/brand/brand-og.template.spec.ts`:

```ts
import { renderBrandOgHtml } from './brand-og.template';

const input = {
  brandName: 'Agoda',
  imageUrl: 'https://cdn.example/agoda-banner.jpg',
  bestRate: '20',
  canonicalUrl: 'https://app.gogocash.co/brand/agoda',
};

describe('renderBrandOgHtml', () => {
  it('given a brand and rate > titles the card with both', () => {
    expect(renderBrandOgHtml(input)).toContain(
      '<meta property="og:title" content="Agoda | up to 20% Cashback | GoGoCash"',
    );
  });

  it('given an image > sets it as og:image', () => {
    expect(renderBrandOgHtml(input)).toContain(
      '<meta property="og:image" content="https://cdn.example/agoda-banner.jpg"',
    );
  });

  it('given an image > declares 1.91:1 dimensions so platforms render the large card', () => {
    const html = renderBrandOgHtml(input);
    expect(html).toContain('<meta property="og:image:width" content="1200"');
    expect(html).toContain('<meta property="og:image:height" content="630"');
  });

  it('given an image > mirrors it to twitter:image with a large card', () => {
    const html = renderBrandOgHtml(input);
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain(
      '<meta name="twitter:image" content="https://cdn.example/agoda-banner.jpg"',
    );
  });

  it('given an image > gives it alt text naming the brand', () => {
    expect(renderBrandOgHtml(input)).toContain('property="og:image:alt"');
  });

  it('given no image > omits every image tag rather than emitting empty ones', () => {
    const html = renderBrandOgHtml({ ...input, imageUrl: null });
    expect(html).not.toContain('og:image');
    expect(html).not.toContain('twitter:image');
  });

  it('given no image > downgrades the twitter card to summary', () => {
    const html = renderBrandOgHtml({ ...input, imageUrl: null });
    expect(html).toContain('name="twitter:card" content="summary"');
    expect(html).not.toContain('summary_large_image');
  });

  it('given no rate > still renders a valid title', () => {
    expect(renderBrandOgHtml({ ...input, bestRate: undefined })).toContain(
      '<meta property="og:title" content="Agoda | GoGoCash"',
    );
  });

  it('sets the canonical and og:url to the brand route', () => {
    const html = renderBrandOgHtml(input);
    expect(html).toContain(
      '<link rel="canonical" href="https://app.gogocash.co/brand/agoda"',
    );
    expect(html).toContain(
      '<meta property="og:url" content="https://app.gogocash.co/brand/agoda"',
    );
  });

  it('redirects a human visitor to the brand route', () => {
    expect(renderBrandOgHtml(input)).toContain('http-equiv="refresh"');
  });

  it('given a brand name containing markup > escapes it so no tag can break out', () => {
    const html = renderBrandOgHtml({ ...input, brandName: 'A"><script>x</script>' });
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;');
  });

  it('given a Thai brand name > declares utf-8 so it is not mojibake', () => {
    const html = renderBrandOgHtml({ ...input, brandName: 'ช้อปปี้' });
    expect(html).toContain('charset="utf-8"');
    expect(html).toContain('ช้อปปี้');
  });
});
```

- [ ] **Step 6: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/brand/brand-og.template.spec.ts`
Expected: FAIL — `Cannot find module './brand-og.template'`.

- [ ] **Step 7: Implement the template**

Create `apps/api/src/brand/brand-og.template.ts`:

```ts
/**
 * Server-rendered link-preview shell.
 *
 * The customer app is a client-rendered Expo web bundle, so a crawler fetching
 * a brand URL sees an empty document and the share renders as a bare link. This
 * returns a tiny document whose only job is to carry correct OG/Twitter tags,
 * then bounce a real visitor on to the app route.
 *
 * Brand names are admin-editable, so every interpolated value is escaped — an
 * unescaped `"` would let a name break out of a meta attribute.
 */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Standard 1.91:1 OG card. Declaring dimensions makes platforms commit to the
 * large-image layout instead of waiting to measure the file (and, on a slow
 * fetch, falling back to a small card). */
const OG_IMAGE_WIDTH = '1200';
const OG_IMAGE_HEIGHT = '630';

export function renderBrandOgHtml(input: {
  brandName: string;
  imageUrl: string | null;
  bestRate?: string;
  canonicalUrl: string;
}): string {
  const name = escapeHtml(input.brandName);
  const url = escapeHtml(input.canonicalUrl);
  const title = input.bestRate
    ? `${name} | up to ${escapeHtml(input.bestRate)}% Cashback | GoGoCash`
    : `${name} | GoGoCash`;
  const description = `Shop ${name} through GoGoCash and earn cashback on your purchase.`;

  const imageTags = input.imageUrl
    ? [
        `<meta property="og:image" content="${escapeHtml(input.imageUrl)}" />`,
        `<meta property="og:image:secure_url" content="${escapeHtml(input.imageUrl)}" />`,
        `<meta property="og:image:width" content="${OG_IMAGE_WIDTH}" />`,
        `<meta property="og:image:height" content="${OG_IMAGE_HEIGHT}" />`,
        `<meta property="og:image:alt" content="${name} on GoGoCash" />`,
        '<meta name="twitter:card" content="summary_large_image" />',
        `<meta name="twitter:image" content="${escapeHtml(input.imageUrl)}" />`,
      ]
    : ['<meta name="twitter:card" content="summary" />'];

  return [
    '<!doctype html>',
    '<html lang="th"><head>',
    '<meta charset="utf-8" />',
    '<meta name="viewport" content="width=device-width, initial-scale=1" />',
    `<title>${title}</title>`,
    `<link rel="canonical" href="${url}" />`,
    '<meta property="og:type" content="website" />',
    '<meta property="og:site_name" content="GoGoCash" />',
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${url}" />`,
    ...imageTags,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta http-equiv="refresh" content="0;url=${url}" />`,
    '</head>',
    `<body><p>Redirecting to ${name} on GoGoCash…</p>`,
    `<p><a href="${url}">Continue</a></p></body></html>`,
  ].join('\n');
}
```

- [ ] **Step 8: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/brand/brand-og.template.spec.ts`
Expected: PASS (12 tests).

- [ ] **Step 9: Commit the two pure units**

```bash
npm test -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/brand/brand-og.image.ts apps/api/src/brand/brand-og.image.spec.ts apps/api/src/brand/brand-og.template.ts apps/api/src/brand/brand-og.template.spec.ts
git commit -m "feat(api): add brand open-graph image chain and card template"
```

- [ ] **Step 10: Add the controller**

Create `apps/api/src/brand/brand-og.controller.ts` exposing `GET /brand/og/:slug`:

- Resolve with the existing `BrandService.resolveVariant(slug, country ?? null)` — Task 2 Step 8 made it lowercase its own argument, so no normalisation is needed here. It returns `{ brand, variant }` (`brand.service.ts:45-48`), exactly the two records the image chain needs.
- Build the image with `resolveOgImageUrl({ variantBanner: variant.banner, brandBanner: brand.banner, variantLogo: variant.logo, brandLogo: brand.logo })`.
- Build `canonicalUrl` as `` `${APP_LINK_ORIGIN}/brand/${encodeURIComponent(slug.trim().toLowerCase())}` `` importing `APP_LINK_ORIGIN` from Task 1 so the host is defined once.
- Derive `bestRate` from the resolved variant's commission data. Reuse whatever helper `commission-management.service.ts` already uses for its `bestRatePercent` rather than recomputing, so the card cannot disagree with the app screen.
- Return the HTML with `Content-Type: text/html; charset=utf-8` and `Cache-Control: public, max-age=300`.
- On `NotFoundException` from `resolveVariant`, return **200 with a generic GoGoCash card**, not a 404 — several crawlers skip unfurling non-200 responses, and a 404 also reveals which slugs exist. Log it so dead shared links stay visible.

Register the controller in `brand.module.ts`'s `controllers` array. Read `brand.controller.ts` first and match the module's existing route and Swagger conventions.

- [ ] **Step 11: Verify the tags render correctly**

Start the API, then:

```bash
curl -s "http://localhost:3000/brand/og/agoda" | grep -E "og:title|og:image|og:url|twitter:card"
```

Confirm `og:image` is an absolute `https://` URL, width/height are present, and the title carries the brand name. Then confirm the image itself is publicly fetchable with no auth — a 403 here is the single most common cause of a card rendering without art:

```bash
curl -sI "$(curl -s http://localhost:3000/brand/og/agoda | grep -o 'og:image" content="[^"]*' | cut -d'"' -f3)" | head -3
```

Expect `200` and an `image/*` content type.

- [ ] **Step 12: Validate against the real platforms before announcing**

Static tags passing a grep is not proof a card renders. Use each platform's own debugger on a publicly reachable URL (staging works; localhost does not — crawlers fetch from their own infrastructure):

- Facebook / Messenger: `developers.facebook.com/tools/debug/`
- X: `cards-dev.twitter.com/validator`
- LINE: share into a private chat with yourself
- iMessage: send to yourself — **iMessage caches unfurls aggressively per URL**, so test each change with a fresh `?v=2`-style URL rather than concluding a fix did not work

Record which platforms were verified in the PR description.

- [ ] **Step 13: Run the suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/brand/
git commit -m "feat(api): serve open-graph brand cards for shared links"
```

- [ ] **Step 14: Decide and document which URL marketing shares**

| | Share `/brand/og/:slug` | Share `/brand/:slug` |
|---|---|---|
| Unfurls with a banner card | ✅ | ❌ (client-rendered; crawler sees an empty document) |
| URL reads cleanly | Less so | ✅ |
| Extra hop for a human | One meta-refresh | None |

Document both in `docs/` with this trade-off. Making `/brand/:slug` itself unfurl requires SSR or an edge worker injecting the tags at that path — out of scope here, but worth recording as the eventual target, since it is the only option that is both clean *and* previewable.

- [ ] **Step 15: Audit banner coverage**

The card only looks right for brands that actually have a wide banner; the rest degrade to a small logo card. Query `brands` for `{ brand_slug: { $exists: true }, $or: [{ banner: '' }, { banner: { $exists: false } }] }` against a **read replica**, and report the count to whoever owns brand art before any campaign relies on this.

---

### Task 4: Record the blockers for seller-level URLs — documentation only, do not build

The agreed seller URL is `/brand/shopee/alpha-mall-store`, i.e. L3 nested under L1. The entity is `involve_shops` — **not** `Brand.shop_slug`. Building it is a separate plan; this task writes down what that plan must solve so it starts from evidence.

**Files:**
- Create: `docs/branded-urls-seller-level-blockers.md`

- [ ] **Step 1: Write the blocker record**

Create the doc with these five findings, each verified:

1. **No slug, no unique slug index.** `InvolveShop` is keyed by a numeric `shopId` (`apps/api/src/involve-xtra/schemas/involve-shop.schema.ts:25-27`), unique only in compound with `source` (`:99` — `{ source: 1, shopId: 1 }`). A URL-addressable seller needs a new persisted slug field plus a uniqueness strategy. **Nesting keeps this tractable:** under `/brand/:brandSlug/:sellerSlug` the seller slug needs to be unique only *per parent*, which aligns with the existing `{source, shopId}` scoping — a standalone `/store/:sellerSlug` would have demanded a new global unique index over supplier-controlled Thai store names.
2. **No single-shop endpoint.** Only the list exists (`apps/api/src/involve-xtra/explore.controller.ts:13-16`), and its public response is a hand-pinned field allowlist (`explore.service.ts:28-30`) that a slug would have to be added to.
3. **Seller names are supplier-controlled and rows soft-delete.** `shopName` comes from Involve's feed and rows are soft-deleted when absent from a full sync (`involve-shop.schema.ts:91-93`). Slugs must therefore be **minted once and persisted**, never re-derived per sync, or every shared seller link rots on a rename.
4. **The parent is an Offer, not a Brand.** `involve_shops.offerId` is **many-to-one** onto a single shared "Shopee Thailand" Offer (`commissions-xtra-sync.service.ts:197-215`) — the fixture shows `Alpha Mall Store` and `Beta Preferred Store` both under `offer_name: "Shopee Thailand"` (`__fixtures__/shopeextra-th.sample.json:12-38`). So resolving `/brand/:brandSlug/:sellerSlug` needs a `(parent, slug)` path where the URL's parent is a **Brand slug** while the stored parent is an **Offer id** — that join has to be designed.
5. **The feature is dark.** Involve-Xtra is flag-gated off (`EXPO_PUBLIC_ENABLE_INVOLVE_XTRA_SHOPS`) pending Involve Publisher API approval, and today a seller card links to `/shop/${row.offerId}` — the parent platform — or exits to the external `shopLink` (`apps/app/src/account/exploreShopsResource.ts:52-54`).

Also record that **the route slot is already reserved**: Task 2 creates `apps/app/app/brand/[slug]/index.tsx` as a directory specifically so `apps/app/app/brand/[slug]/[seller].tsx` can be added without moving URLs that are already in the wild. And note the OG image chain for L3: `InvolveShop.shopBanner[0]` (`involve-shop.schema.ts:44-45`) → `InvolveShop.shopImage` (`:41-42`) → parent banner, where `shopBanner` is a `string[]` needing a first-valid-https rule and the URLs are Shopee CDN rather than R2.

- [ ] **Step 2: Commit**

```bash
git add docs/branded-urls-seller-level-blockers.md
git commit -m "docs: record blockers for seller-level branded urls"
```

---

## Design note: what the reference card does that this plan does not

The reference banner is dated campaign art (`Travel Tuesday`, `21 ก.ค.`) — a **time-limited promotional creative**, not evergreen brand art. Nothing in the current schema models a per-brand campaign banner with a validity window: `Brand.banner` and `Offer.banner` are both evergreen, and the `Banner` model is the site-wide carousel.

Matching that exactly needs a new per-brand, date-bounded creative field plus a rule for which campaign wins when several are live. That is a content-modelling decision, not a technical blocker, and it is **out of scope**: this plan renders the best evergreen art available. `resolveOgImageUrl`'s flat `??` chain is designed so a campaign source slots in ahead of `variantBanner` without touching the template.

## BLOCKING PREREQUISITE: confirm what serves `app.gogocash.co`

Do this **before Task 2**. Two of its steps depend on the answer, and the repo cannot settle it.

**What the repo does prove:**
- Customer web is `app.gogocash.co` on **Cloud Run** in real prod; the Railway equivalent is `beta.gogocash.co` (`docs/RECOVERY.md:8-13`). DNS is Cloudflare-proxied for both.
- That Cloud Run image **is** the Expo web static export — `apps/app/nginx.conf.template:1` says so explicitly, and `apps/app/Dockerfile.web.railway` runs `expo export` in the build.

**What contradicts the simple story:** CI records that `https://app.gogocash.co/` answers **307**, with the comment *"app.gogocash.co currently answers 307 (redirect to locale/login), so we accept any 2xx/3xx"* (`.github/workflows/production-smoke.yml:30-38`). The nginx config has **no redirect directive at all** — only `try_files $uri $uri/ $uri.html /index.html` (`nginx.conf.template:40`). A static Expo export answers 200 on `/`. So either something sits in front (Cloudflare Redirect Rule / Worker) or a different origin answers `/`. There is precedent: staging was fronted by a Worker `app-staging-proxy` forwarding to Firebase App Hosting, deleted during the Railway cutover (`docs/staging/app-staging-railway-cutover.md:51`).

- [ ] **Check 1: who answers, and where the 307 goes**

```bash
curl -sSI -L https://app.gogocash.co/ | grep -iE '^(HTTP|server|location|x-powered-by)'
```

- [ ] **Check 2 (decisive): is the served HTML an Expo export?**

```bash
curl -sSL https://app.gogocash.co/ | grep -o '_expo/static[^"]*' | head
```

A hit means the Expo export is serving (nginx serves `/_expo/`, `nginx.conf.template:23-27`). A miss — especially with `x-powered-by: Next.js` — means a different, legacy customer web is answering production.

- [ ] **Check 3: does the redirect rewrite deep paths into a locale prefix?**

```bash
curl -sSI https://app.gogocash.co/brand/agoda | grep -iE '^(HTTP|location)'
```

**This is the one that can invalidate the plan's canonical URL.** If `/brand/agoda` 307s to `/en/brand/agoda`, then every `og:url` and `<link rel="canonical">` this plan emits is wrong, and Task 1's `APP_LINK_ORIGIN` path needs the locale segment. Settle it before Task 3 hard-codes the canonical.

- [ ] **Check 4: Cloudflare, outside the repo**

In the `gogocash.co` zone: **DNS** → what is `app` pointing at (a Cloud Run domain mapping, `*.up.railway.app`, or `*.hosted.app`)? **Rules → Redirect Rules** and **Workers & Pages → Routes** filtered on `app.gogocash.co/*` — the 307 most likely originates in one of these.

**Consequences for this plan:**
- **If the Expo export is serving:** `/brand/agoda` resolves client-side via `try_files … /index.html`, so Task 2 Step 11 can run as written.
- **Either way, `/brand/:slug` itself cannot unfurl** — it is a client-rendered bundle behind static nginx, and no crawler executes JS. That is why Task 3 puts the OG document on a **NestJS route served by the API host** (`api.gogocash.co/brand/og/:slug`), not on the web host. Task 3 Step 14's share-URL decision is therefore also a *host* decision, not only a path one. Making `/brand/:slug` unfurl in place would need an edge Worker or prerender layer in front of Cloud Run — out of scope, recorded as the eventual target.
- **If a Worker / Firebase / legacy Next.js answers the host:** the client route will not resolve and hosting must be sorted first.

## Open questions

1. **Is `brand_slug` populated for the brands you want linkable?** The index is `sparse`, so slugs are optional; brands without one fall back to `/shop/:offerId`, which is not readable.

## Self-review

**Coverage** — "make the URL show the brand" → Task 2 (`/brand/agoda`). "Add the image preview when a user shares to their friend, using the brand banner" → Task 3, the half most recipients actually see. Task 1 is a prerequisite bug fix: without it the admin surface keeps emitting links on an unregistered host. Task 4 records why the seller level cannot ship here.

**Scope boundary, stated because the field names invite the error** — this plan routes **L1 only** (`Brand.brand_slug`). The owner's "shop inside Shopee" is L3 (`involve_shops`), which has no slug, no detail endpoint, and no route; `Brand.shop_slug` is L4, a gogocash-fulfilled Stripe storefront (`fulfillment_owner` enum = `['gogocash']`, `brand.schema.ts:55-56`). An implementer reading only the schema will reasonably wire a brand URL to `shop_slug` because the name looks right — which is why the taxonomy sits above Global Constraints and Task 2 Step 10's route comment repeats it.

**What the `/brand/` prefix decision removed** — an earlier draft planned a bare root `[slug].tsx` catch-all plus a reserved-slug denylist across every root route, and merged `/shop/[id]` and `/shop/[slug]` into one segment discriminated by "is it 24 hex chars". Both are now unnecessary: `/brand/:slug` carries only slugs, `/shop/:id` only ids. This also retired two latent defects — a brand slugged with 24 hex characters becoming permanently unreachable, and a denylist whose first draft already omitted `discover`, `shops`, and `withdraw` because `(tabs)` is a route *group* that publishes children at the root.

**Other defects found and fixed while amending** (recorded so they are not reintroduced):
- Task 1's original fallback emitted `lookup_value`, which **no route resolves** — it would have produced a second generation of dead links, the exact defect Task 1 exists to fix.
- `resolveVariant` never lowercased its argument (`brand.service.ts:218`), so `GET /brand/resolve/Agoda` 404s. Fixing it client-side only left the public API case-fragile for every other caller, including Task 3's controller. Now fixed server-side in Task 2 Step 8.

**Migration safety** — Task 2 Steps 1–3 move `brand.tsx` → `brand/index.tsx` as an isolated, behaviour-neutral commit gated on the full app suite, because `/brand` has 10+ inbound links and a render test asserting `href="/brand"`. Verified there is no `foo.tsx` + `foo/` sibling precedent anywhere in this router, so the directory conversion follows convention rather than inventing one.

**Type consistency** — `APP_LINK_ORIGIN` (Task 1) is the single source of the host, reused by Task 3 Step 10's `canonicalUrl`. `ResolvedBrand.offerId` (Task 2) feeds `CustomerShopDetailScreen`'s existing id-based load path. `renderBrandOgHtml` takes `canonicalUrl` fully built, so the template never re-derives the host. `resolveOgImageUrl` returns `string | null` and is passed straight into `renderBrandOgHtml`'s `imageUrl: string | null`.

**Placeholder scan** — no TBD steps. Four steps deliberately require reading a file before writing (Task 2 Steps 6 and 10, Task 3 Step 10, plus Task 2 Step 1's grep verification) because exact field names, component props, and service helpers must match the codebase rather than this plan's guess; each names precisely what to confirm.
