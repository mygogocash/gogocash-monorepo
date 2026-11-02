# Offers API Integration

## API Endpoint

The admin console lists offers through the admin-only route, not the public
`GET /offer` catalogue route. `GET /offer/admin` is guarded by `AuthAdminGuard`

- `RolesGuard` (`@Roles('viewer')`), so it needs an admin bearer token.

```bash
curl -X 'GET' \
  'http://localhost:8080/offer/admin?search=y&limit=100&page=1' \
  -H 'accept: */*' \
  -H 'Authorization: Bearer <admin-access-token>'
```

## Usage Examples

### 1. Using Direct API Client

```typescript
import { apiClient } from "@/lib/api";

// Get offers with search and pagination
const response = await apiClient.getOffers({
  search: "y",
  limit: 100,
  page: 1,
});

console.log(response.data); // Array of offers
console.log(response.page, response.limit, response.total, response.totalPages); // Pagination fields (flat, not nested)
```

### 2. Using React Hook (Recommended)

```typescript
import { useApi } from '@/hooks/useApi';

function OfferComponent() {
  const { getOffers, loading, error } = useApi();

  const fetchOffers = async () => {
    try {
      const response = await getOffers({
        search: 'y',
        limit: 100,
        page: 1
      });

      console.log('Offers:', response.data);
      console.log('Pagination:', response.page, response.limit, response.total, response.totalPages);
    } catch (err) {
      console.error('Failed to fetch offers:', err);
    }
  };

  return (
    <div>
      {loading && <div>Loading...</div>}
      {error && <div>Error: {error}</div>}
      <button onClick={fetchOffers}>Fetch Offers</button>
    </div>
  );
}
```

## API Query Parameters

### OffersQuery Interface

```typescript
interface OffersQuery {
  search?: string; // Matches offer_name, offer_name_display, categories, lookup_value, countries; also offer_id (numeric term) or _id (24-char ObjectId)
| **Default Limit**    | 10                                             | 10                             | 10                              |
  page?: number; // Page number (default: 1)
  category?: string; // Filter by category
  status?: string; // Admin-only curation status: pending_review | approved | rejected
  type?: string; // Sent on the wire but currently ignored by GET /offer/admin and GET /offer (no server-side filter)
  country?: string; // Country name or ISO-2; canonicalised to ISO tokens and matched against Offer.countries_iso (or is_global), never Offer.countries
  market?: string; // #1890 launch-market scope (TH | VN | PH | LA); resolved from Offer.countries_iso, unsupported values ignored by the API rather than rejected
}
```

### Example Queries

```typescript
// Your exact cURL: search=y&limit=100&page=1
await getOffers({ search: "y", limit: 100, page: 1 });

// Search for specific offers
await getOffers({ search: "discount" });

// Get the offers awaiting review only (what /brands?status=pending_review sends)
await getOffers({ status: "pending_review" });

// Filter by category
await getOffers({ category: "electronics" });

// Filter by country (name is mapped to ISO codes server-side)
await getOffers({ country: "Thailand" });

// Combine filters
await getOffers({
  search: "sale",
  category: "clothing",
  status: "approved",
  limit: 50,
});
```

## Response Format

### OffersResponse

```typescript
interface OffersResponse {
  data: Offer[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
```

### Offer

See `src/types/api.ts` for the authoritative definition; key fields:

```typescript
interface Offer {
  _id: string;
  offer_id: number;
  __v: number;
  categories: string;
  commission_tracking: string;
  commissions: Array<string | Record<string, string>>; // Involve partner rows ({ Commission: "2.80%" }) or legacy plain strings
  countries: string; // Full country names from the partner feed, e.g. "Thailand" or "Thailand, Global"
  countries_iso?: string[]; // Derived ISO-2 tokens (plus GLOBAL/INTERNATIONAL markers); this is what the country and market filters match
  currency: string;
  datetime_created: Date;
  datetime_updated: Date;
  description: string;
  is_require_approval: number;
  logo: string; // Partner (Involve) feed logo
  merchant_id: number;
  offer_name: string;
  offer_name_display: string;
  // Provider/admin-owned customer tracking redirect. Never copied to preview_url.
  tracking_link: string;
  // Partner-owned advertiser page; never used to derive redirect authorization.
  preview_url: string;
  // Presentation-only directory/store page.
  directory_page: string;
  // Admin-reviewed hostname-only authority for product redirects. Never derive
  // this from a tracking link, preview URL, or a redirect chain.
  merchant_domains?: string[];
  tracking_type: string;
  logo_desktop: string;
  logo_mobile: string;
  banner: string; // brand cover
  logo_circle: string;
  banner_mobile: string;
  disabled: boolean;
  commission_store: number | null;
  max_cap: number | null; // admin-configured cap (editable in FormOffer)
  partner_max_cap?: number | string | null;
  extra_store: boolean; // top-brand placement
  active_policy?: string | null;
  policy_category_id?: string | null; // Terms template source (category whose T&Cs apply)
  custom_terms?: string | null; // editable T&C copy for this offer/merchant
  note_to_user?: string | null; // optional message shown to end users
  product_types?: OfferProductTypeEntry[];
  all_product_types?: boolean;
  admin_commission_info?: string[];
  affiliate_partner?: string | null;
  deeplink_store_id?: string | null;
  offer_display_tags?: OfferDisplayTags;
  is_global?: boolean;
  default_country?: string | null;
}
```

## Available Offer Operations

### 1. List Offers (Admin Authentication Required)

`getOffers` calls `GET /offer/admin`, not the public `GET /offer`. That route is guarded by `AuthAdminGuard` + `RolesGuard` with `@Roles('viewer')`, so it needs a signed-in admin session (viewer role or above).

```typescript
const { getOffers } = useApi();
const response = await getOffers({ search: "y", limit: 100, page: 1 });
```

### 2. Get Single Offer

```typescript
const { getOffer } = useApi();
const offer = await getOffer("offer_id");
```

### 3. Create Offer (Approver + `brands:manage`)

`POST /offer` is an admin multipart route: `AuthAdminGuard` + `RolesGuard`, `@Roles('approver')`, `@RequirePermission('brands:manage')`. The text body is validated against `CreateAdminOfferDto`, and the global pipe runs with `whitelist: true` + `forbidNonWhitelisted: true`, so any field the DTO does not declare returns 400. Every declared field is a string (multipart); the file fields are `logo_desktop`, `logo_mobile`, `banner`, `logo_circle`, `banner_mobile`.

The console creates brands through `apiClient.createBrandFromAffiliate`, which posts `FormData`:

```typescript
import { apiClient } from "@/lib/api";

const formData = new FormData();
formData.append("brand_name", "Shopee");
formData.append("affiliate_tracking_link", "https://track.example/abc");
formData.append("countries", "Thailand");
formData.append("currency", "THB");
formData.append("description", "Get 50% off on all items");
formData.append("commission_store", "5");
formData.append("disabled", "false");
formData.append("extra_store", "false");
if (logoFile) formData.append("logo_desktop", logoFile);

const newOffer = await apiClient.createBrandFromAffiliate(formData);
```

A `useApi().createOffer` used to exist alongside this, POSTing JSON typed as `Omit<Offer, "_id" | "createdAt" | "updatedAt" | "__v">` — a payload the server always rejected, since `CreateAdminOfferDto` declares none of those fields and the global pipe runs `forbidNonWhitelisted`. It had no callers and was removed; `createBrandFromAffiliate` above is the create path.

### 4. Update Offer (Superadmin Only)

There is no generic update helper. The old `apiClient.updateOffer` sent `PUT /offer/{id}` — a route the API has never served — so it 404ed on every call; it had no callers and was removed. Offer edits go through `PATCH /admin/update-offer/:id`, a multipart route on `AdminController` (class-level `AuthAdminGuard` + `RolesGuard`) marked `@Roles('superadmin')` because it edits `commission_store` / `max_cap`. That is what the offer edit form calls:

```typescript
import client from "@/lib/axios/client";

const fd = new FormData();
fd.append("offer_name_display", "Updated Offer");
// `disabled` is the admin hide/live switch; the review state is `status`
// (pending_review | approved | rejected) and is not set from this form.
fd.append("disabled", "true");

await client.patch(`/admin/update-offer/${offerId}`, fd, {
  headers: { "Content-Type": "multipart/form-data" },
});
```

Member rate (#3112 S4). A member rate is at most the partner rate x 70%
(1 - the Fee Structure `system` fee), cut to 2 decimals, never rounded. A
programme cannot go live without one: a save that switches an Off line on, or
approves a line that is kept on, answers 409 with
`code: "MEMBER_RATE_MISSING"`, and so do approve, managed attach and the
integration approve/enable writes. A member rate above the ceiling is flagged
in the activity log as `offer.member_rate.above_partner`. While
`MEMBER_RATE_CEILING_REFUSE_ENABLED` is off (the default) it is saved as
entered. At `1` (#4939), a save that raises one above the ceiling answers 409
with `code: "MEMBER_RATE_ABOVE_PARTNER"` and a message naming each value and
its limit, and nothing is written; lowering a rate or sending it back
unchanged still saves. The brand page reads
`GET /admin/offer/:id/member-rate-check` (`viewer` + `brands:view`, read
only) to show the warning; `refuses_above` is true when saves above the
ceiling are refused on that programme: the switch is `1`, it is not a
Create Brand programme (`source: manual`), and a rate an admin saves is above
the ceiling (an Xtra shop alone never makes it true).

Programme rules (#3130 slice D). Going live also needs the programme's
promotion rules, recorded by a Super Admin from the partner's terms with a
source link and the date checked. The same go-live writes answer 409 with
`code: "PROGRAMME_RULES_MISSING"` when there is no record, and
`code: "PROGRAMME_RULES_PROHIBIT_CASHBACK"` when the record prohibits cashback,
or when the partner's terms changed after it and now read as prohibiting
cashback. A live programme is never blocked or switched off. Records are
append-only:

- `GET /admin/programme-rules/offer/:id` (`viewer` + `brands:view`, country
  scoped): status, current record, partner terms reading, history.
- `POST /admin/programme-rules/offer/:id` (`superadmin`): `{ allowed_methods,
prohibited_methods, cashback: "allowed" | "prohibited", source_url (https),
checked_on: "YYYY-MM-DD", note? }`. Audited as `programme_rules.recorded`.
- `GET /admin/programme-rules/report` (`viewer` + `brands:view`, country
  scoped): programmes live now, read only.

### 5. Delete Offer (Superadmin or Approver, `brands:manage`)

`DELETE /offer/:id` is guarded by `AuthAdminGuard` + `RolesGuard` with `@Roles('superadmin', 'approver')` and `@RequirePermission('brands:manage')`; an authenticated viewer is rejected with 403.

A line with history cannot be deleted (#3112). While it has orders
(`conversions`), Shop now taps (`tracking_taps`, or a saved link in
`deeplinks`) or missing-order claims (`missionorders`), the API answers 409
with `code: "OFFER_DELETE_BLOCKED"` and a `message` naming what it has, and
deletes nothing. Switch the line Off instead (the Live switch in its editor).
The Brands table shows that message in a dialog and, for a Super Admin, an
"Open to switch off" button.

```typescript
const { deleteOffer } = useApi();
const result = await deleteOffer("offer_id");
```

## Authentication

Every route this console uses is guarded. The unauthenticated `GET /offer` route
exists, but it is the customer catalogue — the admin client never calls it, and
it hides `pending_review` and `rejected` offers, so it cannot answer the
questions this screen asks.

| Operation | Route                           | Guard                                         |
| --------- | ------------------------------- | --------------------------------------------- |
| List      | `GET /offer/admin`              | `viewer`                                      |
| Get one   | `GET /offer/:id`                | none (public catalogue route)                 |
| Create    | `POST /offer`                   | `approver` + `brands:manage`                  |
| Update    | `PATCH /admin/update-offer/:id` | `superadmin`                                  |
| Delete    | `DELETE /offer/:id`             | `superadmin` or `approver`, + `brands:manage` |

The bearer token is attached from the NextAuth session by the API client; no
call site passes one by hand.

## Example cURL Request

```bash
# Wire equivalent of `apiClient.getOffers({ search: "y", limit: 100, page: 1 })`.
# The admin client always calls the guarded /offer/admin route, never public /offer.
curl -X 'GET' \
  'http://localhost:8080/offer/admin?search=y&limit=100&page=1' \
  -H 'accept: */*' \
  -H 'Authorization: Bearer <admin-access-token>'

# With additional filters (admin-only route — requires an admin Bearer token)
curl -X 'GET' \
  'http://localhost:8080/offer/admin?search=discount&category=electronics&status=pending_review&limit=50&page=1' \
  -H 'accept: */*' \
  -H 'Authorization: Bearer <admin-access-token>'
```

## Demo Component

A complete demo component is available at:

- Component: `src/components/offer/OffersTable.tsx`
- Page: `src/app/(admin)/(others-pages)/brands/page.tsx`

Access it at: `/brands`

## Error Handling

All API calls return proper error objects:

```typescript
try {
  const response = await getOffers({ search: "y" });
} catch (error) {
  console.error("Error:", error.message);
  console.error("Status:", error.status);
  if (error.errors) {
    console.error("Field errors:", error.errors);
  }
}
```

## Configuration

Ensure your environment variables are set:

```bash
NEXT_PUBLIC_API_URL=http://localhost:8080
NEXTAUTH_SECRET=your-jwt-secret
NEXTAUTH_URL=http://localhost:3000
```

## Features

- 🔍 **Search by brand name, category, slug, country, or offer ID** - Matches your cURL search parameter
- 📄 **Pagination with limit/page** - Exactly as in your API (limit=100, page=1)
- 🏷️ **Category filtering** - Filter offers by category
- 📊 **Curation status filtering** - Awaiting review, approved, rejected offers
- 🖼️ **Image display** with Next.js optimization
- 💰 **Commission display** - Shows `commission_store` as the "Max %" column
- 📅 **Upsize window** - A live upsize promo shows an "Upsize" tag on the row
- 🏢 **Company info** - Display offer company/location
- 🔗 **Tags support** - Display offer tags
- 📱 **Responsive design** with dark mode support
- 🔒 **Admin bearer token required** for listing offers (`GET /offer/admin`); only `GET /offer` and `GET /offer/:id` are public
- 🗑️ **Delete functionality** with confirmation (requires auth)
- ✏️ **Inline edit** - Row click or the Edit action opens the `FormOffer` editor (requires auth)

## API Comparison

| Feature              | Offers API (`/offer`)                          | Users API (`/user`)            | Admin API (`/admin`)           |
| -------------------- | ---------------------------------------------- | ------------------------------ | ------------------------------ |
| **Endpoint**         | `http://localhost:8080/offer/admin`            | `http://localhost:8080/user`   | `http://localhost:8080/admin`  |
| **Authentication**   | ✅ Required (admin bearer token)               | ✅ Required                    | ✅ Required                    |
| **Default Limit**    | 10                                             | 10                             | 10                             |
| **Search Parameter** | `search`                                       | `search`                       | `search`                       |
| **Response Format**  | `{ data: [], page, limit, total, totalPages }` | `{ data: [], pagination: {} }` | `{ data: [], pagination: {} }` |

## Sample Response

```json
{
  "data": [
    {
      "_id": "offer123",
      "offer_id": 1001,
      "__v": 0,
      "categories": "Shopping",
      "commission_tracking": "CPS",
      "commissions": ["7%"],
      "countries": "TH",
      "currency": "THB",
      "datetime_created": "2025-01-15T10:00:00Z",
      "datetime_updated": "2025-01-15T10:00:00Z",
      "description": "Created from affiliate feed. Network: Involve Asia.",
      "is_require_approval": 0,
      "logo": "/images/merchant-logos/gadgethub-th.png",
      "merchant_id": 5001,
      "offer_name": "GadgetHub - CPS",
      "offer_name_display": "GadgetHub",
      "tracking_link": "https://example.com/track",
      "tracking_type": "CPS",
      "banner": "/images/merchant-logos/gadgethub-th.png",
      "disabled": false,
      "commission_store": 7,
      "max_cap": null,
      "extra_store": false,
      "policy_category_id": null,
      "custom_terms": null,
      "note_to_user": null,
      "is_global": false
    }
  ],
  "page": 1,
  "limit": 100,
  "total": 1,
  "totalPages": 1
}
```
