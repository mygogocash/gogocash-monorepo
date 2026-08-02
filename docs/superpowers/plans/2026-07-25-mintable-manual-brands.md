# Mintable Manual Brands Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let an admin hand-enter a brand that is not in any affiliate feed, and have customer taps on it mint **per-user** tracking links exactly like synced brands do — so every conversion is attributable to the buyer.

**Architecture:** Hand-entered brands are created with `offer_id = merchant_id = Date.now()` (`apps/api/src/offer/offer.service.ts:1114-1119`). Those are placeholder integers with no meaning to any affiliate network, which is why a manual brand can never mint and every tap falls through to the anonymous `tracking_link`. This plan replaces the placeholders with the network's **real** `offer_id`/`merchant_id`, entered by the admin from the same partner dashboard page where they generate the link, verified against the network before save, and gated so a manual brand cannot go live until minting is proven to work. The existing mint path (`POST /involve/create-affiliate` → `/deeplink/generate`) then works unchanged.

**Tech Stack:** NestJS 11, Mongoose 9, Jest + @swc/jest; admin UI is React (`apps/admin`).

## Why this plan exists (decision trail)

The original request was "let admin paste a tracking link from Involve Asia and have the system track from there." Investigation showed:

1. **The paste field already ships** — `POST /offer` *requires* `affiliate_tracking_link` (`offer.service.ts:1065-1070`, UI `apps/admin/src/components/offer/CreateBrandForm.tsx:741-754`), and `PATCH /admin/update-offer/:id` writes `tracking_link` (`apps/api/src/admin/dto/update-admin.dto.ts:329`). So the ask was never "build a field."
2. **A pasted link cannot attribute.** It carries whatever `aff_sub` the partner dashboard produced — never `user_id:<24-hex>`, the only form `parseUserIdFromAffSub1` accepts (`apps/api/src/withdraw/conversion-user-id.util.ts:10-18`). Every conversion through it is unattributable, and would be quarantined by Task 1 of `2026-07-25-tracking-link-attribution-hardening.md`.
3. **The blocker is the ids, not the link.** Synced brands get real network ids from the feed (`involve.service.ts:527-528`) and already mint per-user on every tap. Only hand-entered brands get `Date.now()` — verified: that call appears exactly once in the file (`offer.service.ts:1114`).

**Product decisions taken (do not re-litigate):**
- Scope is **hand-entered brands only** (`source: 'manual'`). Brands already in the Involve sync need nothing — pasting a link for them would *degrade* attribution from per-user to anonymous.
- **Every conversion must be user-attributed before a brand goes live.** For manual brands that becomes a concrete launch gate (Task 3), which is where the requirement is actually enforceable — as opposed to removing the app's global anonymous fallback, which is a separate, larger revenue-risk decision and is **not** in scope here.
- The admin enters the network ids **alongside** the link, from the same dashboard screen. This is a change of label, not of workflow difficulty.

## Global Constraints

- `offer_id` is unique only **per source** (`OfferSchema.index({ source: 1, offer_id: 1 }, { unique: true })`, `offer.schema.ts:350`). Manual offers move from a `Date.now()` namespace into the **network's** namespace, so a real id may now collide with a synced row **of the same source**. Every write path must handle the duplicate-key error explicitly rather than 500.
- Do not change how tracking links are minted. This plan makes manual brands *eligible* for the existing mint; it adds no new mint code.
- Do not remove or weaken the app's anonymous fallback. Out of scope per the decision above.
- No new Mongo index — reuse `{ source, offer_id }`.
- Test runner: `npm test -w gogocash-api -- <path>` / `npm test -w gogocash-admin -- <path>`.
- **Money-adjacent (R1).** These ids determine whether a purchase is attributable. Announce and log; rollback is `git revert` plus re-disabling any brand enabled in the interim.
- Commit at green; never commit red.

## Interaction with the other two plans

| Plan | Relationship |
|---|---|
| `2026-07-25-tracking-link-attribution-hardening.md` | **Complementary, no conflict.** Its Task 1 quarantines unattributable conversions; this plan removes the *cause* for manual brands. Its Task 6 Step 7 adds write-time URL validation on `tracking_link`, which this plan's forms rely on — prefer landing that first. Its `unattributed_manual_link` quarantine reason is the metric that shows this plan working (count should fall toward zero). |
| `2026-07-25-branded-shop-urls.md` | Independent. A manual brand needs a `brand_slug` to get a readable URL, unrelated to minting. |

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `apps/api/src/offer/manual-network-identity.ts` *(new)* | Parse + validate the admin-entered id pair | 1 |
| `apps/api/src/offer/offer.service.ts` | Use real ids instead of `Date.now()` | 1 |
| `apps/api/src/offer/dto/create-manual-offer.dto.ts` *(new)* | Give `POST /offer` a real DTO | 1 |
| `apps/api/src/offer/offer.controller.ts` | Apply the DTO | 1 |
| `apps/api/src/offer/network-offer-verifier.ts` *(new)* | Confirm the id pair exists upstream before save | 2 |
| `apps/api/src/offer/manual-offer-launch-gate.ts` *(new)* | Block enabling a brand with placeholder ids | 3 |
| `apps/admin/src/components/offer/CreateBrandForm.tsx` | Two new id inputs | 4 |
| `apps/admin/src/components/offer/FormOffer.tsx` | Same, on edit | 4 |
| `apps/api/scripts/audit-manual-offer-identity.ts` *(new)* | Report existing placeholder-id brands | 5 |

---

### Task 1: Accept the network's real ids instead of a timestamp

**Files:**
- Create: `apps/api/src/offer/manual-network-identity.ts` + `.spec.ts`
- Create: `apps/api/src/offer/dto/create-manual-offer.dto.ts`
- Modify: `apps/api/src/offer/offer.service.ts`
- Modify: `apps/api/src/offer/offer.controller.ts`

**Interfaces:**
- Produces: `PLACEHOLDER_IDENTITY_SENTINEL = 0` — the explicit "no real identity" marker replacing `Date.now()`.
- Produces: `parseManualNetworkIdentity(body: Record<string, unknown>): { offerId: number; merchantId: number; isPlaceholder: boolean }` — reads `network_offer_id` / `network_merchant_id`; returns the sentinel pair with `isPlaceholder: true` when either is absent, so a brand can still be *drafted* without them and only blocked at launch (Task 3).

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/offer/manual-network-identity.spec.ts`:

```ts
import {
  parseManualNetworkIdentity,
  PLACEHOLDER_IDENTITY_SENTINEL,
} from './manual-network-identity';

describe('parseManualNetworkIdentity', () => {
  it('given both ids > returns them as numbers', () => {
    expect(
      parseManualNetworkIdentity({
        network_offer_id: '4242',
        network_merchant_id: '8888',
      }),
    ).toEqual({ offerId: 4242, merchantId: 8888, isPlaceholder: false });
  });

  it('given numeric ids > accepts them without string coercion issues', () => {
    expect(
      parseManualNetworkIdentity({
        network_offer_id: 4242,
        network_merchant_id: 8888,
      }),
    ).toEqual({ offerId: 4242, merchantId: 8888, isPlaceholder: false });
  });

  it('given neither id > returns the placeholder sentinel, not a timestamp', () => {
    const result = parseManualNetworkIdentity({});
    expect(result.isPlaceholder).toBe(true);
    expect(result.offerId).toBe(PLACEHOLDER_IDENTITY_SENTINEL);
    expect(result.merchantId).toBe(PLACEHOLDER_IDENTITY_SENTINEL);
  });

  it('given only one id > treats the pair as placeholder rather than half-real', () => {
    expect(
      parseManualNetworkIdentity({ network_offer_id: '4242' }).isPlaceholder,
    ).toBe(true);
  });

  it('given a non-numeric id > rejects it', () => {
    expect(() =>
      parseManualNetworkIdentity({
        network_offer_id: 'abc',
        network_merchant_id: '8888',
      }),
    ).toThrow(/network_offer_id/i);
  });

  it('given a zero id > rejects it, since zero is the placeholder sentinel', () => {
    expect(() =>
      parseManualNetworkIdentity({
        network_offer_id: '0',
        network_merchant_id: '8888',
      }),
    ).toThrow(/network_offer_id/i);
  });

  it('given a negative or fractional id > rejects it', () => {
    expect(() =>
      parseManualNetworkIdentity({
        network_offer_id: '-1',
        network_merchant_id: '8888',
      }),
    ).toThrow();
    expect(() =>
      parseManualNetworkIdentity({
        network_offer_id: '1.5',
        network_merchant_id: '8888',
      }),
    ).toThrow();
  });

  it('never returns a timestamp-shaped id when ids are absent', () => {
    // Date.now() is ~1.7e12; the sentinel must be unmistakably not that.
    expect(parseManualNetworkIdentity({}).offerId).toBeLessThan(1000);
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/offer/manual-network-identity.spec.ts`
Expected: FAIL — `Cannot find module './manual-network-identity'`.

- [ ] **Step 3: Implement the parser**

Create `apps/api/src/offer/manual-network-identity.ts`:

```ts
import { BadRequestException } from '@nestjs/common';

/**
 * Explicit "this brand has no real network identity yet" marker.
 *
 * Replaces the previous `Date.now()` placeholder, which was actively harmful:
 * a timestamp is indistinguishable from a real network id, so nothing could
 * detect that a manual brand was unmintable — every tap silently fell through
 * to the anonymous tracking link. Zero is queryable, and the launch gate
 * (manual-offer-launch-gate.ts) refuses to publish a brand carrying it.
 */
export const PLACEHOLDER_IDENTITY_SENTINEL = 0;

function parseNetworkId(value: unknown, field: string): number {
  const parsed = typeof value === 'number' ? value : Number(String(value).trim());
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new BadRequestException(
      `${field} must be a positive integer from the affiliate network`,
    );
  }
  return parsed;
}

export function parseManualNetworkIdentity(body: Record<string, unknown>): {
  offerId: number;
  merchantId: number;
  isPlaceholder: boolean;
} {
  const rawOffer = body.network_offer_id;
  const rawMerchant = body.network_merchant_id;
  const hasOffer = rawOffer !== undefined && rawOffer !== null && rawOffer !== '';
  const hasMerchant =
    rawMerchant !== undefined && rawMerchant !== null && rawMerchant !== '';

  // A half-supplied pair is a placeholder, not a partial identity — minting
  // needs both, so accepting one would create a brand that looks ready and
  // fails at the customer's first tap.
  if (!hasOffer || !hasMerchant) {
    return {
      offerId: PLACEHOLDER_IDENTITY_SENTINEL,
      merchantId: PLACEHOLDER_IDENTITY_SENTINEL,
      isPlaceholder: true,
    };
  }

  return {
    offerId: parseNetworkId(rawOffer, 'network_offer_id'),
    merchantId: parseNetworkId(rawMerchant, 'network_merchant_id'),
    isPlaceholder: false,
  };
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/offer/manual-network-identity.spec.ts`
Expected: PASS (8 tests).

- [ ] **Step 5: Write the failing test for the create path**

Add to `apps/api/src/offer/offer.service.spec.ts`, matching that file's existing service-construction helper:

```ts
  describe('createAdminOffer > network identity', () => {
    const base = {
      brand_name: 'Hand Entered Co',
      affiliate_tracking_link: 'https://invol.co/aff_m?offer_id=4242',
      affiliate_network_id: 'involve_asia',
    };

    it('given real network ids > persists them, not a timestamp', async () => {
      const { service, created } = buildOfferService();
      await service.createAdminOffer({
        ...base,
        network_offer_id: '4242',
        network_merchant_id: '8888',
      });
      expect(created[0].offer_id).toBe(4242);
      expect(created[0].merchant_id).toBe(8888);
    });

    it('given no network ids > persists the placeholder sentinel and stays disabled', async () => {
      const { service, created } = buildOfferService();
      await service.createAdminOffer(base);
      expect(created[0].offer_id).toBe(0);
      expect(created[0].merchant_id).toBe(0);
      expect(created[0].disabled).toBe(true);
    });

    it('given no network ids > never persists a timestamp-shaped id', async () => {
      const { service, created } = buildOfferService();
      await service.createAdminOffer(base);
      expect(created[0].offer_id).toBeLessThan(1000);
    });

    it('given a duplicate real id for the same source > surfaces a clear conflict', async () => {
      const { service } = buildOfferService({ duplicateKey: true });
      await expect(
        service.createAdminOffer({
          ...base,
          network_offer_id: '4242',
          network_merchant_id: '8888',
        }),
      ).rejects.toThrow(/already exists|conflict/i);
    });

    it('given real ids > still derives lookup_value from the brand name', async () => {
      const { service, created } = buildOfferService();
      await service.createAdminOffer({
        ...base,
        network_offer_id: '4242',
        network_merchant_id: '8888',
      });
      expect(created[0].lookup_value).toBeTruthy();
      expect(created[0].lookup_value).not.toContain('brand_0');
    });
  });
```

- [ ] **Step 6: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/offer/offer.service.spec.ts`
Expected: FAIL — `offer_id` is a `Date.now()` value.

- [ ] **Step 7: Wire it into `createAdminOffer`**

In `apps/api/src/offer/offer.service.ts`, import the parser, then replace `const manualId = Date.now();` (`:1114`) with:

```ts
        const identity = parseManualNetworkIdentity(body);
```

Replace the two id fields (`:1118-1119`):

```ts
          offer_id: identity.offerId,
          merchant_id: identity.merchantId,
```

`lookup_value` (`:1126-1129`) currently falls back to `brand_${manualId}`. With the sentinel that becomes `brand_0` for every placeholder brand, which would collide. Change the fallback to keep it unique without leaking a timestamp:

```ts
          lookup_value:
            String(body.lookup_value ?? '').trim() ||
            slugifyOfferLookup(brandName) ||
            `brand_${identity.offerId || slugifyOfferLookup(brandName) || 'unnamed'}`,
```

Read the real `slugifyOfferLookup` behaviour first and pick a fallback that cannot collide across two placeholder brands — if `slugifyOfferLookup(brandName)` is already non-empty for any valid brand name, the third branch is unreachable and can simply throw instead.

**Force placeholder brands to start disabled**, so a brand that cannot mint is never live (`:1156`):

```ts
          // A brand with no network identity cannot mint a per-user link, so it
          // must not be shoppable. Task 3's gate is what lets it be enabled.
          disabled: identity.isPlaceholder
            ? true
            : parseBoolean(body.disabled, false),
```

Finally, wrap the `this.offerModel.create({...})` call so a duplicate `{ source, offer_id }` becomes a `ConflictException` naming the clash rather than a 500:

```ts
        try {
          return await this.offerModel.create({ /* … */ });
        } catch (error) {
          if ((error as { code?: number })?.code === 11000) {
            throw new ConflictException(
              `An offer with network id ${identity.offerId} already exists for this source`,
            );
          }
          throw error;
        }
```

- [ ] **Step 8: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/offer/offer.service.spec.ts`
Expected: PASS.

- [ ] **Step 9: Give `POST /offer` a real DTO**

`apps/api/src/offer/offer.controller.ts:89-102` takes `@Body() body: Record<string, any>`, so the global `ValidationPipe` never runs. Create `apps/api/src/offer/dto/create-manual-offer.dto.ts` covering at minimum `brand_name` (required string), `affiliate_tracking_link` (`@IsUrl({ require_protocol: true, protocols: ['http','https'] })`), `affiliate_network_id`, and optional `network_offer_id` / `network_merchant_id` (`@IsOptional() @IsInt() @Min(1)` with `@Type(() => Number)`).

Because the route is `multipart/form-data` with file fields, verify how the existing multipart interceptor interacts with the `ValidationPipe` before switching the parameter type — if body fields arrive as strings, `@Type(() => Number)` is required. Keep `whitelist: false` semantics if other fields are still read from `body`, or the untyped extras will be stripped and silently lost.

- [ ] **Step 10: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/offer/
git commit -m "feat(api): accept real network ids for hand-entered brands"
```

---

### Task 2: Verify the id pair against the network before saving

A typo in either id produces a brand that looks ready and fails at the first customer tap, with the failure surfacing as an anonymous fallback rather than an error. `InvolveService.findOfferByOfferId` already exists (`apps/api/src/involve/involve.service.ts:1333-1376`) and queries `${endpoint}/offers/all` — use it as the pre-save check.

**Files:**
- Create: `apps/api/src/offer/network-offer-verifier.ts` + `.spec.ts`
- Modify: `apps/api/src/offer/offer.service.ts`

**Interfaces:**
- Produces: `verifyNetworkOfferIdentity(input: { source: string; offerId: number; merchantId: number }, deps: { findOfferByOfferId(offerId: number): Promise<unknown> }): Promise<void>` — resolves when the offer exists upstream; throws `BadRequestException` when it does not; throws `ServiceUnavailableException` when the network cannot be reached, so a provider outage is never mistaken for a bad id.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/offer/network-offer-verifier.spec.ts`:

```ts
import { verifyNetworkOfferIdentity } from './network-offer-verifier';

const identity = { source: 'involve', offerId: 4242, merchantId: 8888 };

describe('verifyNetworkOfferIdentity', () => {
  it('given the offer exists upstream > resolves', async () => {
    const findOfferByOfferId = jest.fn(() =>
      Promise.resolve({ offer_id: 4242, merchant_id: 8888 }),
    );
    await expect(
      verifyNetworkOfferIdentity(identity, { findOfferByOfferId }),
    ).resolves.toBeUndefined();
    expect(findOfferByOfferId).toHaveBeenCalledWith(4242);
  });

  it('given the offer does not exist upstream > rejects as a bad id', async () => {
    const findOfferByOfferId = jest.fn(() => Promise.resolve(null));
    await expect(
      verifyNetworkOfferIdentity(identity, { findOfferByOfferId }),
    ).rejects.toThrow(/not found|does not exist/i);
  });

  it('given the network is unreachable > rejects as unavailable, not as a bad id', async () => {
    const findOfferByOfferId = jest.fn(() =>
      Promise.reject(new Error('ECONNREFUSED')),
    );
    await expect(
      verifyNetworkOfferIdentity(identity, { findOfferByOfferId }),
    ).rejects.toThrow(/unavailable|could not be verified/i);
  });

  it('given an unsupported source > rejects rather than silently skipping the check', async () => {
    const findOfferByOfferId = jest.fn();
    await expect(
      verifyNetworkOfferIdentity(
        { ...identity, source: 'some_new_network' },
        { findOfferByOfferId },
      ),
    ).rejects.toThrow(/unsupported|cannot verify/i);
    expect(findOfferByOfferId).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/offer/network-offer-verifier.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the verifier**

Create `apps/api/src/offer/network-offer-verifier.ts`:

```ts
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';

/**
 * Confirm an admin-entered network id pair really exists before persisting it.
 *
 * Without this, a single mistyped digit produces a brand that looks ready and
 * fails at the customer's first tap — and fails *quietly*, because the app
 * treats a mint failure as a fallback to the anonymous link rather than an
 * error. Catching it at entry turns a silent revenue leak into a form error.
 *
 * A provider outage must NOT be reported as a bad id: the admin would "correct"
 * a perfectly good id and make things worse.
 */
const VERIFIABLE_SOURCES = new Set(['involve']);

export async function verifyNetworkOfferIdentity(
  input: { source: string; offerId: number; merchantId: number },
  deps: { findOfferByOfferId(offerId: number): Promise<unknown> },
): Promise<void> {
  if (!VERIFIABLE_SOURCES.has(input.source)) {
    throw new BadRequestException(
      `Cannot verify network ids for unsupported source "${input.source}"`,
    );
  }

  let found: unknown;
  try {
    found = await deps.findOfferByOfferId(input.offerId);
  } catch {
    throw new ServiceUnavailableException(
      'Affiliate network could not be reached — network ids were not verified. Try again.',
    );
  }

  if (!found) {
    throw new BadRequestException(
      `Offer ${input.offerId} was not found on the affiliate network. Check the id on the partner dashboard.`,
    );
  }
}
```

Whether the upstream record also lets you confirm `merchantId` depends on the shape `findOfferByOfferId` returns — read `involve.service.ts:1333-1376` and, if the response carries a merchant id, assert it matches and add a test for the mismatch case. If it does not, note in the doc comment that only `offerId` is verifiable and `merchantId` remains admin-asserted.

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/offer/network-offer-verifier.spec.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Call it from the create path when ids are supplied**

In `createAdminOffer`, after `parseManualNetworkIdentity` and **before** any media upload (so a bad id fails fast without leaving orphaned R2 objects):

```ts
        if (!identity.isPlaceholder) {
          await verifyNetworkOfferIdentity(
            { source: 'involve', offerId: identity.offerId, merchantId: identity.merchantId },
            { findOfferByOfferId: (id) => this.involveService.findOfferByOfferId(id) },
          );
        }
```

`OfferService` may not currently inject `InvolveService` — check for a circular-import risk first (`InvolveService` imports `Offer` from `../offer/schemas/offer.schema`, `involve.service.ts:23`). If Nest reports a cycle, inject via `forwardRef`, or better, pass a narrow function from the controller so `OfferService` keeps depending on nothing new. Prefer the narrow function.

Add a matching service-level test that a bad id prevents any `offerModel.create` call **and** any upload.

- [ ] **Step 6: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/offer/
git commit -m "feat(api): verify admin-entered network ids before saving a brand"
```

---

### Task 3: Refuse to publish a brand that cannot mint

This is where "every conversion must be user-attributed before a brand goes live" is enforced. Today `createAdminOffer` hardcodes `status: 'approved'` (`offer.service.ts:1165`) and `disabled` defaults to `false` (`:1156`), so a hand-entered brand is shoppable immediately.

**Files:**
- Create: `apps/api/src/offer/manual-offer-launch-gate.ts` + `.spec.ts`
- Modify: `apps/api/src/admin/admin.service.ts` (the offer-update path)

**Interfaces:**
- Produces: `assertManualOfferCanGoLive(offer: { source?: string; offer_id?: number; merchant_id?: number }): void` — throws `BadRequestException` when a `source: 'manual'` offer carrying the placeholder sentinel is being enabled.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/offer/manual-offer-launch-gate.spec.ts`:

```ts
import { assertManualOfferCanGoLive } from './manual-offer-launch-gate';

describe('assertManualOfferCanGoLive', () => {
  it('given a manual offer with real ids > allows it', () => {
    expect(() =>
      assertManualOfferCanGoLive({
        source: 'manual',
        offer_id: 4242,
        merchant_id: 8888,
      }),
    ).not.toThrow();
  });

  it('given a manual offer with placeholder ids > refuses', () => {
    expect(() =>
      assertManualOfferCanGoLive({
        source: 'manual',
        offer_id: 0,
        merchant_id: 0,
      }),
    ).toThrow(/network id/i);
  });

  it('given a manual offer with a half-supplied pair > refuses', () => {
    expect(() =>
      assertManualOfferCanGoLive({
        source: 'manual',
        offer_id: 4242,
        merchant_id: 0,
      }),
    ).toThrow(/network id/i);
  });

  it('given a legacy manual offer with timestamp-shaped ids > refuses', () => {
    // Pre-existing rows created before this plan carry Date.now() values.
    expect(() =>
      assertManualOfferCanGoLive({
        source: 'manual',
        offer_id: 1784911759688,
        merchant_id: 1784911759688,
      }),
    ).toThrow(/network id/i);
  });

  it('given a synced offer > does not gate it, whatever its ids', () => {
    expect(() =>
      assertManualOfferCanGoLive({
        source: 'involve',
        offer_id: 4242,
        merchant_id: 8888,
      }),
    ).not.toThrow();
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/offer/manual-offer-launch-gate.spec.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement the gate**

Create `apps/api/src/offer/manual-offer-launch-gate.ts`:

```ts
import { BadRequestException } from '@nestjs/common';
import { PLACEHOLDER_IDENTITY_SENTINEL } from './manual-network-identity';

/**
 * Product rule: a brand must be able to attribute a purchase to the buyer
 * before customers can shop it. A hand-entered brand without real network ids
 * cannot mint a per-user link, so every conversion through it would be
 * unattributable — and would be quarantined rather than paid.
 *
 * Also rejects timestamp-shaped ids: rows created before this plan used
 * `Date.now()`, which is a positive integer and therefore passes a naive
 * "is it set" check while being just as unmintable.
 */
const TIMESTAMP_FLOOR = 1_000_000_000_000; // ~2001-09; any Date.now() exceeds it

function isUnmintable(id: number | undefined): boolean {
  return (
    id === undefined ||
    id === PLACEHOLDER_IDENTITY_SENTINEL ||
    id >= TIMESTAMP_FLOOR
  );
}

export function assertManualOfferCanGoLive(offer: {
  source?: string;
  offer_id?: number;
  merchant_id?: number;
}): void {
  if (offer.source !== 'manual') return;
  if (isUnmintable(offer.offer_id) || isUnmintable(offer.merchant_id)) {
    throw new BadRequestException(
      'This brand has no verified affiliate network id, so purchases could not be credited to the buyer. Add the network offer id and merchant id before enabling it.',
    );
  }
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/offer/manual-offer-launch-gate.spec.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Enforce it on the enable path (failing test first)**

Find every path that can make an offer shoppable — at minimum `PATCH /admin/update-offer/:id` writing `disabled` (`apps/api/src/admin/admin.service.ts:1238-1242`, `:1351-1355`) and any `status` transition:

```bash
grep -rn "disabled" apps/api/src/admin/admin.service.ts | head -20
grep -rn "status: 'approved'\|status = 'approved'" apps/api/src --include="*.ts" | grep -v spec
```

Write a failing test asserting that setting `disabled: false` on a manual offer with placeholder ids rejects, and that the same update on a synced offer succeeds. Then call `assertManualOfferCanGoLive` with the **merged** post-update document (not the incoming patch alone) — otherwise an update that only flips `disabled` would read ids as `undefined` and reject a perfectly valid brand.

- [ ] **Step 6: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/offer/ apps/api/src/admin/
git commit -m "feat(api): refuse to publish manual brands that cannot attribute"
```

---

### Task 4: Add the two id inputs to the admin forms

**Files:**
- Modify: `apps/admin/src/components/offer/CreateBrandForm.tsx`
- Modify: `apps/admin/src/components/offer/FormOffer.tsx`

The create form already captures the network (`affiliate_network_id`, `CreateBrandForm.tsx:557`, selector at `:702-708`) and the tracking link (`:558`, field at `:741-754`). Add the two ids beside them.

- [ ] **Step 1: Add the fields to the create form**

Add two number inputs — **Network offer ID** and **Network merchant ID** — immediately after the existing "Affiliate tracking URL" field, appended to the `FormData` as `network_offer_id` / `network_merchant_id` alongside `:557-558`. Match the file's existing label/input/validation idiom rather than introducing a new one.

Helper text must tell the admin where to find them, because that is the whole usability question:

> Both ids appear on the same Involve Asia dashboard page where you generate the tracking link. Without them, purchases cannot be credited to the buyer and the brand cannot be enabled.

- [ ] **Step 2: Add the same fields to the edit form**

`FormOffer.tsx` already has "Raw partner tracking URL" (`:4403-4421`, posted `:1158-1166`). Add the two ids there too, so an existing placeholder brand can be corrected without being recreated. Show the current values, and surface a visible warning when they are placeholder or timestamp-shaped — this is what tells an admin *why* a brand cannot be enabled.

- [ ] **Step 3: Verify in the browser preview**

Start the admin dev server and confirm: creating a brand with valid ids succeeds; a bad id shows the API's message inline rather than a generic 500; omitting both ids creates a brand that is disabled and cannot be enabled until they are filled in. Capture a screenshot of the new fields and of the blocked-enable error.

- [ ] **Step 4: Run the admin suite, typecheck, commit**

```bash
npm test -w gogocash-admin && npm run typecheck -w gogocash-admin
git add apps/admin/src/components/offer/
git commit -m "feat(admin): capture affiliate network ids for hand-entered brands"
```

---

### Task 5: Audit the manual brands that already exist

Every `source: 'manual'` offer created before this plan carries `Date.now()` ids and is very likely **live and unattributable right now**. Task 3 blocks future publishes but does not retro-disable anything.

**Files:**
- Create: `apps/api/scripts/audit-manual-offer-identity.ts`

- [ ] **Step 1: Write the read-only audit script**

Report, for `{ source: 'manual' }`: total count; how many carry timestamp-shaped or zero ids; how many of *those* are currently shoppable (`disabled: false`); and their `offer_name_display` + `_id` so ops can act. Follow the conventions of a neighbouring script (`apps/api/scripts/backfill-conversion-userid.ts` has the dry-run/apply shape) and make this one **read-only with no `--apply` mode at all** — deciding whether to disable a live brand is a business call, not a script's.

Add an npm script alongside the existing `backfill:*` / `audit` entries in `apps/api/package.json`.

- [ ] **Step 2: Run it against a read replica and record the result**

Never against the prod primary. Put the counts in the PR description. If any unattributable brand is live, that is a **current, ongoing revenue leak** — raise it separately rather than burying it in this PR, and pair it with the `unattributed_manual_link` quarantine counter from the hardening plan's Task 1 to size the loss.

- [ ] **Step 3: Commit**

```bash
git add apps/api/scripts/audit-manual-offer-identity.ts apps/api/package.json
git commit -m "chore(api): add manual-brand network identity audit"
```

## Open questions

1. **Does the Involve dashboard actually show both ids on the link-generation screen?** The whole workflow assumes an admin can read `offer_id` and `merchant_id` where they generate the link. If only `offer_id` is visible, Task 2's verifier must derive `merchant_id` from the upstream lookup instead of asking for it.
2. **What should happen to existing live manual brands with timestamp ids** (Task 5)? Disabling them stops an attribution leak but removes brands from the app. Business call.
3. **Are non-Involve manual brands expected?** Task 2 only verifies `source: 'involve'` and rejects other sources outright. If admins hand-enter AccessTrade or Optimise brands, each needs its own verifier — and neither network has a live mint caller wired yet.

## Self-review

**Coverage** — the product decision was option (c): admin supplies the destination link *plus* the network's real ids, and the existing mint wraps it per user. Task 1 accepts and validates the ids, Task 2 proves they are real before saving, Task 3 enforces "user-attributed before live", Task 4 exposes them to admins, Task 5 sizes the existing damage. No new mint code — the point is to make manual brands eligible for the mint that already exists.

**Why the sentinel is `0`, not `null`** — `Offer.offer_id` is `@Prop({ required: true })` typed `Number` (`offer.schema.ts:22-23`), and the unique index `{ source, offer_id }` must stay usable. `0` is required, queryable, and unmistakably not a network id; `null` would need a schema change and a partial-index revisit. Task 3 additionally rejects timestamp-shaped ids so legacy rows are caught by the same gate.

**Scope discipline** — this plan does **not** touch the app's anonymous fallback, even though the owner's "every conversion must be user-attributed" requirement points at it. Removing that fallback trades sales for attribution across *every* brand and contradicts an explicit design decision in the code (`apps/app/src/api/affiliateDeeplink.ts:11` — "losing attribution is bad, but losing the sale is worse"). It also cannot be sized until the hardening plan's Task 7 reports the real fallback rate. Recorded, not built.

**Placeholder scan** — no TBD steps. Five steps deliberately require reading a file before writing (Task 1 Steps 7 and 9, Task 2 Steps 3 and 5, Task 3 Step 5) because the multipart/ValidationPipe interaction, the upstream response shape, `slugifyOfferLookup`'s behaviour, and the set of enable paths must be read rather than guessed; each names exactly what to confirm.

**Type consistency** — `PLACEHOLDER_IDENTITY_SENTINEL` is defined once in `manual-network-identity.ts` and imported by `manual-offer-launch-gate.ts`, so the sentinel cannot drift between the writer and the gate. `parseManualNetworkIdentity` returns `{ offerId, merchantId, isPlaceholder }` and every consumer in Tasks 1–2 destructures exactly those keys. `verifyNetworkOfferIdentity` takes `{ source, offerId, merchantId }` — matching the parser's output names, not the schema's snake_case — and its `deps` shape is a single narrow function so `OfferService` gains no new module dependency.
