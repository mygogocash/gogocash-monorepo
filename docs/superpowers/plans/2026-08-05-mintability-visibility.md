# Mintability Visibility Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show an admin operator which brands cannot mint a cashback link, and why, without them opening each brand.

**Architecture:** The API answers "can this offer mint?" by asking MongoDB, not by reimplementing MongoDB's filter in JavaScript. One shared `ACTIVE_OFFER_FILTER` constant is used by both the mint's query and a supplementary primary-key `$in` query on admin reads, so the authoritative boolean is produced by the same query engine evaluating the same definition. A separate, advisory JS mapping supplies a human-readable `reason` for display only.

**Tech Stack:** NestJS + Mongoose (`apps/api`, tests via **jest**), Next.js + React (`apps/admin`, tests via **vitest** + `@testing-library/react`), TypeScript throughout.

## Global Constraints

- Read-only. No mutation, no new write endpoint, no schema change, no migration. If a step would write to an offer, the step is wrong.
- `apps/api` tests run with **jest**; `apps/admin` tests run with **vitest**. Never mix the runners or their APIs (`jest.fn()` vs `vi.fn()`).
- Admin copy is inline English. `apps/admin` has no i18n dependency and no `useTranslations`; do not add one.
- Do not persist `mintability` on the offer document. It is computed per request.
- `status` may be absent. `{ $nin: [...] }` matches missing fields, so an offer with no `status` is LIVE. 74 production rows are in this state.
- Never widen `PUBLIC_LIST_EXCLUDED_FIELDS_SELECT` or expose `mintability` on a non-admin response.
- Run API tests targeted (`npx jest <path>`), never a bare full-suite `npm test` in `apps/api` — it OOMs and can still exit 0.
- Code blocks below show double-quoted strings because this markdown file is Prettier-formatted with the root config. `apps/api` sources use **single** quotes. Write the code in whichever style the file you are editing already uses, then run that workspace's formatter — do not copy the quote style out of this document.

## File Structure

| File                                                                   | Responsibility                                                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `apps/api/src/offer/active-offer-filter.ts`                            | **Create.** Sole definition of the catalogue liveness rule. No imports, no logic.                       |
| `apps/api/src/offer/mintability.ts`                                    | **Create.** `MintabilityReason`, `Mintability`, and the advisory `reasonFor()` mapping.                 |
| `apps/api/src/offer/mintability.spec.ts`                               | **Create.** Unit tests for `reasonFor()` precedence.                                                    |
| `apps/api/src/offer/offer.service.ts`                                  | **Modify.** Import the constant instead of declaring it; attach `mintability` on admin list + detail.   |
| `apps/api/src/affiliate/affiliate-tracking.service.ts`                 | **Modify.** Replace the three inline clauses (lines 272-274) with the shared constant.                  |
| `apps/api/src/affiliate/affiliate-tracking.service.spec.ts`            | **Modify.** Assert the filter via `objectContaining(ACTIVE_OFFER_FILTER)` rather than restated clauses. |
| `apps/api/test/mintability.e2e-spec.ts`                                | **Create.** Real-Mongo test proving `can_mint` per state.                                               |
| `apps/admin/src/types/api.ts`                                          | **Modify.** Add the `mintability` field to the admin offer type.                                        |
| `apps/admin/src/components/offer/MintabilityBadge.tsx`                 | **Create.** The only place badge copy and colour live.                                                  |
| `apps/admin/src/components/offer/MintabilityBadge.test.tsx`            | **Create.** Render tests per reason.                                                                    |
| `apps/admin/src/components/offer/FormOffer.tsx`                        | **Modify.** Mount badge in the "Info from partner" card.                                                |
| `apps/admin/src/components/offer/OffersTable.tsx`                      | **Modify.** Add a column cell.                                                                          |
| `apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx` | **Modify.** Mount badge inline per row.                                                                 |

---

### Task 1: Extract the shared liveness constant

The rule exists twice today in forms nothing forces to agree: `offer.service.ts:98-102` as a constant, and `affiliate-tracking.service.ts:272-274` inline and hand-written. Everything else in this plan depends on there being one definition. This is the only task that touches the money path.

**Files:**

- Create: `apps/api/src/offer/active-offer-filter.ts`
- Modify: `apps/api/src/offer/offer.service.ts:98-102`
- Modify: `apps/api/src/affiliate/affiliate-tracking.service.ts:272-274`
- Test: `apps/api/src/affiliate/affiliate-tracking.service.spec.ts`

**Interfaces:**

- Consumes: nothing.
- Produces: `ACTIVE_OFFER_FILTER` — a frozen object literal exported from `src/offer/active-offer-filter.ts`, spreadable into any Mongoose filter.

- [ ] **Step 1: Rewrite the existing filter assertion to reference the constant (this is the failing test)**

In `apps/api/src/affiliate/affiliate-tracking.service.spec.ts`, add the import at the top:

```ts
import { ACTIVE_OFFER_FILTER } from "../offer/active-offer-filter";
```

Then replace the existing `expect(offerModel.findOne).toHaveBeenCalledWith({...})` assertion in the test named `validates the exact live provider offer before minting for the authenticated owner` with:

```ts
expect(offerModel.findOne).toHaveBeenCalledWith(
  expect.objectContaining({
    source: "optimise",
    offer_id: 5031,
    merchant_id: 103877,
    ...ACTIVE_OFFER_FILTER,
  }),
);
```

- [ ] **Step 2: Run it and confirm it fails for the right reason**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/affiliate/affiliate-tracking.service.spec.ts -t "validates the exact live provider offer"
```

Expected: FAIL with `Cannot find module '../offer/active-offer-filter'`. That is a module-resolution failure, which is correct at this point — the file does not exist yet. It becomes a real assertion once Step 3 lands.

- [ ] **Step 3: Create the constant**

Create `apps/api/src/offer/active-offer-filter.ts`:

```ts
/**
 * The catalogue's liveness rule — the single definition of "this offer may be
 * served and may mint". Spread into any Mongoose filter.
 *
 * This lives alone, with no imports, because both the customer-facing offer
 * reads and the affiliate mint depend on it and neither may own it. It was
 * previously declared in offer.service.ts AND hand-written inline in
 * affiliate-tracking.service.ts; two copies of the money path's liveness rule
 * that nothing forced to agree.
 *
 * `status` is intentionally matched with $nin rather than an equality on
 * 'approved': legacy rows predate the field, and $nin matches missing fields,
 * so an offer with no status is live. Changing this to a positive match would
 * silently delist a large slice of the catalogue.
 */
export const ACTIVE_OFFER_FILTER = Object.freeze({
  disabled: { $ne: true },
  status: { $nin: ["pending_review", "rejected"] },
  partner_availability: { $ne: "unavailable" },
});
```

- [ ] **Step 4: Point `offer.service.ts` at it**

In `apps/api/src/offer/offer.service.ts`, delete the local declaration at lines 98-102:

```ts
const ACTIVE_OFFER_FILTER = {
  disabled: { $ne: true },
  status: { $nin: ["pending_review", "rejected"] },
  partner_availability: { $ne: "unavailable" },
};
```

and add to the import block instead:

```ts
import { ACTIVE_OFFER_FILTER } from "./active-offer-filter";
```

The six existing `...ACTIVE_OFFER_FILTER` spread sites in this file need no change.

- [ ] **Step 5: Point the mint at it**

In `apps/api/src/affiliate/affiliate-tracking.service.ts`, add the import:

```ts
import { ACTIVE_OFFER_FILTER } from "../offer/active-offer-filter";
```

Replace lines 272-274 inside the `findOne` call so the block reads:

```ts
const offer = await this.offerModel
  .findOne({
    ...sourceFilter,
    offer_id: request.offer_id,
    merchant_id: request.merchant_id,
    ...ACTIVE_OFFER_FILTER,
  })
  .select(
    "source offer_id merchant_id preview_url tracking_link merchant_domains",
  )
  .lean();
```

Leave the `if (!offer)` block below it exactly as it is.

- [ ] **Step 6: Run the whole affiliate suite and the offer suite**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/affiliate/ src/offer/
```

Expected: PASS. The affiliate suite had 39 passing tests before this task; it must still have 39 passing. If the count dropped, a spread-order problem has changed the filter — `ACTIVE_OFFER_FILTER` must come after the identity keys so it cannot be overwritten by them.

- [ ] **Step 7: Typecheck**

Run from the repo root:

```bash
npx tsc -p apps/api/tsconfig.json --noEmit
```

Expected: exit 0.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/offer/active-offer-filter.ts apps/api/src/offer/offer.service.ts apps/api/src/affiliate/affiliate-tracking.service.ts apps/api/src/affiliate/affiliate-tracking.service.spec.ts
git commit -m "refactor(api): give the offer liveness rule one definition"
```

---

### Task 2: The advisory reason mapping

A pure function, no database, no registry instance. Display-only by design: if it is wrong, an operator reads the wrong cause on a badge that is still correctly shown.

**Files:**

- Create: `apps/api/src/offer/mintability.ts`
- Test: `apps/api/src/offer/mintability.spec.ts`

**Interfaces:**

- Consumes: nothing from Task 1.
- Produces:
  - `type MintabilityReason = 'ok' | 'no_provider_for_source' | 'disabled' | 'pending_review' | 'rejected' | 'partner_unavailable'`
  - `type Mintability = { can_mint: boolean; reason: MintabilityReason }`
  - `function reasonFor(offer: MintabilityInput, hasProvider: boolean): MintabilityReason`
  - `type MintabilityInput = { source?: unknown; disabled?: unknown; status?: unknown; partner_availability?: unknown }`

Note `reasonFor` takes a plain `hasProvider` boolean rather than the registry, so it stays free of NestJS dependency injection and is trivially unit-testable. Task 3 supplies the boolean.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/offer/mintability.spec.ts`:

```ts
import { reasonFor } from "./mintability";

describe("reasonFor", () => {
  it("reports ok for a live managed offer", () => {
    expect(reasonFor({ source: "involve", status: "approved" }, true)).toBe(
      "ok",
    );
  });

  // 74 production rows have no `status`. $nin matches missing fields, so Mongo
  // treats these as live — the mapping must agree or the badge contradicts the
  // authoritative boolean on a large slice of the catalogue.
  it("treats a missing status as ok, not pending_review", () => {
    expect(reasonFor({ source: "involve" }, true)).toBe("ok");
  });

  it("names a source with no registered provider", () => {
    expect(reasonFor({ source: "manual", status: "approved" }, false)).toBe(
      "no_provider_for_source",
    );
  });

  // Lazada's exact shape: approved, enabled, and permanently unmintable.
  it("names the pasted-link case even when every curation flag is healthy", () => {
    expect(
      reasonFor(
        {
          source: "manual",
          status: "approved",
          disabled: false,
          partner_availability: "available",
        },
        false,
      ),
    ).toBe("no_provider_for_source");
  });

  it("reports disabled", () => {
    expect(reasonFor({ source: "involve", disabled: true }, true)).toBe(
      "disabled",
    );
  });

  it("reports pending_review", () => {
    expect(
      reasonFor({ source: "involve", status: "pending_review" }, true),
    ).toBe("pending_review");
  });

  it("reports rejected", () => {
    expect(reasonFor({ source: "involve", status: "rejected" }, true)).toBe(
      "rejected",
    );
  });

  it("reports partner_unavailable", () => {
    expect(
      reasonFor(
        { source: "involve", partner_availability: "unavailable" },
        true,
      ),
    ).toBe("partner_unavailable");
  });

  // Precedence: no_provider_for_source is the only cause whose remedy is not
  // "flip a flag on this row", so it must win over every flag-based reason.
  it("ranks no_provider_for_source above disabled when both apply", () => {
    expect(reasonFor({ source: "manual", disabled: true }, false)).toBe(
      "no_provider_for_source",
    );
  });

  it("ranks disabled above partner_unavailable when both apply", () => {
    expect(
      reasonFor(
        {
          source: "involve",
          disabled: true,
          partner_availability: "unavailable",
        },
        true,
      ),
    ).toBe("disabled");
  });

  it("does not throw on a missing source", () => {
    expect(reasonFor({}, false)).toBe("no_provider_for_source");
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/offer/mintability.spec.ts
```

Expected: FAIL with `Cannot find module './mintability'`.

- [ ] **Step 3: Write the implementation**

Create `apps/api/src/offer/mintability.ts`:

```ts
/** Why an offer cannot mint, or 'ok'. Advisory and display-only. */
export type MintabilityReason =
  | "ok"
  | "no_provider_for_source"
  | "disabled"
  | "pending_review"
  | "rejected"
  | "partner_unavailable";

/**
 * `can_mint` is authoritative — it comes from MongoDB evaluating
 * ACTIVE_OFFER_FILTER, the same definition the mint uses. `reason` is advisory:
 * a wrong reason mislabels a visible badge, whereas a wrong boolean would hide
 * the badge entirely, which is the invisible-failure mode this exists to stop.
 */
export type Mintability = { can_mint: boolean; reason: MintabilityReason };

/** The subset of an offer the reason mapping reads. */
export type MintabilityInput = {
  source?: unknown;
  disabled?: unknown;
  status?: unknown;
  partner_availability?: unknown;
};

/**
 * Total: every input maps to some reason. An unrecognised or absent `source`
 * yields 'no_provider_for_source' rather than throwing, so a malformed row
 * degrades to a visible warning instead of a 500 on the admin list.
 *
 * Order is deliberate. 'no_provider_for_source' ranks first because it is the
 * only cause an operator cannot fix by flipping a flag on this row — it needs a
 * managed integration attached. 'partner_unavailable' ranks last because it is
 * partner-driven and self-heals on the next successful sync.
 */
export function reasonFor(
  offer: MintabilityInput,
  hasProvider: boolean,
): MintabilityReason {
  if (!hasProvider) return "no_provider_for_source";
  if (offer.disabled === true) return "disabled";
  if (offer.status === "pending_review") return "pending_review";
  if (offer.status === "rejected") return "rejected";
  if (offer.partner_availability === "unavailable") {
    return "partner_unavailable";
  }
  return "ok";
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/offer/mintability.spec.ts
```

Expected: PASS, 11 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/offer/mintability.ts apps/api/src/offer/mintability.spec.ts
git commit -m "feat(api): map an offer to why it cannot mint"
```

---

### Task 3: Attach `mintability` to admin offer reads

The authoritative half. One supplementary primary-key query per admin page, using the Task 1 constant.

**Files:**

- Modify: `apps/api/src/offer/offer.service.ts` (admin list assembly near line 845, and `findOne` detail path)
- Create: `apps/api/test/mintability.e2e-spec.ts`

**Interfaces:**

- Consumes: `ACTIVE_OFFER_FILTER` (Task 1); `reasonFor`, `Mintability` (Task 2); `AffiliateProviderRegistry.providerFor(source: string)` from `src/affiliate/affiliate-provider.registry.ts`, which returns a provider or `null`.
- Produces: a private method `attachMintability<T>(offers: T[]): Promise<(T & { mintability: Mintability })[]>` on `OfferService`, and the `mintability` field on admin list and detail responses.

- [ ] **Step 1: Write the failing real-Mongo test**

Create `apps/api/test/mintability.e2e-spec.ts`. This follows the existing convention in `apps/api/test/mycashback-link-index.e2e-spec.ts`: it runs only when `MONGO_URI` is set, and uses its own collection so it never touches another suite's data.

```ts
import mongoose, { Model } from "mongoose";
import { Offer, OfferSchema } from "../src/offer/schemas/offer.schema";
import { ACTIVE_OFFER_FILTER } from "../src/offer/active-offer-filter";

/**
 * Proves `can_mint` against a REAL MongoDB. The whole point of computing it
 * with a query rather than a JavaScript predicate is that Mongo does the
 * evaluating; a mocked model would test our reimplementation of Mongo instead
 * of Mongo, which is exactly the drift this design avoids.
 *
 * The behaviour no mock reproduces: `{ $nin: [...] }` MATCHES a document whose
 * field is absent. 74 production rows have no `status`, and they are live.
 *
 * Runs only when MONGO_URI is set (locally: `npm run e2e:up` at the repo root,
 * then `MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e -w gogocash-api`).
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite("ACTIVE_OFFER_FILTER liveness — real Mongo", () => {
  let connection: mongoose.Connection;
  let offerModel: Model<Offer>;
  let seq = 0;

  function newOffer(overrides: Record<string, unknown>) {
    seq += 1;
    return {
      offer_id: 900000 + seq,
      merchant_id: 900000 + seq,
      offer_name: `mintability-fixture-${seq}`,
      source: "involve",
      preview_url: "https://merchant.example",
      tracking_link: "https://tracking.example/c/1",
      ...overrides,
    };
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    offerModel = connection.model<Offer>(
      "MintabilityFixtureOffer",
      OfferSchema,
      `mintability_fixture_offers_${Date.now()}`,
    );
  });

  afterAll(async () => {
    await offerModel.collection.drop().catch(() => undefined);
    await connection.close();
  });

  async function isLive(overrides: Record<string, unknown>) {
    const created = await offerModel.create(newOffer(overrides));
    const hit = await offerModel
      .findOne({ _id: { $in: [created._id] }, ...ACTIVE_OFFER_FILTER })
      .select("_id")
      .lean();
    return hit !== null;
  }

  it("counts an approved, enabled offer as live", async () => {
    await expect(isLive({ status: "approved", disabled: false })).resolves.toBe(
      true,
    );
  });

  it("counts an offer with NO status as live", async () => {
    await expect(isLive({ disabled: false })).resolves.toBe(true);
  });

  it("excludes a disabled offer", async () => {
    await expect(isLive({ status: "approved", disabled: true })).resolves.toBe(
      false,
    );
  });

  it("excludes a pending_review offer", async () => {
    await expect(isLive({ status: "pending_review" })).resolves.toBe(false);
  });

  it("excludes a rejected offer", async () => {
    await expect(isLive({ status: "rejected" })).resolves.toBe(false);
  });

  it("excludes an offer the partner marked unavailable", async () => {
    await expect(
      isLive({ status: "approved", partner_availability: "unavailable" }),
    ).resolves.toBe(false);
  });

  // Lazada's shape: passes every liveness clause. can_mint must still be false,
  // and that half comes from the provider registry, not from this query.
  it("counts a source:manual offer as LIVE — liveness alone is not mintability", async () => {
    await expect(
      isLive({ source: "manual", status: "approved", disabled: false }),
    ).resolves.toBe(true);
  });
});
```

- [ ] **Step 2: Run it and confirm the suite skips without Mongo, then passes with it**

Run from `apps/api` with no Mongo:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest --config ./test/jest-e2e.json test/mintability.e2e-spec.ts
```

Expected: the suite is SKIPPED (0 failures). Now start Mongo from the repo root and run it for real:

```bash
npm run e2e:up
```

Then from `apps/api`:

```bash
MONGO_URI=mongodb://localhost:27017/inttest NODE_OPTIONS="--experimental-vm-modules" npx jest --config ./test/jest-e2e.json test/mintability.e2e-spec.ts
```

Expected: PASS, 7 tests. If `counts an offer with NO status as live` fails, `ACTIVE_OFFER_FILTER` has been changed to a positive `status` match and Task 1 must be revisited.

- [ ] **Step 3: Inject the provider registry into `OfferService`**

No module change is needed. `OfferModule` already imports `AffiliateModule` (`offer.module.ts:79`), and `AffiliateModule` already exports `AffiliateProviderRegistry` (`affiliate.module.ts:63`), so the registry is injectable as-is.

Add these imports to `apps/api/src/offer/offer.service.ts`:

```ts
import { AffiliateProviderRegistry } from "../affiliate/affiliate-provider.registry";
import { ACTIVE_OFFER_FILTER } from "./active-offer-filter";
import {
  type Mintability,
  type MintabilityInput,
  reasonFor,
} from "./mintability";
```

and add one parameter to the end of the existing constructor parameter list:

```ts
private readonly affiliateProviders: AffiliateProviderRegistry,
```

Do not edit `offer.module.ts`. If boot fails here, the cause is an import cycle rather than a missing provider — stop and report it rather than restructuring modules inside this task.

- [ ] **Step 4: Add the `attachMintability` method**

Add this private method to `OfferService` in `apps/api/src/offer/offer.service.ts`:

```ts
/**
 * Resolves `can_mint` by asking Mongo which of these ids satisfy the shared
 * liveness rule, then ANDing that with a registered provider for the row's
 * source. The registry half cannot be expressed as a Mongo filter, so it is
 * evaluated here against the same registry the mint injects.
 *
 * One primary-key $in lookup per admin page. If it throws, the caller keeps the
 * offers and drops the field: a missing badge is recoverable, an unusable
 * Brands screen is not.
 */
private async attachMintability<T extends { _id: unknown }>(
  offers: T[],
): Promise<(T & { mintability?: Mintability })[]> {
  if (!offers.length) return offers;
  let liveIds = new Set<string>();
  try {
    const live = await this.offerModel
      .find({
        _id: { $in: offers.map((o) => o._id) },
        ...ACTIVE_OFFER_FILTER,
      })
      .select('_id')
      .lean();
    liveIds = new Set(live.map((row) => String(row._id)));
  } catch {
    return offers;
  }
  return offers.map((offer) => {
    const source = String(
      (offer as { source?: unknown }).source ?? '',
    );
    const hasProvider = this.affiliateProviders.providerFor(source) !== null;
    const isLive = liveIds.has(String(offer._id));
    return {
      ...offer,
      mintability: {
        can_mint: isLive && hasProvider,
        reason: reasonFor(offer as MintabilityInput, hasProvider),
      },
    };
  });
}
```

- [ ] **Step 5: Call it on both admin read paths**

Two call sites, and **both are required**. The brand edit screen fetches a single offer from `GET /offer/admin/:id` (`BrandDetailRouteClient.tsx:38`), not from the list payload, so attaching to the list alone would leave the badge permanently invisible on the very screen that most needs it.

**5a — the admin list.** The assembly currently reads:

```ts
const presentedData = await this.projectLinkedBrandPresentation(rankedData);
const total = await this.offerModel.countDocuments(filter);
```

Change it so the field is attached only for admin callers:

```ts
const presented = await this.projectLinkedBrandPresentation(rankedData);
const presentedData = admin
  ? await this.attachMintability(presented)
  : presented;
const total = await this.offerModel.countDocuments(filter);
```

**5b — the admin detail route.** `findOneAdmin` at `offer.service.ts:1016` serves `offer.controller.ts:346`. Wrap its return value so the single offer carries the field:

```ts
const [withMintability] = await this.attachMintability([offer]);
return withMintability;
```

Adapt to that method's existing return shape — if it returns `{ data: offer }` or similar, attach to the inner offer and keep the envelope unchanged.

**Do not touch `findOne` at line 997.** That path serves customers, and `mintability` must never appear on a non-admin response.

- [ ] **Step 6: Run the offer and affiliate suites plus the boot test**

Run from `apps/api`:

```bash
NODE_OPTIONS="--experimental-vm-modules" npx jest src/offer/ src/affiliate/ && NODE_OPTIONS="--experimental-vm-modules" npx jest --config ./test/jest-e2e.json test/modules.e2e-spec.ts
```

Expected: PASS. `modules.e2e-spec.ts` is the guard for the dependency-injection change in Step 3 — if the new constructor parameter cannot be resolved, it fails here rather than in production.

- [ ] **Step 7: Typecheck**

Run from the repo root:

```bash
npx tsc -p apps/api/tsconfig.json --noEmit
```

Expected: exit 0.

- [ ] **Step 8: Commit**

```bash
git add apps/api/src/offer/offer.service.ts apps/api/src/offer/offer.module.ts apps/api/test/mintability.e2e-spec.ts
git commit -m "feat(api): tell admin which offers cannot mint"
```

---

### Task 4: The badge component

**Files:**

- Create: `apps/admin/src/components/offer/MintabilityBadge.tsx`
- Create: `apps/admin/src/components/offer/MintabilityBadge.test.tsx`
- Modify: `apps/admin/src/types/api.ts`

**Interfaces:**

- Consumes: the `mintability` field shape from Task 3.
- Produces:
  - `type MintabilityReason` and `type Mintability` exported from `apps/admin/src/types/api.ts`
  - `<MintabilityBadge mintability={...} />`, rendering `null` when `mintability` is undefined or `can_mint` is true.

- [ ] **Step 1: Add the types to the admin contract**

In `apps/admin/src/types/api.ts`, add:

```ts
export type MintabilityReason =
  | "ok"
  | "no_provider_for_source"
  | "disabled"
  | "pending_review"
  | "rejected"
  | "partner_unavailable";

export type Mintability = { can_mint: boolean; reason: MintabilityReason };
```

Then add `mintability?: Mintability;` to the admin offer type in that file — the type used by `OffersTable` and `FormOffer`. It is optional because the API drops the field when its supplementary query fails.

- [ ] **Step 2: Write the failing test**

Create `apps/admin/src/components/offer/MintabilityBadge.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MintabilityBadge from "./MintabilityBadge";

describe("MintabilityBadge", () => {
  it("renders nothing when the offer can mint", () => {
    const { container } = render(
      <MintabilityBadge mintability={{ can_mint: true, reason: "ok" }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the field is absent", () => {
    const { container } = render(<MintabilityBadge />);
    expect(container).toBeEmptyDOMElement();
  });

  it("names the pasted-link case and its remedy", () => {
    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "no_provider_for_source" }}
      />,
    );
    expect(screen.getByText(/cannot mint/i)).toBeTruthy();
    expect(screen.getByText(/attach a partner campaign/i)).toBeTruthy();
  });

  it("distinguishes disabled from pending review", () => {
    const { unmount } = render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "disabled" }}
      />,
    );
    expect(screen.getByText(/disabled/i)).toBeTruthy();
    unmount();

    render(
      <MintabilityBadge
        mintability={{ can_mint: false, reason: "pending_review" }}
      />,
    );
    expect(screen.getByText(/pending review/i)).toBeTruthy();
  });

  it("renders a badge for every non-ok reason", () => {
    const reasons = [
      "no_provider_for_source",
      "disabled",
      "pending_review",
      "rejected",
      "partner_unavailable",
    ] as const;
    for (const reason of reasons) {
      const { container, unmount } = render(
        <MintabilityBadge mintability={{ can_mint: false, reason }} />,
      );
      expect(container).not.toBeEmptyDOMElement();
      unmount();
    }
  });
});
```

- [ ] **Step 3: Run it and confirm it fails**

Run from `apps/admin`:

```bash
npx vitest run src/components/offer/MintabilityBadge.test.tsx
```

Expected: FAIL — cannot resolve `./MintabilityBadge`.

- [ ] **Step 4: Write the component**

Create `apps/admin/src/components/offer/MintabilityBadge.tsx`:

```tsx
import type { Mintability, MintabilityReason } from "@/types/api";

/**
 * The only place mintability copy lives. Admin has no i18n dependency, so these
 * are inline literals like every other admin string.
 *
 * Each label names the remedy, not just the symptom — a generic "cannot mint"
 * warning would reproduce the conflation that made this class of breakage take a
 * full session to diagnose.
 */
const COPY: Record<
  Exclude<MintabilityReason, "ok">,
  { label: string; detail: string }
> = {
  no_provider_for_source: {
    label: "Cannot mint — manual integration",
    detail:
      "Created from a pasted tracking URL, so it has no partner network. Click-outs will always fail. Fix: attach a partner campaign.",
  },
  disabled: {
    label: "Cannot mint — disabled",
    detail: "This offer is disabled. Enable it to serve click-outs.",
  },
  pending_review: {
    label: "Cannot mint — pending review",
    detail: "Awaiting curation approval before it can serve click-outs.",
  },
  rejected: {
    label: "Cannot mint — rejected",
    detail: "Rejected during curation and will not serve click-outs.",
  },
  partner_unavailable: {
    label: "Cannot mint — partner unavailable",
    detail:
      "The partner marked this campaign unavailable. It should recover on the next successful sync.",
  },
};

export default function MintabilityBadge({
  mintability,
}: {
  mintability?: Mintability;
}) {
  if (!mintability || mintability.can_mint) return null;
  if (mintability.reason === "ok") return null;
  const copy = COPY[mintability.reason];
  if (!copy) return null;
  return (
    <span
      title={copy.detail}
      className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 ring-1 ring-amber-200 ring-inset dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30"
    >
      <span aria-hidden="true">⚠</span>
      {copy.label}
    </span>
  );
}
```

The `COPY` record is keyed by `Exclude<MintabilityReason, 'ok'>`, so adding a reason to the union in `types/api.ts` without adding copy here is a compile error rather than a blank badge.

- [ ] **Step 5: Run the test and confirm it passes**

Run from `apps/admin`:

```bash
npx vitest run src/components/offer/MintabilityBadge.test.tsx
```

Expected: PASS, 5 tests.

- [ ] **Step 6: Check the dark-pair lint rule**

This repo has a lint rule requiring dark-mode counterparts for colour utilities. Run from `apps/admin`:

```bash
npm run lint
```

Expected: no findings for `MintabilityBadge.tsx`. If it reports a missing dark pair, add the matching `dark:` class rather than removing the light one.

- [ ] **Step 7: Commit**

```bash
git add apps/admin/src/types/api.ts apps/admin/src/components/offer/MintabilityBadge.tsx apps/admin/src/components/offer/MintabilityBadge.test.tsx
git commit -m "feat(admin): badge naming why a brand cannot mint"
```

---

### Task 5: Mount the badge on all three surfaces

**Files:**

- Modify: `apps/admin/src/components/offer/FormOffer.tsx` (the "Info from partner" card, near line 1135)
- Modify: `apps/admin/src/components/offer/OffersTable.tsx` (header row near line 448, body cells below it)
- Modify: `apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx`

**Interfaces:**

- Consumes: `<MintabilityBadge mintability={...} />` (Task 4) and the `mintability` field on each offer (Task 3).
- Produces: no new exports.

- [ ] **Step 1: Write the failing test for the table column**

Create `apps/admin/src/components/offer/OffersTable.mintability.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MintabilityBadge from "./MintabilityBadge";

/**
 * The column's contract: an unmintable row shows the badge, a healthy row shows
 * nothing. Asserted through the badge rather than OffersTable's full prop
 * surface, which needs extensive fixtures unrelated to this feature.
 */
describe("offers table mintability column", () => {
  it("shows a warning for an unmintable row", () => {
    render(
      <table>
        <tbody>
          <tr>
            <td>
              <MintabilityBadge
                mintability={{
                  can_mint: false,
                  reason: "no_provider_for_source",
                }}
              />
            </td>
          </tr>
        </tbody>
      </table>,
    );
    expect(screen.getByText(/cannot mint/i)).toBeTruthy();
  });

  it("shows nothing for a healthy row", () => {
    render(
      <table>
        <tbody>
          <tr>
            <td data-testid="cell">
              <MintabilityBadge
                mintability={{ can_mint: true, reason: "ok" }}
              />
            </td>
          </tr>
        </tbody>
      </table>,
    );
    expect(screen.getByTestId("cell")).toBeEmptyDOMElement();
  });
});
```

- [ ] **Step 2: Run it and confirm it passes already**

Run from `apps/admin`:

```bash
npx vitest run src/components/offer/OffersTable.mintability.test.tsx
```

Expected: PASS. This test pins the column's contract; it passes on Task 4's component alone. It is the regression guard for Steps 3-5, which have no cheap render test of their own.

- [ ] **Step 3: Add the column to `OffersTable.tsx`**

Add the import:

```tsx
import MintabilityBadge from "./MintabilityBadge";
```

Add one header cell after the existing brand/name column in the `<thead>` block (the `<tr>` at line 449), matching the sibling cells' classes exactly:

```tsx
<th className="px-4 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase sm:px-6 dark:text-gray-400">
  Mintable
</th>
```

**This table has TWO body row templates**, a grouped-brand row at line 498 and a variant row at line 569. Add the cell to **both**, in the same column position as the header, or the table misaligns for one of the two. The row variable in the `offers.map((offer, index) => {` callback at line 474 is named `offer`; inside the variant loop `group.variants.map((v) => {` at line 549 it is named `v`.

Grouped row cell:

```tsx
<td className="px-4 py-3 sm:px-6">
  <MintabilityBadge mintability={offer.mintability} />
</td>
```

Variant row cell:

```tsx
<td className="px-4 py-3 sm:px-6">
  <MintabilityBadge mintability={v.mintability} />
</td>
```

After editing, count the `<th>` cells and the `<td>` cells in each body template. All three counts must be equal.

- [ ] **Step 4: Mount it in the "Info from partner" card**

In `apps/admin/src/components/offer/FormOffer.tsx`, add the import:

```tsx
import MintabilityBadge from "./MintabilityBadge";
```

The "Info from partner" card begins near line 1135. Render the badge directly beneath that card's heading and above its partner fields, so the warning appears before the fields that make the brand look configured:

```tsx
<MintabilityBadge mintability={offer.mintability} />
```

Use the prop or state variable this component already holds the offer in.

- [ ] **Step 5: Mount it in missing conversions**

In `apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx`, add the import:

```tsx
import MintabilityBadge from "../offer/MintabilityBadge";
```

Render `<MintabilityBadge mintability={row.offer?.mintability} />` inline on each row, next to the brand name, using whatever the row's offer reference is called. If the missing-orders payload does not carry the offer's `mintability`, do NOT add a new API call for it — leave this surface out, note it in the commit message, and raise it as a follow-up. The other two surfaces are the ones that matter.

- [ ] **Step 6: Run the admin test suite and lint**

Run from `apps/admin`:

```bash
npx vitest run && npm run lint
```

Expected: PASS with no new findings. If `MissingOrdersManagement.test.tsx` fails on a changed row shape, update that fixture rather than reverting the badge.

- [ ] **Step 7: Typecheck admin**

Run from the repo root:

```bash
npx tsc -p apps/admin/tsconfig.json --noEmit
```

Expected: exit 0.

- [ ] **Step 8: Verify in the running app**

Start the admin dev server and confirm the badge renders on a real unmintable brand. Lazada (`_id 6a5ee0caa19f58525d294a2d`) is a live example and should show **Cannot mint — manual integration**. A healthy managed brand must show nothing at all. Capture a screenshot of both for the PR.

- [ ] **Step 9: Commit**

```bash
git add apps/admin/src/components/offer/OffersTable.tsx apps/admin/src/components/offer/OffersTable.mintability.test.tsx apps/admin/src/components/offer/FormOffer.tsx apps/admin/src/components/missing-orders/MissingOrdersManagement.tsx
git commit -m "feat(admin): surface mintability on brand edit, brands list, and missing conversions"
```

---

## Definition of done

- `npx tsc -p apps/api/tsconfig.json --noEmit` and `npx tsc -p apps/admin/tsconfig.json --noEmit` both exit 0.
- `npx jest src/offer/ src/affiliate/` passes in `apps/api`; the affiliate suite still reports its pre-existing 39 tests.
- `npx jest --config ./test/jest-e2e.json test/mintability.e2e-spec.ts` passes with `MONGO_URI` set, and skips cleanly without it.
- `npx vitest run` passes in `apps/admin`; `npm run lint` is clean in both workspaces.
- A screenshot shows the badge on Lazada and its absence on a healthy managed brand.
- `GET /offer/admin/:id` returns `mintability` — verify directly, because the brand edit badge depends on the detail route and not on the list payload. `GET /offer/:id` (the customer path) must NOT return it.
- No offer document was written at any point.

## Known follow-ups

- **Spec 2 — integration manager.** The panel that lets an operator attach a managed campaign and retire the manual row, plus route/country control. Until it ships, this plan makes the problem visible but not fixable from admin.
- If Task 5 Step 5 found no `mintability` on the missing-orders payload, that surface needs its own small API change.
