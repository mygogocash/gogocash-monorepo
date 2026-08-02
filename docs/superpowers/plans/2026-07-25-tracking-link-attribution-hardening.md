# Tracking-Link Attribution Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the forged-postback → withdrawable-balance attack chain and the six supporting weaknesses found in the tracking-link attribution audit, without changing the treatment of any conversion row that exists today.

**Architecture:** Postback ingestion gains an attribution cross-check against the `Deeplink` collection (the mint record we actually issued). A postback whose `aff_sub` does not match a mint we issued is persisted but forced to `conversion_status: 'quarantined'` — a status no existing balance query matches — so nothing is lost and nothing auto-pays. Amount fields gain magnitude bounds. The shared postback secret stops leaking into logs and response bodies. The two unthrottled routes that reach the paid Involve mint get the same rate limit their sibling already has. Client-side, the raw-`tracking_link` fallback gains the URL validation the minted path already has, plus an observability event so attribution loss becomes measurable. Finally, the legacy cashback path gains a compensating-ledger clawback for conversions that reverse after payout.

**Tech Stack:** NestJS 11, Mongoose 9, Jest + @swc/jest (`.spec.ts`, `rootDir: src`), React Native / Expo for the app.

## Global Constraints

- API tests: `npm test -w gogocash-api -- <path>` — **jest**, `--runInBand`, `testRegex: .*\.spec\.ts$`, `rootDir: src`.
- App tests: `npm test -w @gogocash/mobile -- <path>` — the workspace is named **`@gogocash/mobile`**, not `gogocash-app`. It runs **vitest**, not jest (`vitest run --config vitest.config.ts`), with `include: ["src/**/*.test.ts"]` — so app test files end in **`.test.ts`**, not `.spec.ts`.
- **Vitest globals are NOT enabled.** Every app test file must import what it uses: `import { describe, expect, it, vi } from "vitest";`. Use **`vi.fn()`**, never `jest.fn()` — any `jest.*` reference in an app test is a hard failure, not a style preference.
- **The app has THREE vitest projects, and `npm test` runs only one of them.** `npm test -w @gogocash/mobile` uses `vitest.config.ts` (`*.test.ts`, node env). There is a separate render suite at `vitest.render.config.ts` (`*.render.test.tsx`). **CI's blocking gate is `npm run test:coverage -w @gogocash/mobile`** (`.github/workflows/ci.yml:245`), which runs `vitest.coverage.config.ts` — covering **both** projects. So the app gate for any task is:
  ```bash
  npm run test:coverage -w @gogocash/mobile
  ```
  Running only `npm test` gives a false green. This bit Task 7: adding an `onFallback` property to a `mintUserTrackingLink(...)` call broke two pre-existing render assertions that use exact-match `toHaveBeenCalledWith({...})`, and the narrower gate never executed them. **If you change any argument object passed from a screen, grep the render suite for exact-match assertions on it.**
- Admin tests: `npm test -w gogocash-admin`.
- Never commit red. Commit at each green step.
- `autoIndex: false` on both `ConversionSchema` and `DeeplinkSchema` — **no task in this plan may add a new index**, because index creation is a separate controlled migration in this repo. Reuse existing indexes only.
- `conversion_status` is a free-form `String` prop (`conversion.schema.ts:87-88`). Adding the value `'quarantined'` requires no schema migration.
- No `console.log` in production code — use Nest `Logger`.
- Money paths are R0 under `CLAUDE.md` §3.5. Every task here touches or guards money; each ends with a full-suite run.
- Do not alter `buildApprovedUserConversionsFilter` (`apps/api/src/withdraw/conversion-user-id.util.ts:43-50`). See "Rejected alternatives".

## Prerequisites (human/ops, not code)

These are **not** implementable tasks. Confirm before or alongside Task 1:

1. **Rotate `INVOLVE_POSTBACK_SECRET`.** Task 3 stops *future* leaks; it cannot un-leak a secret already written to logs. Rotation requires updating the postback URL in the Involve Asia publisher dashboard — coordinate so no conversions are dropped during the swap.
2. **Confirm log retention/scope** for whoever can read API logs, to size the exposure window.
3. **Confirm with Involve** whether they retry failed postbacks, and their postback source-IP set. Task 4's rate limit is keyed per-IP; if Involve posts from a single IP at high volume, the cap must be raised. Task 4 ships log-only first for exactly this reason.

## Related plan

Branded, human-readable brand URLs (`app.gogocash.co/brand/agoda`) are planned separately in
`docs/superpowers/plans/2026-07-25-branded-shop-urls.md` — a product feature, kept out of this
security remediation so an R0 money-path review is not gated on URL routing. One soft coupling: if
that plan's brand landing page ships after **Task 10** here, it must render the `toPublicMerchant`
projection rather than raw documents, so a public page does not reintroduce the internal-id exposure
Task 10 closes.

## Interaction with admin-pasted tracking links (read before Task 1)

An admin can already paste a partner tracking link — the field exists in two shipped flows: `POST /offer` requires `affiliate_tracking_link` (`apps/api/src/offer/offer.service.ts:1065-1070`, UI `apps/admin/src/components/offer/CreateBrandForm.tsx:741-754`) and `PATCH /admin/update-offer/:id` writes `tracking_link` (`apps/api/src/admin/dto/update-admin.dto.ts:329`, UI `FormOffer.tsx:4403-4421`).

A hand-pasted link carries whatever `aff_sub` the partner dashboard produced — never `user_id:<24-hex>`. So its conversions parse to **no user** (`conversion-user-id.util.ts:10-18`) and Task 1 quarantines them.

**That is the correct outcome, and Task 1 does not create the loss.** Those conversions are unattributable *today*, before this plan — Task 1 only stops them being silently uncredited and labels them instead. **Do not add a quarantine exemption for "manual" provenance:** an exemption would create a credit path with no minted link behind it, which is precisely the hole Task 1 exists to close. R0.

What Task 1 *does* need is a distinguishable reason so ops can triage the two populations apart — see Step 3's third reason constant. The real fix for manual brands is upstream and is **not** in this plan: manual offers are created with `offer_id = merchant_id = Date.now()` (`apps/api/src/offer/offer.service.ts:1114-1119`), i.e. placeholder ids, so they can never mint against the network at all. That is planned separately in `docs/superpowers/plans/2026-07-25-mintable-manual-brands.md`, which replaces the placeholders with real network ids and gates publishing on them. The `unattributed_manual_link` counter added here is the metric that shows that plan working — it should fall toward zero.

## Rejected alternatives (recorded so they are not re-litigated)

- **Adding `flagged: { $ne: true }` to the balance filter.** Rejected: existing rows flagged `missing_merchant_id` (`involve-postback.mapper.ts:132-135`) currently count toward withdrawable balance. Excluding all flagged rows would retroactively *reduce live user balances* for purchases that genuinely happened. Quarantine via `conversion_status` achieves the same protection with zero effect on existing rows.
- **Rejecting unmatched postbacks outright.** Rejected by product decision: any legitimate conversion whose `Deeplink` row was pruned, or which was minted before this change shipped, would be permanently lost. Quarantine preserves the row for ops review.
- **Making `parseFloatAmount` throw on negatives.** Rejected: affiliate networks legitimately send negative `payout` for corrections/chargebacks. Task 2 bounds *magnitude*, not sign.

## File Structure

| File | Responsibility | Task |
|---|---|---|
| `apps/api/src/involve/postback-attribution.ts` *(new)* | Pure decision function: does this postback match a mint we issued? | 1 |
| `apps/api/src/involve/postback-attribution.spec.ts` *(new)* | Unit tests for the above | 1 |
| `apps/api/src/involve/conversion-ingest.service.ts` | Wire the attribution lookup + quarantine into ingest | 1 |
| `apps/api/src/involve/involve-postback.mapper.ts` | Amount magnitude bounds | 2 |
| `apps/api/src/common/sanitise-log-url.ts` *(new)* | Strip query-string *values* from URLs before logging/echoing | 3 |
| `apps/api/src/common/sanitised-exception.filter.ts` | Use the sanitiser for both the log line and the `path` response field | 3 |
| `apps/api/src/involve/involve.controller.ts` | Rate limit on `GET /postback` | 4 |
| `apps/api/src/gototrack/gototrack.controller.ts` | Rate limit on `POST /activate` | 5 |
| `apps/app/src/api/safeHttpUrl.ts` *(new)* | Single shared http(s)-only, credential-free URL guard | 6 |
| `apps/app/src/api/merchantMapper.ts` | Validate `tracking_link` before exposing it | 6 |
| `apps/app/src/features/useGoLinkResolution.ts` | Validate the GoLink fallback target | 6 |
| `apps/app/src/api/affiliateDeeplink.ts` | Report mint-fallback reason to the caller | 7 |
| `apps/api/src/tasks/legacy-purchase-reversal.ts` *(new)* | Compensating-ledger clawback for reversed legacy payouts | 8 |
| `apps/api/src/point/point.service.ts` | `removePointsFromUser` with idempotency | 8 |
| `apps/api/src/gototrack/dto/activation-request.dto.ts` | Deprecate the client-supplied mint ids | 9 |
| `apps/api/src/gototrack/gototrack.service.ts` | `resolveMintIdentity` + projected list/search wrappers | 9, 10 |
| `apps/api/src/gototrack/public-merchant.ts` *(new)* | Allowlist projection of the client-facing merchant shape | 10 |
| `apps/api/src/gototrack/gototrack.controller.ts` | Auth guard + projected responses on the merchants routes | 5, 10 |

---

### Task 1: Quarantine postbacks with no matching mint

This is the critical fix. Today `GET /involve/postback` accepts any `aff_sub=user_id:<24hex>` from anyone holding the shared token, and that value becomes the conversion's owner with no check that we ever minted a link for that user (`conversion-user-id.util.ts:53-64`). The `Deeplink` collection already records every mint we issued — we just never consult it on the way back in.

**Files:**
- Create: `apps/api/src/involve/postback-attribution.ts`
- Create: `apps/api/src/involve/postback-attribution.spec.ts`
- Modify: `apps/api/src/involve/conversion-ingest.service.ts`

**Interfaces:**
- Consumes: `parseUserIdFromAffSub1` from `src/withdraw/conversion-user-id.util` (exists, `:12`); `Deeplink` model from `src/involve/schemas/deeplink.schema` (exists).
- Produces:
  - `QUARANTINE_STATUS = 'quarantined'` (const string)
  - `UNMATCHED_ATTRIBUTION_REASON = 'unmatched_attribution'` (const string)
  - `applyAttributionQuarantine(payload: Record<string, unknown>, matched: boolean): Record<string, unknown>` — returns a **new** object; when `matched` is false, overrides `conversion_status`, sets `flagged: true`, `flag_reason`, and preserves the original status under `raw.original_conversion_status`.
  - `ConversionIngestService.hasIssuedMint(userId: string, offerId: number): Promise<boolean>`

- [ ] **Step 1: Write the failing test for the pure quarantine decision**

Create `apps/api/src/involve/postback-attribution.spec.ts`:

```ts
import {
  applyAttributionQuarantine,
  QUARANTINE_STATUS,
  UNMATCHED_ATTRIBUTION_REASON,
} from './postback-attribution';

describe('applyAttributionQuarantine', () => {
  const approved = {
    conversion_id: 999,
    conversion_status: 'approved',
    payout: 5000,
    raw: { source: 'involve_postback' },
  };

  it('given a matched mint > returns the payload unchanged', () => {
    const result = applyAttributionQuarantine(approved, true);
    expect(result).toEqual(approved);
  });

  it('given no matched mint > forces the quarantined status', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
  });

  it('given no matched mint > flags the row with a reason', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.flagged).toBe(true);
    expect(result.flag_reason).toBe(UNMATCHED_ATTRIBUTION_REASON);
  });

  it('given no matched mint > preserves the original status for ops review', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect((result.raw as Record<string, unknown>).original_conversion_status).toBe(
      'approved',
    );
  });

  it('given no matched mint > does not mutate the input payload', () => {
    applyAttributionQuarantine(approved, false);
    expect(approved.conversion_status).toBe('approved');
  });

  it('given a quarantined row > never reports the approved status any balance query matches', () => {
    const result = applyAttributionQuarantine(approved, false);
    expect(result.conversion_status).not.toBe('approved');
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/involve/postback-attribution.spec.ts`
Expected: FAIL — `Cannot find module './postback-attribution'`.

- [ ] **Step 3: Write the minimal implementation**

Create `apps/api/src/involve/postback-attribution.ts`:

```ts
/**
 * Inbound attribution guard.
 *
 * A postback tells us "user X bought something". The only thing binding that
 * claim to a real click is the `aff_sub` we baked into the tracking link at
 * mint time — and the caller controls that string. The `Deeplink` collection
 * is the record of every mint we actually issued, so a postback whose
 * (user, offer) pair has no mint is unattributable: either the mint predates
 * this check, or the claim is forged.
 *
 * Such rows are QUARANTINED, not dropped: the row persists for ops review but
 * carries a `conversion_status` that no balance query matches, so it can never
 * reach a withdrawable balance on its own.
 */
export const QUARANTINE_STATUS = 'quarantined';
/** aff_sub parsed to a user, but we never minted a link for that user+offer. */
export const UNMATCHED_ATTRIBUTION_REASON = 'unmatched_attribution';
/** aff_sub carried no user at all — the signature of a hand-pasted partner
 * link (see "Interaction with admin-pasted tracking links"). Split from the
 * above so ops can triage "possible forgery" apart from "brand has no
 * mintable link yet", which are very different follow-ups. */
export const UNATTRIBUTED_LINK_REASON = 'unattributed_manual_link';

export function applyAttributionQuarantine(
  payload: Record<string, unknown>,
  matched: boolean,
  reason: string = UNMATCHED_ATTRIBUTION_REASON,
): Record<string, unknown> {
  if (matched) {
    return payload;
  }
  const rawBase =
    payload.raw && typeof payload.raw === 'object' && !Array.isArray(payload.raw)
      ? (payload.raw as Record<string, unknown>)
      : {};
  return {
    ...payload,
    conversion_status: QUARANTINE_STATUS,
    flagged: true,
    flag_reason: reason,
    raw: {
      ...rawBase,
      original_conversion_status: payload.conversion_status,
    },
  };
}
```

Add one more test to the spec above, so the split reason is pinned:

```ts
  it('given no parsable user > labels it as an unattributed link, not a mismatch', () => {
    const result = applyAttributionQuarantine(
      approved,
      false,
      UNATTRIBUTED_LINK_REASON,
    );
    expect(result.flag_reason).toBe('unattributed_manual_link');
    expect(result.conversion_status).toBe(QUARANTINE_STATUS);
  });
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/involve/postback-attribution.spec.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add apps/api/src/involve/postback-attribution.ts apps/api/src/involve/postback-attribution.spec.ts
git commit -m "feat(api): add postback attribution quarantine decision"
```

- [ ] **Step 6: Write the failing test for the mint lookup + ingest wiring**

Append to `apps/api/src/involve/conversion-ingest.service.spec.ts` (the file exists; add this `describe` block at the end, inside the outermost `describe`):

```ts
  describe('upsertFromPostback > attribution', () => {
    const USER_HEX = '68bf99fed9667685c1637607';

    function buildService(deeplinkExists: boolean) {
      const captured: Record<string, unknown>[] = [];
      const conversionModel = {
        findOneAndUpdate: jest.fn((_f: unknown, doc: Record<string, unknown>) => {
          captured.push(doc);
          return { exec: () => Promise.resolve(doc) };
        }),
      };
      const offerModel = {
        findOne: () => ({
          select: () => ({ lean: () => Promise.resolve({ merchant_id: 77 }) }),
        }),
      };
      const deeplinkModel = {
        exists: jest.fn(() =>
          Promise.resolve(deeplinkExists ? { _id: 'dl1' } : null),
        ),
      };
      const service = new ConversionIngestService(
        conversionModel as never,
        offerModel as never,
        deeplinkModel as never,
        undefined,
        undefined,
      );
      return { service, captured, deeplinkModel };
    }

    const query = {
      conversion_id: '999',
      offer_id: '1',
      status: 'paid',
      aff_sub: `user_id:${USER_HEX}`,
      payout: '5000',
      sale_amount: '5000',
    };

    it('given a postback whose user+offer has an issued mint > stays approved', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('approved');
      expect(captured[0].flagged).toBeUndefined();
    });

    it('given a forged postback with no issued mint > is quarantined', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).toBe('quarantined');
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a postback with no parsable aff_sub > is quarantined without a mint lookup', async () => {
      const { service, captured, deeplinkModel } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: 'garbage' });
      expect(deeplinkModel.exists).not.toHaveBeenCalled();
      expect(captured[0].conversion_status).toBe('quarantined');
    });

    it('given no parsable aff_sub (hand-pasted link) > uses the unattributed reason', async () => {
      const { service, captured } = buildService(true);
      await service.upsertFromPostback({ ...query, aff_sub: '' });
      expect(captured[0].flag_reason).toBe('unattributed_manual_link');
    });

    it('given a parsable user with no mint (forgery) > uses the mismatch reason', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].flag_reason).toBe('unmatched_attribution');
    });

    it('given a forged postback > the quarantined row cannot match the approved balance filter', async () => {
      const { service, captured } = buildService(false);
      await service.upsertFromPostback(query);
      expect(captured[0].conversion_status).not.toBe('approved');
    });
  });
```

- [ ] **Step 7: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/involve/conversion-ingest.service.spec.ts`
Expected: FAIL — the constructor takes no `deeplinkModel`, and `conversion_status` is `'approved'` in the forged case.

- [ ] **Step 8: Wire the lookup into the service**

In `apps/api/src/involve/conversion-ingest.service.ts`:

Add to the imports:

```ts
import { Deeplink } from './schemas/deeplink.schema';
import {
  applyAttributionQuarantine,
  UNATTRIBUTED_LINK_REASON,
  UNMATCHED_ATTRIBUTION_REASON,
} from './postback-attribution';
```

Change the constructor to inject the `Deeplink` model as the third positional parameter (before the two `@Optional()` params, so existing optional-arg call sites keep working):

```ts
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Deeplink.name)
    private readonly deeplinkModel: Model<Deeplink>,
    @Optional()
    private readonly lifecycleService?: QuestConversionLifecycleService,
    @Optional()
    private readonly analytics?: AnalyticsService,
  ) {}
```

Add this method directly below `resolveMerchantId`:

```ts
  /**
   * True when we actually minted a tracking link for this (user, offer). Reads
   * the `affiliate_destination_identity_unique_v1` index prefix
   * (source, user_id, offer_id), so no new index is required.
   */
  async hasIssuedMint(userId: string, offerId: number): Promise<boolean> {
    const found = await this.deeplinkModel.exists({
      source: 'involve',
      user_id: new Types.ObjectId(userId),
      offer_id: offerId,
    });
    return found !== null;
  }
```

Add `Types` to the mongoose import at the top:

```ts
import { Model, Types } from 'mongoose';
```

Then replace the body of `upsertFromPostback` between the `payload` guard and the `upsertConversion` call:

```ts
    const payload = mapPostbackQueryToConversion(sanitized, merchantId);
    if (!payload) {
      return 'skipped';
    }

    const affSub = firstQueryValue(sanitized, 'aff_sub', 'aff_sub1');
    const claimedUserId = parseUserIdFromAffSub1(affSub);
    const matched =
      claimedUserId !== null &&
      typeof payload.offer_id === 'number' &&
      (await this.hasIssuedMint(claimedUserId, payload.offer_id));
    // No parsable user at all is the hand-pasted-link signature; a parsable
    // user with no mint is the forgery/mismatch signature. Different triage.
    const guarded = applyAttributionQuarantine(
      payload,
      matched,
      claimedUserId === null
        ? UNATTRIBUTED_LINK_REASON
        : UNMATCHED_ATTRIBUTION_REASON,
    );

    await this.upsertConversion(guarded, {
      adapter: 'postback',
      authoritative: false,
    });

    this.captureConversionRecorded(sanitized, guarded);
    return 'upserted';
```

- [ ] **Step 9: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/involve/conversion-ingest.service.spec.ts`
Expected: PASS.

- [ ] **Step 10: Register the Deeplink model wherever ConversionIngestService is provided**

`ConversionIngestService` is provided by `InvolveModule` (which already registers `Deeplink`) and may be re-provided elsewhere. Find every module and fix any that lacks the `Deeplink` schema registration:

```bash
grep -rn "ConversionIngestService" apps/api/src --include="*.module.ts"
```

For each module listed, confirm its `MongooseModule.forFeature([...])` array includes `{ name: Deeplink.name, schema: DeeplinkSchema }`; add it where missing.

- [ ] **Step 11: Run the full suite**

Run: `npm test -w gogocash-api`
Expected: PASS. A failure here most likely means a module is missing the `Deeplink` registration from Step 10, or a spec constructs `ConversionIngestService` positionally — update those specs to pass a stub `deeplinkModel` whose `exists()` resolves truthy (preserving their existing expectations).

- [ ] **Step 12: Typecheck, lint, commit**

```bash
npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/involve/
git commit -m "fix(api): quarantine postbacks with no matching issued mint"
```

---

### Task 2: Bound conversion amount magnitude

`parseFloatAmount` (`involve-postback.mapper.ts:51-57`) accepts any finite float, so a forged or corrupt postback can assert an arbitrarily large `payout`. Negative values stay legal (corrections/chargebacks); only absurd magnitude is rejected.

**Files:**
- Modify: `apps/api/src/involve/involve-postback.mapper.ts`
- Modify: `apps/api/src/involve/involve-postback.mapper.spec.ts`

**Interfaces:**
- Produces: `MAX_CONVERSION_AMOUNT = 10_000_000` (exported const, THB-major units); `OUT_OF_RANGE_AMOUNT_REASON = 'amount_out_of_range'` (exported const). `mapPostbackQueryToConversion` sets `flagged: true` + `flag_reason: OUT_OF_RANGE_AMOUNT_REASON` when either amount exceeds the bound.

- [ ] **Step 1: Write the failing test**

Append inside the existing outermost `describe` in `apps/api/src/involve/involve-postback.mapper.spec.ts`:

```ts
  describe('mapPostbackQueryToConversion > amount bounds', () => {
    const base = { conversion_id: '1', offer_id: '2', status: 'paid' };

    it('given a normal payout > is not flagged', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '250.5', sale_amount: '1000' },
        7,
      );
      expect(result?.payout).toBe(250.5);
      expect(result?.flagged).toBeUndefined();
    });

    it('given a payout above the ceiling > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '99999999999', sale_amount: '1000' },
        7,
      );
      expect(result?.flagged).toBe(true);
      expect(result?.flag_reason).toBe('amount_out_of_range');
    });

    it('given a sale_amount above the ceiling > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '10', sale_amount: '99999999999' },
        7,
      );
      expect(result?.flagged).toBe(true);
    });

    it('given a negative payout correction within range > stays unflagged', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '-250.5', sale_amount: '-1000' },
        7,
      );
      expect(result?.payout).toBe(-250.5);
      expect(result?.flagged).toBeUndefined();
    });

    it('given a huge negative payout > flags the row', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, payout: '-99999999999', sale_amount: '-10' },
        7,
      );
      expect(result?.flagged).toBe(true);
    });
  });
```

Ensure `MAX_CONVERSION_AMOUNT` is importable by adding it to the file's existing import from `./involve-postback.mapper` if the spec needs it (the tests above use literals, so no import change is required).

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/involve/involve-postback.mapper.spec.ts`
Expected: FAIL — `expect(result?.flagged).toBe(true)` receives `undefined`.

- [ ] **Step 3: Implement the bound**

In `apps/api/src/involve/involve-postback.mapper.ts`, add near the top, below `INVOLVE_DATETIME`:

```ts
/**
 * Sanity ceiling on a single conversion's money fields (THB-major units).
 * Nothing legitimate in this catalogue approaches it; a value beyond it means
 * corrupt feed data or a forged postback, so the row is flagged for review
 * rather than silently trusted. Sign is NOT constrained — affiliate networks
 * send negative payouts for corrections and chargebacks.
 */
export const MAX_CONVERSION_AMOUNT = 10_000_000;
export const OUT_OF_RANGE_AMOUNT_REASON = 'amount_out_of_range';

function isAmountOutOfRange(value: number): boolean {
  return Math.abs(value) > MAX_CONVERSION_AMOUNT;
}
```

Then, in `mapPostbackQueryToConversion`, replace the two inline amount assignments so the parsed values are available for checking. Change:

```ts
    sale_amount: parseFloatAmount(
      firstQueryValue(query, 'sale_amount', 'sale_amount_local'),
    ),
    payout: parseFloatAmount(firstQueryValue(query, 'payout', 'payout_local')),
```

to reference locals declared just above the `payload` object literal:

```ts
  const saleAmount = parseFloatAmount(
    firstQueryValue(query, 'sale_amount', 'sale_amount_local'),
  );
  const payout = parseFloatAmount(
    firstQueryValue(query, 'payout', 'payout_local'),
  );

  const payload: Record<string, unknown> = {
    // ... unchanged fields ...
    sale_amount: saleAmount,
    payout: payout,
```

Finally, add this immediately before the existing `if (merchantId === 0)` block:

```ts
  if (isAmountOutOfRange(saleAmount) || isAmountOutOfRange(payout)) {
    payload.flagged = true;
    payload.flag_reason = OUT_OF_RANGE_AMOUNT_REASON;
  }

```

The existing `missing_merchant_id` block stays after it and deliberately wins when both apply — an unresolvable merchant is the more actionable ops signal.

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/involve/involve-postback.mapper.spec.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/involve/involve-postback.mapper.ts apps/api/src/involve/involve-postback.mapper.spec.ts
git commit -m "fix(api): bound conversion amount magnitude on postback ingest"
```

---

### Task 3: Stop leaking query-string secrets into logs and responses

`SanitisedExceptionFilter` logs `request.url` (`:95`) and echoes it as `path` in the JSON body (`:107`). Both include the query string, so any exception on an authenticated postback writes `?token=<secret>` to production logs — with no `NODE_ENV` gate.

**Files:**
- Create: `apps/api/src/common/sanitise-log-url.ts`
- Create: `apps/api/src/common/sanitise-log-url.spec.ts`
- Modify: `apps/api/src/common/sanitised-exception.filter.ts`

**Interfaces:**
- Produces: `sanitiseLogUrl(url: string): string` — preserves the path and query-parameter *names*, replaces every query-parameter *value* with `[redacted]`. Redacting all values (rather than a denylist of names) means a future secret-bearing param is covered without anyone remembering to add it.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/common/sanitise-log-url.spec.ts`:

```ts
import { sanitiseLogUrl } from './sanitise-log-url';

describe('sanitiseLogUrl', () => {
  it('given a url with no query > returns it unchanged', () => {
    expect(sanitiseLogUrl('/involve/postback')).toBe('/involve/postback');
  });

  it('given a postback token > redacts the value but keeps the name', () => {
    expect(sanitiseLogUrl('/involve/postback?token=s3cr3t')).toBe(
      '/involve/postback?token=[redacted]',
    );
  });

  it('given several params > redacts every value', () => {
    expect(sanitiseLogUrl('/involve/postback?token=s3cr3t&conversion_id=99')).toBe(
      '/involve/postback?token=[redacted]&conversion_id=[redacted]',
    );
  });

  it('given a valueless param > still redacts it', () => {
    expect(sanitiseLogUrl('/x?token')).toBe('/x?token=[redacted]');
  });

  it('given an empty query > drops the dangling separator', () => {
    expect(sanitiseLogUrl('/x?')).toBe('/x');
  });

  it('never returns a string containing the original secret', () => {
    expect(sanitiseLogUrl('/involve/postback?token=s3cr3t')).not.toContain('s3cr3t');
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/common/sanitise-log-url.spec.ts`
Expected: FAIL — `Cannot find module './sanitise-log-url'`.

- [ ] **Step 3: Implement the sanitiser**

Create `apps/api/src/common/sanitise-log-url.ts`:

```ts
const REDACTED = '[redacted]';

/**
 * Strip query-string VALUES from a request URL before it is logged or echoed
 * to a client, keeping parameter names for debuggability.
 *
 * Why redact every value rather than a denylist of sensitive names: the
 * Involve postback authenticates with `?token=<shared secret>` (a vendor-fixed
 * GET format we cannot change), and a name-based denylist silently fails the
 * next time a secret arrives under an unlisted name.
 */
export function sanitiseLogUrl(url: string): string {
  const separator = url.indexOf('?');
  if (separator === -1) {
    return url;
  }
  const path = url.slice(0, separator);
  const query = url.slice(separator + 1);
  if (!query) {
    return path;
  }
  const redacted = query
    .split('&')
    .map((pair) => {
      const name = pair.split('=', 1)[0];
      return `${name}=${REDACTED}`;
    })
    .join('&');
  return `${path}?${redacted}`;
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/common/sanitise-log-url.spec.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Apply it in the exception filter**

In `apps/api/src/common/sanitised-exception.filter.ts`, add the import:

```ts
import { sanitiseLogUrl } from './sanitise-log-url';
```

Add this line immediately after the `request` declaration (`:54`):

```ts
    const safeUrl = sanitiseLogUrl(request.url);
```

Replace `request.url` with `safeUrl` in the log call (`:95`):

```ts
    this.logger.error(
      `${request.method} ${safeUrl} → ${status}: ${
        exception instanceof Error ? exception.message : String(exception)
      }`,
      exception instanceof Error ? exception.stack : undefined,
    );
```

and in the response body (`:107`):

```ts
      path: safeUrl,
```

- [ ] **Step 6: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/common/
git commit -m "fix(api): redact query-string values in error logs and responses"
```

- [ ] **Step 7: Stop persisting the secret in every conversion row (failing test first)**

Found during Task 1's review, verified independently: `mapPostbackQueryToConversion` stores `raw: { ...query, source: 'involve_postback' }` (`involve-postback.mapper.ts:129`) — the **entire** query string — and the guard reads the shared secret from `req.query.token` (`involve-postback-token.guard.ts:36`). So **every conversion row holds the plaintext `INVOLVE_POSTBACK_SECRET` at rest** in `Conversion.raw` (`Record<string, any>`, `conversion.schema.ts:114`). Any DB dump, backup, or admin tool that renders `raw` exposes it.

(Checked and ruled out: conversions are **not** part of the PDPA export bundle — `grep -rn "conversion" apps/api/src/pdpa/*.ts` returns nothing — so this is a secret-at-rest issue only, not a subject-access-request disclosure.)

Add to `apps/api/src/involve/involve-postback.mapper.spec.ts`:

```ts
  describe('mapPostbackQueryToConversion > raw payload hygiene', () => {
    const base = { conversion_id: '1', offer_id: '2', status: 'paid' };

    it('given a token in the query > never persists it in raw', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, token: 'super-secret-value' },
        7,
      );
      expect(JSON.stringify(result?.raw)).not.toContain('super-secret-value');
      expect((result?.raw as Record<string, unknown>).token).toBeUndefined();
    });

    it('given a token in the query > still keeps the business fields in raw', () => {
      const result = mapPostbackQueryToConversion(
        { ...base, token: 's3cr3t', aff_sub: 'user_id:abc' },
        7,
      );
      const raw = result?.raw as Record<string, unknown>;
      expect(raw.conversion_id).toBe('1');
      expect(raw.aff_sub).toBe('user_id:abc');
      expect(raw.source).toBe('involve_postback');
    });

    it('given no token > raw is unchanged in shape', () => {
      const raw = mapPostbackQueryToConversion(base, 7)?.raw as Record<string, unknown>;
      expect(raw.source).toBe('involve_postback');
      expect(raw.conversion_id).toBe('1');
    });
  });
```

- [ ] **Step 8: Strip the credential keys before persisting**

In `involve-postback.mapper.ts`, add near `sanitizePostbackQuery`:

```ts
/**
 * Query keys that must never be persisted with a conversion.
 *
 * The Involve postback authenticates via `?token=<shared secret>` — a
 * vendor-fixed GET format we cannot change — and `raw` stores the whole query
 * for audit. Without this strip, every conversion row holds the live secret at
 * rest. Keys are matched case-insensitively because the vendor controls casing.
 */
const CREDENTIAL_QUERY_KEYS = new Set(['token', 'secret', 'key', 'signature']);

function withoutCredentials(query: InvolvePostbackQuery): InvolvePostbackQuery {
  const out: InvolvePostbackQuery = {};
  for (const [key, value] of Object.entries(query)) {
    if (!CREDENTIAL_QUERY_KEYS.has(key.toLowerCase())) {
      out[key] = value;
    }
  }
  return out;
}
```

Then change the `raw` assignment (`:129`) to:

```ts
    raw: { ...withoutCredentials(query), source: 'involve_postback' },
```

- [ ] **Step 9: Run, then record the backfill as a follow-up**

```bash
npm test -w gogocash-api -- src/involve/involve-postback.mapper.spec.ts
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/involve/involve-postback.mapper.ts apps/api/src/involve/involve-postback.mapper.spec.ts
git commit -m "fix(api): stop persisting the postback secret in conversion rows"
```

This stops **new** rows only. Every existing conversion still holds the secret, so note in the PR description that (a) `INVOLVE_POSTBACK_SECRET` must be rotated — already a listed prerequisite, and this is a second, independent reason — and (b) an `$unset` sweep over `conversions.raw.token` should follow. Do not write that sweep here; a bulk write across the conversion ledger is its own reviewed change.

---

### Task 4: Rate limit the postback route (enforcing, at a deliberately generous cap)

`GET /involve/postback` has no throttle while its sibling `POST /create-affiliate` caps at 10/min (`involve.controller.ts:97-98`). The guard keys per-IP, and Involve may post legitimate bursts from few IPs — so the cap ships **enforcing but deliberately generous** (600/min), sized to bound abuse of a leaked token rather than to shape normal traffic. Tightening waits on the observed peak (Step 6), which the guard's own `rate-limit hit` warn log reveals.

**Files:**
- Modify: `apps/api/src/involve/involve.controller.ts`
- Modify: `apps/api/src/involve/involve.controller.spec.ts`

**Interfaces:**
- Produces: `POSTBACK_RATE_LIMIT = { windowMs: 60_000, max: 600 }` (exported const, matching `RateLimitOptions` from `src/auth/rate-limit.guard`).

- [ ] **Step 1: Write the failing test**

Append inside the existing outermost `describe` in `apps/api/src/involve/involve.controller.spec.ts`:

```ts
  describe('postback route guards', () => {
    it('given the postback handler > declares a rate-limit budget', () => {
      const options = Reflect.getMetadata(
        RATE_LIMIT_KEY,
        InvolveController.prototype.handlePostback,
      );
      expect(options).toEqual(POSTBACK_RATE_LIMIT);
    });

    it('given the postback budget > allows well above a normal conversion burst', () => {
      expect(POSTBACK_RATE_LIMIT.max).toBeGreaterThanOrEqual(600);
    });

    it('given the postback handler > still applies the token guard', () => {
      const guards = Reflect.getMetadata(
        '__guards__',
        InvolveController.prototype.handlePostback,
      );
      const names = (guards ?? []).map((g: { name: string }) => g.name);
      expect(names).toContain('InvolvePostbackTokenGuard');
      expect(names).toContain('RateLimitGuard');
    });
  });
```

Add the needed imports at the top of that spec file:

```ts
import { RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { POSTBACK_RATE_LIMIT } from './involve.controller';
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/involve/involve.controller.spec.ts`
Expected: FAIL — `POSTBACK_RATE_LIMIT` is not exported.

- [ ] **Step 3: Add the budget and the guard**

In `apps/api/src/involve/involve.controller.ts`, add below `CREATE_AFFILIATE_RATE_LIMIT` (`:43`):

```ts
/**
 * Postback budget. Deliberately generous: this route is the vendor's
 * server-to-server conversion feed, the guard keys per source IP, and Involve
 * posts from a small IP set — a tight cap would silently drop real
 * conversions. It exists to bound abuse of a leaked token, not to shape
 * normal traffic. Tighten only after observing the real peak (see the
 * `rate-limit hit` warn log emitted by RateLimitGuard).
 */
export const POSTBACK_RATE_LIMIT = {
  windowMs: 60_000,
  max: 600,
} as const;
```

Change the postback decorators (`:74-75`) to:

```ts
  @UseGuards(InvolvePostbackTokenGuard, RateLimitGuard)
  @RateLimit(POSTBACK_RATE_LIMIT)
  @Get('postback')
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/involve/involve.controller.spec.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/involve/involve.controller.ts apps/api/src/involve/involve.controller.spec.ts
git commit -m "fix(api): rate limit the involve postback route"
```

- [ ] **Step 6: Record the follow-up**

After one week in production, grep the API logs for `rate-limit hit` on the postback key and record the observed peak in `docs/affiliate-mint-reconciliation.md`. If the peak is far under 600/min, open a follow-up PR lowering `max`. Do **not** lower it speculatively in this PR.

---

### Task 5: Rate limit the GoGoTrack activation route

`POST /gototrack/activate` reaches the same paid `InvolveService.createAffiliate` mint as the rate-limited `/involve/create-affiliate`, but carries only `FirebaseAuthGuard` (`gototrack.controller.ts:61-75`). `RateLimitGuard` is already in `GototrackModule`'s providers and already used by `gototrack-agent.controller.ts`.

**Files:**
- Modify: `apps/api/src/gototrack/gototrack.controller.ts`
- Modify: `apps/api/src/gototrack/gototrack.controller.spec.ts` *(create if absent, following the structure of `involve.controller.spec.ts`)*

**Interfaces:**
- Produces: `ACTIVATE_RATE_LIMIT = { windowMs: 60_000, max: 10 }` (exported const) — matches `CREATE_AFFILIATE_RATE_LIMIT`, because it guards the same downstream provider call.

- [ ] **Step 1: Write the failing test**

In `apps/api/src/gototrack/gototrack.controller.spec.ts`:

```ts
import { RATE_LIMIT_KEY } from 'src/auth/rate-limit.guard';
import { ACTIVATE_RATE_LIMIT, GototrackController } from './gototrack.controller';

describe('GototrackController > activate route guards', () => {
  it('given the activate handler > declares a rate-limit budget', () => {
    const options = Reflect.getMetadata(
      RATE_LIMIT_KEY,
      GototrackController.prototype.activate,
    );
    expect(options).toEqual(ACTIVATE_RATE_LIMIT);
  });

  it('given the activate budget > matches the sibling mint route budget', () => {
    expect(ACTIVATE_RATE_LIMIT).toEqual({ windowMs: 60_000, max: 10 });
  });

  it('given the activate handler > keeps auth and adds the rate-limit guard', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      GototrackController.prototype.activate,
    );
    const names = (guards ?? []).map((g: { name: string }) => g.name);
    expect(names).toContain('FirebaseAuthGuard');
    expect(names).toContain('RateLimitGuard');
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.controller.spec.ts`
Expected: FAIL — `ACTIVATE_RATE_LIMIT` is not exported.

- [ ] **Step 3: Add the budget and the guard**

In `apps/api/src/gototrack/gototrack.controller.ts`, add these imports:

```ts
import { RateLimit } from 'src/auth/rate-limit.decorator';
import { RateLimitGuard } from 'src/auth/rate-limit.guard';
```

Add above the `@ApiTags('GoGoTrack')` decorator:

```ts
/**
 * Activation reaches InvolveService.createAffiliate — the same external mint
 * that /involve/create-affiliate throttles. The budget is deliberately
 * identical: the guard has to protect the shared provider path, not one
 * particular route to it.
 */
export const ACTIVATE_RATE_LIMIT = {
  windowMs: 60_000,
  max: 10,
} as const;
```

Change the activate decorators (`:61`) to:

```ts
  @UseGuards(FirebaseAuthGuard, RateLimitGuard)
  @RateLimit(ACTIVATE_RATE_LIMIT)
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.controller.spec.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/gototrack/
git commit -m "fix(api): rate limit gototrack activation mint path"
```

---

### Task 6: Validate the raw tracking-link fallback before opening it

The minted path validates via `credentialFreeHttpUrl` (`affiliateDeeplink.ts:14-29`) and the coupon path via `verifiedHttpUrl` (`shopCouponMapper.ts:33-41`), but the raw `offer.tracking_link` fallback is passed to `Linking.openURL` unvalidated (`merchantMapper.ts:295`, `useGoLinkResolution.ts:113`). Two identical private helpers already exist; this task extracts one shared module and adds the third call site.

**Files:**
- Create: `apps/app/src/api/safeHttpUrl.ts`
- Create: `apps/app/src/api/safeHttpUrl.test.ts`
- Modify: `apps/app/src/api/merchantMapper.ts`
- Modify: `apps/app/src/features/useGoLinkResolution.ts`

**Interfaces:**
- Produces: `safeHttpUrl(value: unknown): string | null` — returns the trimmed input when it parses as an absolute `http:`/`https:` URL with no embedded credentials, else `null`. Behaviourally identical to the two existing private helpers.

**Also validate at write time (Step 7 below).** Filtering only on read leaves a hostile value persisted, and other readers project `tracking_link` raw (`point.service.ts:2067`, `brand.service.ts:165`) rather than through the one existing read filter (`safeCouponDestination`, `offer.service.ts:561-570`). Admins can already paste this field in two shipped flows, and neither validates format: `UpdateOfferAdminDto.tracking_link` is `@IsString() @IsOptional()` only (`apps/api/src/admin/dto/update-admin.dto.ts:326-329`), and `POST /offer` takes `@Body() body: Record<string, any>` with no DTO at all (`apps/api/src/offer/offer.controller.ts:89-102`) — while the sibling `UpdateCommissionDeeplinkDto.deeplink` already requires `@IsUrl({ require_protocol: true })` (`commission-management/dto/update-deeplink.dto.ts:10-14`). Match that stricter sibling.

- [ ] **Step 1: Write the failing test**

Create `apps/app/src/api/safeHttpUrl.test.ts`:

```ts
import { describe, expect, it } from "vitest";

import { safeHttpUrl } from "./safeHttpUrl";

describe("safeHttpUrl", () => {
  it("given an https url > returns it", () => {
    expect(safeHttpUrl("https://shopee.co.th/x")).toBe("https://shopee.co.th/x");
  });

  it("given an http url > returns it", () => {
    expect(safeHttpUrl("http://shopee.co.th/x")).toBe("http://shopee.co.th/x");
  });

  it("given surrounding whitespace > trims before validating", () => {
    expect(safeHttpUrl("  https://shopee.co.th/x  ")).toBe("https://shopee.co.th/x");
  });

  it("given an android intent url > rejects it", () => {
    expect(safeHttpUrl("intent://evil#Intent;scheme=http;end")).toBeNull();
  });

  it("given a javascript url > rejects it", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
  });

  it("given a url with embedded credentials > rejects it", () => {
    expect(safeHttpUrl("https://user:pw@shopee.co.th/x")).toBeNull();
  });

  it("given a relative path > rejects it", () => {
    expect(safeHttpUrl("/relative/path")).toBeNull();
  });

  it("given empty or non-string input > rejects it", () => {
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl("   ")).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(42)).toBeNull();
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w @gogocash/mobile -- src/api/safeHttpUrl.test.ts`
Expected: FAIL — cannot resolve `./safeHttpUrl`.

- [ ] **Step 3: Implement the shared guard**

Create `apps/app/src/api/safeHttpUrl.ts`:

```ts
/**
 * Single gate for every URL this app hands to `Linking.openURL`.
 *
 * The minted-deeplink path and the coupon path each already validated their
 * own URLs, but the raw `offer.tracking_link` fallback — the branch taken on
 * every mint timeout or anonymous tap — did not. On Android an unvalidated
 * `intent://` value reaching openURL is an app-to-app hijack vector, so the
 * fallback needs the same check as the paths around it.
 */
export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  try {
    const url = new URL(text);
    const hasSafeProtocol =
      url.protocol === "https:" || url.protocol === "http:";
    if (!hasSafeProtocol || url.username || url.password) return null;
    return text;
  } catch {
    return null;
  }
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w @gogocash/mobile -- src/api/safeHttpUrl.test.ts`
Expected: PASS.

- [ ] **Step 5: Apply it at the tracking-link boundary**

In `apps/app/src/api/merchantMapper.ts`, add the import:

```ts
import { safeHttpUrl } from "./safeHttpUrl";
```

Replace line 295:

```ts
    trackingUrl: safeHttpUrl(offer.tracking_link) ?? undefined,
```

In `apps/app/src/features/useGoLinkResolution.ts`, add the import:

```ts
import { safeHttpUrl } from "../api/safeHttpUrl";
```

and guard the final target immediately before the `Linking.openURL` call in `openGoLinkTracked` (around `:121-123`), so an unsafe fallback becomes a no-op rather than an OS hand-off:

```ts
    const safeTarget = safeHttpUrl(target);
    if (!safeTarget) return;
    await Linking.openURL(safeTarget);
```

- [ ] **Step 6: Run the app suite, typecheck, commit**

```bash
npm test -w @gogocash/mobile && npm run typecheck -w @gogocash/mobile
git add apps/app/src/api/safeHttpUrl.ts apps/app/src/api/safeHttpUrl.test.ts apps/app/src/api/merchantMapper.ts apps/app/src/features/useGoLinkResolution.ts
git commit -m "fix(app): validate raw tracking-link fallback before opening"
```

- [ ] **Step 7: Reject unsafe tracking links at write time (failing test first)**

Add to `apps/api/src/admin/admin.service.spec.ts` (or the spec covering `PATCH /admin/update-offer/:id`):

```ts
  it('given a javascript: tracking link > rejects the update', async () => {
    await expect(
      service.updateOffer(offerId, { tracking_link: 'javascript:alert(1)' } as never),
    ).rejects.toThrow();
  });

  it('given a relative tracking link > rejects the update', async () => {
    await expect(
      service.updateOffer(offerId, { tracking_link: '/relative/path' } as never),
    ).rejects.toThrow();
  });

  it('given an https tracking link > accepts it', async () => {
    await expect(
      service.updateOffer(offerId, {
        tracking_link: 'https://invol.co/aff_m?offer_id=1',
      } as never),
    ).resolves.toBeDefined();
  });
```

Then:
- `apps/api/src/admin/dto/update-admin.dto.ts:326-329` → add `@IsUrl({ require_protocol: true, protocols: ['http', 'https'] })` alongside the existing decorators.
- `apps/api/src/offer/offer.service.ts:1065-1070` → `createAdminOffer` currently only checks `!trackingLink`. Validate scheme and reject embedded credentials too, reusing the same rule.
- Give `POST /offer` a real DTO instead of `Record<string, any>` (`apps/api/src/offer/offer.controller.ts:89-102`), so the global `ValidationPipe` applies.

Match the real method names and spec-construction helpers in those files — read them first.

- [ ] **Step 8: Run both suites, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm test -w @gogocash/mobile \
  && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/admin/dto/update-admin.dto.ts apps/api/src/offer/ apps/api/src/admin/admin.service.spec.ts
git commit -m "fix(api): validate admin-supplied tracking links at write time"
```

---

### Task 7: Make attribution loss observable

`mintUserTrackingLink` swallows every failure in a bare `catch { return null }` (`affiliateDeeplink.ts:86-88`). The app cannot distinguish "user was anonymous" from "provider is down", so lost-attribution volume is invisible. `captureHandledException` already exists in `apps/app/src/observability/client.ts` and is simply not wired here.

**Files:**
- Modify: `apps/app/src/api/affiliateDeeplink.ts`
- Modify: `apps/app/src/__tests__/affiliate-deeplink.test.ts`

**Interfaces:**
- Produces: `export type MintFallbackReason = "missing_auth" | "missing_ids" | "http_error" | "timeout" | "network_error" | "invalid_url"`.
- Produces: `mintUserTrackingLink` gains an optional `onFallback?: (reason: MintFallbackReason) => void` parameter. It stays `Promise<string | null>` so **no existing call site changes** — the callback is additive and defaults to a no-op.

- [ ] **Step 1: Write the failing test**

Append inside the existing outermost `describe` in `apps/app/src/__tests__/affiliate-deeplink.test.ts`:

```ts
  describe("fallback reporting", () => {
    // `mintUserTrackingLink` already accepts an injectable `fetchImpl`
    // (affiliateDeeplink.ts:46,55), and the existing tests in this file use it.
    // Inject the stub — do NOT reassign `global.fetch`, which leaks across tests.
    const base = {
      accessToken: "t",
      apiUrl: "https://api.test",
      deeplink: "https://shopee.co.th/x",
      merchantId: 2,
      offerId: 1,
    };

    it("given no access token > reports missing_auth", async () => {
      const reasons: string[] = [];
      const result = await mintUserTrackingLink({
        ...base,
        accessToken: "",
        fetchImpl: vi.fn(),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(result).toBeNull();
      expect(reasons).toEqual(["missing_auth"]);
    });

    it("given a missing offer or merchant id > reports missing_ids", async () => {
      const reasons: string[] = [];
      const fetchImpl = vi.fn();
      await mintUserTrackingLink({
        ...base,
        offerId: undefined,
        fetchImpl,
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["missing_ids"]);
      // Guard clauses must short-circuit before any network call.
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("given a non-ok response > reports http_error", async () => {
      const reasons: string[] = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 500 }),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["http_error"]);
    });

    it("given a rejected fetch > reports network_error", async () => {
      const reasons: string[] = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockRejectedValue(new Error("offline")),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["network_error"]);
    });

    it("given an abort > reports timeout, not network_error", async () => {
      const reasons: string[] = [];
      const abortError = new Error("aborted");
      abortError.name = "AbortError";
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockRejectedValue(abortError),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["timeout"]);
    });

    it("given a minted url that fails validation > reports invalid_url", async () => {
      const reasons: string[] = [];
      await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ deeplink: "javascript:alert(1)" }),
        }),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(reasons).toEqual(["invalid_url"]);
    });

    it("given a successful mint > reports no fallback at all", async () => {
      const reasons: string[] = [];
      const result = await mintUserTrackingLink({
        ...base,
        fetchImpl: vi.fn().mockResolvedValue({
          ok: true,
          json: () => Promise.resolve({ deeplink: "https://tracking.test/x" }),
        }),
        onFallback: (reason) => reasons.push(reason),
      });
      expect(result).toBe("https://tracking.test/x");
      expect(reasons).toEqual([]);
    });

    it("given no callback supplied > still returns null without throwing", async () => {
      await expect(
        mintUserTrackingLink({
          ...base,
          fetchImpl: vi.fn().mockRejectedValue(new Error("offline")),
        }),
      ).resolves.toBeNull();
    });
  });
```

Read the existing tests in that file first and match how they shape the `fetchImpl` stub's resolved value — the exact `json()` / response shape above is written from `affiliateDeeplink.ts`'s usage, but the file's own established fixtures are authoritative if they differ. The `invalid_url` case depends on `credentialFreeHttpUrl` rejecting a non-http(s) scheme; confirm that is what the current code does before relying on it.

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w @gogocash/mobile -- src/__tests__/affiliate-deeplink.test.ts`
Expected: FAIL — `onFallback` is not part of the parameter type, and `reasons` stays empty.

- [ ] **Step 3: Thread the reason through**

In `apps/app/src/api/affiliateDeeplink.ts`, add above `mintUserTrackingLink`:

```ts
/**
 * Why a mint fell back to the anonymous tracking link. Surfaced so lost
 * attribution is measurable: "provider down" and "user not signed in" are
 * both a null return, but only one of them is a bug worth paging about.
 */
export type MintFallbackReason =
  | "missing_auth"
  | "missing_ids"
  | "http_error"
  | "timeout"
  | "network_error"
  | "invalid_url";
```

Add `onFallback?: (reason: MintFallbackReason) => void;` to the destructured parameter object's type, then report at each existing early-return. Every guard that currently does a bare `return null` becomes:

```ts
  if (!accessToken) {
    onFallback?.("missing_auth");
    return null;
  }
  if (!offerId || !merchantId) {
    onFallback?.("missing_ids");
    return null;
  }
```

the non-ok branch becomes:

```ts
    if (!response.ok) {
      onFallback?.("http_error");
      return null;
    }
```

the URL-validation branch becomes:

```ts
    const safe = credentialFreeHttpUrl(doc?.deeplink);
    if (!safe) {
      onFallback?.("invalid_url");
      return null;
    }
    return safe;
```

and the bare `catch` becomes:

```ts
  } catch (error) {
    onFallback?.(
      (error as { name?: string })?.name === "AbortError"
        ? "timeout"
        : "network_error",
    );
    return null;
  }
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w @gogocash/mobile -- src/__tests__/affiliate-deeplink.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire the callback to observability at the two call sites**

In `apps/app/src/screens/CustomerShopDetailScreen.tsx` and `apps/app/src/features/useGoLinkResolution.ts`, pass a callback into each `mintUserTrackingLink(...)` invocation:

```ts
      onFallback: (reason) =>
        captureHandledException(new Error(`affiliate_mint_fallback:${reason}`), {
          offerId,
          merchantId,
        }),
```

importing `captureHandledException` from `apps/app/src/observability/client` in each file. Verify the exact exported name and its second-argument shape by reading that file first, and match it — do not guess the context signature.

- [ ] **Step 6: Run the app suite, typecheck, commit**

```bash
npm test -w @gogocash/mobile && npm run typecheck -w @gogocash/mobile
git add apps/app/src/api/affiliateDeeplink.ts apps/app/src/__tests__/affiliate-deeplink.test.ts apps/app/src/screens/CustomerShopDetailScreen.tsx apps/app/src/features/useGoLinkResolution.ts
git commit -m "feat(app): report affiliate mint fallback reason to observability"
```

---

### Task 8: Claw back legacy cashback when a paid conversion reverses

`awardReconciledPurchaseConversion` (`legacy-purchase-writer.ts:90-193`) credits points and marks the conversion `completed`/`add_point: true`. If the network later flips that conversion to `rejected`, nothing reverses the credit — `add_point: { $ne: true }` only prevents re-crediting. The quest task-v2 path already handles this by appending a `type: 'remove'` ledger row (`quest-progress-state.ts:58`); the legacy path needs the same, using the same fence discipline as the writer it mirrors.

**Files:**
- Create: `apps/api/src/tasks/legacy-purchase-reversal.ts`
- Create: `apps/api/src/tasks/legacy-purchase-reversal.spec.ts`
- Modify: `apps/api/src/point/point.service.ts`
- Modify: `apps/api/src/point/point.service.spec.ts`

**Interfaces:**
- Consumes: `legacyPurchasePointKey` from `./legacy-reward-identity` (exists, `:26`).
- Produces: `PointService.removePointsFromUser(userId: string, points: number, conversion_id: number, action: string | undefined, idempotencyKey: string): Promise<Point>` — the mirror of `addPointsToUser`'s idempotent branch with `type: 'remove'`. `idempotencyKey` is **required** here (unlike `add`), because an un-keyed clawback could double-debit.
- Produces: `legacyPurchaseReversalKey(conversion: Record<string, unknown>): string` → `legacy:purchase:reversal:conversion:<canonical identity>`.
- Produces: `reverseCompletedPurchaseConversion(conversion, { conversionModel, pointService, now? })` → `{ reversal_key: string; amount: number }`.

- [ ] **Step 1: Write the failing test for the idempotent remove writer**

Append inside the existing outermost `describe` in `apps/api/src/point/point.service.spec.ts`:

```ts
  describe('removePointsFromUser', () => {
    const USER = '68bf99fed9667685c1637607';

    it('given an idempotency key > writes a remove-type ledger row', async () => {
      const captured: Record<string, unknown>[] = [];
      const service = buildPointService({
        findOneAndUpdate: (_f: unknown, update: Record<string, unknown>) => {
          const doc = (update as { $setOnInsert: Record<string, unknown> })
            .$setOnInsert;
          captured.push(doc);
          return { exec: () => Promise.resolve(doc) };
        },
      });
      await service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', 'k1');
      expect(captured[0].type).toBe('remove');
      expect(captured[0].point).toBe(250);
      expect(captured[0].idempotency_key).toBe('k1');
    });

    it('given a repeated key > writes via $setOnInsert so an existing row is never overwritten', async () => {
      const updates: Record<string, unknown>[] = [];
      const service = buildPointService({
        findOneAndUpdate: (_f: unknown, update: Record<string, unknown>) => {
          updates.push(update);
          return {
            exec: () =>
              Promise.resolve(
                (update as { $setOnInsert: Record<string, unknown> }).$setOnInsert,
              ),
          };
        },
      });
      await service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', 'k1');
      // The dedup guarantee is the unique index plus $setOnInsert — assert the
      // write shape can only insert, never mutate a row that already exists.
      expect(updates[0]).toHaveProperty('$setOnInsert');
      expect(updates[0]).not.toHaveProperty('$set');
    });

    it('given a concurrent duplicate-key race > returns the winning row instead of throwing', async () => {
      const winner = {
        user_id: USER,
        point: 250,
        conversion_id: 999,
        type: 'remove',
        action: 'purchase_reversal',
        idempotency_key: 'k1',
      };
      const service = buildPointService({
        findOneAndUpdate: () => ({
          exec: () => Promise.reject(Object.assign(new Error('dup'), { code: 11000 })),
        }),
        findOne: () => ({ exec: () => Promise.resolve(winner) }),
      });
      await expect(
        service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', 'k1'),
      ).resolves.toMatchObject({ idempotency_key: 'k1', type: 'remove' });
    });

    it('given an empty idempotency key > rejects', async () => {
      const service = buildPointService({
        findOneAndUpdate: () => ({ exec: () => Promise.resolve({}) }),
      });
      await expect(
        service.removePointsFromUser(USER, 250, 999, 'purchase_reversal', '   '),
      ).rejects.toThrow();
    });

    it('given a negative amount > rejects', async () => {
      const service = buildPointService({
        findOneAndUpdate: () => ({ exec: () => Promise.resolve({}) }),
      });
      await expect(
        service.removePointsFromUser(USER, -5, 999, 'purchase_reversal', 'k2'),
      ).rejects.toThrow();
    });
  });
```

Reuse the existing `buildPointService` helper in that spec if present; if the file has no such helper, add one that constructs `PointService` with a stub `pointModel` exposing `findOneAndUpdate` and `findOne`, and a stub `analytics` with a no-op `capture`, matching how neighbouring tests in the file build the service.

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/point/point.service.spec.ts`
Expected: FAIL — `service.removePointsFromUser is not a function`.

- [ ] **Step 3: Implement the remove writer**

In `apps/api/src/point/point.service.ts`, add directly after `addPointsToUser` (i.e. after `:356`):

```ts
  /**
   * Compensating ledger row for a payout that must be undone.
   *
   * `getPoint` computes the balance as sum(add) - sum(remove), so a reversal
   * appends rather than edits — history stays append-only and auditable. The
   * idempotency key is REQUIRED (unlike the add path, which tolerates a
   * legacy un-keyed mode): an un-keyed retry here would double-debit a user.
   */
  async removePointsFromUser(
    userId: string,
    points: number,
    conversion_id: number,
    action: string | undefined,
    idempotencyKey: string,
  ): Promise<Point> {
    const key = idempotencyKey?.trim() ?? '';
    if (!key || key.length > 512) {
      throw new BadRequestException('idempotencyKey must be a nonempty string');
    }
    if (!Number.isSafeInteger(points) || points < 0) {
      throw new BadRequestException('points must be a non-negative integer');
    }
    const pointEntry = {
      user_id: new Types.ObjectId(userId),
      point: points,
      conversion_id,
      type: 'remove',
      action: action || 'purchase_reversal',
      idempotency_key: key,
    };
    try {
      const durable = await this.pointModel
        .findOneAndUpdate(
          { idempotency_key: key },
          { $setOnInsert: pointEntry },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        )
        .exec();
      return assertSamePointLedgerEffect(durable, pointEntry);
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const winner = await this.pointModel
        .findOne({ idempotency_key: key })
        .exec();
      if (winner) return assertSamePointLedgerEffect(winner, pointEntry);
      throw error;
    }
  }
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/point/point.service.spec.ts`
Expected: PASS.

- [ ] **Step 5: Commit the writer**

```bash
git add apps/api/src/point/point.service.ts apps/api/src/point/point.service.spec.ts
git commit -m "feat(api): add idempotent point removal writer"
```

- [ ] **Step 6: Write the failing test for the reversal state machine**

Create `apps/api/src/tasks/legacy-purchase-reversal.spec.ts`:

```ts
import {
  legacyPurchaseReversalKey,
  reverseCompletedPurchaseConversion,
} from './legacy-purchase-reversal';

function completedConversion(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'c1',
    conversion_id: 999,
    source: 'involve',
    provider_account: 'default',
    user_id: '68bf99fed9667685c1637607',
    conversion_status: 'rejected',
    add_point: true,
    legacy_point_reconciliation_status: 'completed',
    legacy_point_payout_key: 'legacy:purchase:conversion:involve:default:999',
    legacy_point_amount: 250,
    ...overrides,
  };
}

function deps(conversionDoc: Record<string, unknown>) {
  const removed: unknown[][] = [];
  return {
    removed,
    updates: [] as Record<string, unknown>[],
    conversionModel: {
      updateOne: jest.fn(function (
        this: void,
        _f: Record<string, unknown>,
        u: Record<string, unknown>,
      ) {
        return Promise.resolve({ modifiedCount: 1, matchedCount: 1 });
      }),
      findOne: () => ({ lean: () => Promise.resolve(conversionDoc) }),
    },
    pointService: {
      removePointsFromUser: (...args: unknown[]) => {
        removed.push(args);
        return Promise.resolve({});
      },
    },
  };
}

describe('reverseCompletedPurchaseConversion', () => {
  it('given a rejected but completed conversion > removes the frozen amount', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    const result = await reverseCompletedPurchaseConversion(conversion, d as never);
    expect(d.removed).toHaveLength(1);
    expect(d.removed[0][1]).toBe(250);
    expect(result.amount).toBe(250);
  });

  it('given a reversal > uses a key distinct from the payout key', async () => {
    const conversion = completedConversion();
    const d = deps(conversion);
    await reverseCompletedPurchaseConversion(conversion, d as never);
    const usedKey = d.removed[0][4];
    expect(usedKey).toBe(legacyPurchaseReversalKey(conversion));
    expect(usedKey).not.toBe(conversion.legacy_point_payout_key);
  });

  it('given a still-approved conversion > refuses to reverse', async () => {
    const conversion = completedConversion({ conversion_status: 'approved' });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/not reversible/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given a conversion that never paid out > refuses to reverse', async () => {
    const conversion = completedConversion({
      legacy_point_reconciliation_status: 'ready',
      add_point: false,
    });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/not reversible/i);
    expect(d.removed).toHaveLength(0);
  });

  it('given no frozen amount > refuses to reverse rather than guessing', async () => {
    const conversion = completedConversion({ legacy_point_amount: undefined });
    const d = deps(conversion);
    await expect(
      reverseCompletedPurchaseConversion(conversion, d as never),
    ).rejects.toThrow(/amount/i);
    expect(d.removed).toHaveLength(0);
  });
});
```

- [ ] **Step 7: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/tasks/legacy-purchase-reversal.spec.ts`
Expected: FAIL — `Cannot find module './legacy-purchase-reversal'`.

- [ ] **Step 8: Implement the reversal**

Create `apps/api/src/tasks/legacy-purchase-reversal.ts`:

```ts
import { canonicalConversionIdentity } from '../quest-task-engine/conversion-provider-identity';
import { parseUserIdFromAffSub1 } from 'src/withdraw/conversion-user-id.util';

/** Reversal identity — deliberately distinct from the payout key so the add
 * and the remove rows can coexist under the unique idempotency index. */
export function legacyPurchaseReversalKey(
  conversion: Record<string, unknown>,
): string {
  return `legacy:purchase:reversal:conversion:${canonicalConversionIdentity(conversion)}`;
}

const REVERSIBLE_STATUSES = new Set(['rejected', 'reversed']);

interface ReversibleConversion {
  _id: unknown;
  conversion_id: number;
  conversion_status?: string;
  add_point?: boolean;
  user_id?: { toString(): string } | string;
  aff_sub1?: string;
  legacy_point_reconciliation_status?: string;
  legacy_point_payout_key?: string;
  legacy_point_amount?: number;
}

interface ConversionStateModel {
  updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<{ modifiedCount?: number; matchedCount?: number }>;
  findOne(filter: Record<string, unknown>): {
    lean(): Promise<ReversibleConversion | null>;
  };
}

interface PointReverser {
  removePointsFromUser(
    userId: string,
    points: number,
    conversionId: number,
    action: string | undefined,
    idempotencyKey: string,
  ): Promise<unknown>;
}

function userIdForConversion(conversion: ReversibleConversion): string {
  const direct = conversion.user_id?.toString().trim() ?? '';
  const affiliate = parseUserIdFromAffSub1(conversion.aff_sub1) ?? '';
  if (direct && affiliate && direct !== affiliate) {
    throw new Error('Purchase conversion user identity conflicts');
  }
  const userId = direct || affiliate;
  if (!userId) throw new Error('Purchase conversion user identity is missing');
  return userId;
}

/**
 * Undo a legacy purchase cashback whose conversion has since been rejected or
 * reversed by the network.
 *
 * Mirrors `awardReconciledPurchaseConversion`'s discipline: it reverses only
 * the amount that was FROZEN at payout time (never a recomputed one, so an
 * FX-rate change cannot alter the debit), and it fences the state transition
 * with a CAS update so two concurrent runs cannot both claim the reversal.
 */
export async function reverseCompletedPurchaseConversion(
  conversion: ReversibleConversion,
  dependencies: {
    conversionModel: ConversionStateModel;
    pointService: PointReverser;
    now?: Date;
  },
) {
  const status = String(conversion.conversion_status ?? '').toLowerCase();
  if (!REVERSIBLE_STATUSES.has(status)) {
    throw new Error(
      `Purchase conversion status ${status || '(unset)'} is not reversible`,
    );
  }
  if (
    conversion.legacy_point_reconciliation_status !== 'completed' ||
    conversion.add_point !== true
  ) {
    throw new Error('Purchase conversion is not reversible: it never paid out');
  }
  const amount = conversion.legacy_point_amount;
  if (!Number.isSafeInteger(amount) || Number(amount) < 0) {
    throw new Error('Frozen purchase Point amount is invalid or missing');
  }

  const userId = userIdForConversion(conversion);
  const reversalKey = legacyPurchaseReversalKey(
    conversion as unknown as Record<string, unknown>,
  );

  // Claim the reversal before mutating the ledger, so a crash between the two
  // leaves a retryable state rather than a silent double-debit window.
  const claim = await dependencies.conversionModel.updateOne(
    {
      _id: conversion._id,
      legacy_point_reconciliation_status: 'completed',
      add_point: true,
    },
    {
      $set: {
        legacy_point_reconciliation_status: 'quarantined',
        legacy_point_reversal_key: reversalKey,
        legacy_point_reversed_at: dependencies.now ?? new Date(),
      },
    },
  );
  if (claim.matchedCount === 0) {
    const winner = await dependencies.conversionModel
      .findOne({ _id: conversion._id })
      .lean();
    if (winner?.legacy_point_reconciliation_status !== 'quarantined') {
      throw new Error('Purchase conversion reversal fence was lost');
    }
  }

  // Idempotent by reversalKey: safe to re-run after a crash.
  await dependencies.pointService.removePointsFromUser(
    userId,
    Number(amount),
    conversion.conversion_id,
    'purchase_reversal',
    reversalKey,
  );

  return { reversal_key: reversalKey, amount: Number(amount) };
}
```

- [ ] **Step 9: Add the two new schema fields**

In `apps/api/src/withdraw/schemas/conversion.schema.ts`, add below `legacy_point_completed_at` (`:171-172`):

```ts
  /** Reversal effect identity; set when a completed payout is clawed back. */
  @Prop({ type: String, required: false })
  legacy_point_reversal_key?: string;

  @Prop({ type: Date, required: false })
  legacy_point_reversed_at?: Date;
```

Do **not** add an index for these (see Global Constraints).

- [ ] **Step 10: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/tasks/legacy-purchase-reversal.spec.ts`
Expected: PASS (5 tests).

- [ ] **Step 11: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/tasks/legacy-purchase-reversal.ts apps/api/src/tasks/legacy-purchase-reversal.spec.ts apps/api/src/withdraw/schemas/conversion.schema.ts
git commit -m "feat(api): add legacy purchase cashback reversal"
```

- [ ] **Step 12: Record the remaining wiring as an explicit follow-up**

`reverseCompletedPurchaseConversion` is intentionally **not yet called by anything**. Choosing what scans for newly-reversed conversions — extending the existing legacy cron in `apps/api/src/point/tasksService.ts` versus a separate reconciliation script under `apps/api/scripts/` — depends on the unresolved question of how `legacy_point_reconciliation_status` reaches `'ready'` in steady state (see "Open questions"). Wiring a scanner before that is settled risks a clawback loop firing against rows the planner is still moving.

Append to `docs/affiliate-mint-reconciliation.md` a "Reversal (clawback)" section stating: the pure function exists and is unit-tested; the trigger is deliberately unwired; the decision is blocked on the steady-state `'ready'` question; and until it is wired, reversals must be run manually by an operator invoking the function against a specific `_id`.

---

### Task 9: Derive the mint identity server-side instead of trusting the client

`POST /gototrack/activate` accepts `offerId` and `networkMerchantId` in the request body (`dto/activation-request.dto.ts:26-33`) and mints with them **verbatim** (`gototrack.service.ts:510-518`) — nothing checks them against the merchant record. This is *why* `GET /gototrack/merchants` has to expose those internal ids at all, so it must be fixed before Task 10 can strip them.

It also closes Task 5's abuse vector at the root: an attacker can no longer vary `offerId`/`networkMerchantId` per call to force a fresh external mint, because the server ignores the client's values.

Backward compatible by design: the DTO fields become optional and the server derives its own, so **the existing app keeps working unchanged** whether it sends them or not.

**Files:**
- Modify: `apps/api/src/gototrack/dto/activation-request.dto.ts`
- Modify: `apps/api/src/gototrack/gototrack.service.ts`
- Modify: `apps/api/src/gototrack/gototrack.service.spec.ts`

**Interfaces:**
- Produces: `GototrackService.resolveMintIdentity(merchantId: string): Promise<{ offer_id: number; network_merchant_id: number }>` — loads the enabled merchant by `merchant_id`, throws `BadRequestException` when it is missing, disabled, or still carries placeholder zero ids.
- Changes: `ActivationRequestDto.offerId` and `.networkMerchantId` become `@IsOptional()`. Their values are **no longer read** by `activate`.

- [ ] **Step 1: Write the failing test**

Append inside the existing outermost `describe` in `apps/api/src/gototrack/gototrack.service.spec.ts`. Reuse the file's existing service-construction helper; if it builds the service inline, follow that same shape here rather than inventing a new one.

```ts
  describe('activate > mint identity resolution', () => {
    const MERCHANT = {
      merchant_id: 'shopee-th',
      brand_slug: 'shopee',
      merchant_name: 'Shopee TH',
      offer_id: 4242,
      network_merchant_id: 8888,
      enabled: true,
    };

    it('given a client-supplied offer id > mints with the merchant record instead', async () => {
      const { service, involveService } = buildServiceWithMerchant(MERCHANT);
      await service.activate('68bf99fed9667685c1637607', {
        merchantId: 'shopee-th',
        offerId: 1,
        networkMerchantId: 2,
        source: 'shop_detail',
      } as never);
      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        expect.objectContaining({ offer_id: 4242, merchant_id: 8888 }),
        '68bf99fed9667685c1637607',
      );
    });

    it('given no client-supplied ids at all > still mints from the merchant record', async () => {
      const { service, involveService } = buildServiceWithMerchant(MERCHANT);
      await service.activate('68bf99fed9667685c1637607', {
        merchantId: 'shopee-th',
        source: 'shop_detail',
      } as never);
      expect(involveService.createAffiliate).toHaveBeenCalledWith(
        expect.objectContaining({ offer_id: 4242, merchant_id: 8888 }),
        '68bf99fed9667685c1637607',
      );
    });

    it('given an unknown merchant id > rejects without calling the provider', async () => {
      const { service, involveService } = buildServiceWithMerchant(null);
      await expect(
        service.activate('68bf99fed9667685c1637607', {
          merchantId: 'nope',
          source: 'shop_detail',
        } as never),
      ).rejects.toThrow(/merchant/i);
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    });

    it('given a placeholder zero-id merchant > rejects without calling the provider', async () => {
      const { service, involveService } = buildServiceWithMerchant({
        ...MERCHANT,
        offer_id: 0,
        network_merchant_id: 0,
      });
      await expect(
        service.activate('68bf99fed9667685c1637607', {
          merchantId: 'shopee-th',
          source: 'shop_detail',
        } as never),
      ).rejects.toThrow(/not activatable/i);
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    });

    it('given a disabled merchant > rejects without calling the provider', async () => {
      const { service, involveService } = buildServiceWithMerchant({
        ...MERCHANT,
        enabled: false,
      });
      await expect(
        service.activate('68bf99fed9667685c1637607', {
          merchantId: 'shopee-th',
          source: 'shop_detail',
        } as never),
      ).rejects.toThrow(/merchant/i);
      expect(involveService.createAffiliate).not.toHaveBeenCalled();
    });
  });
```

Add this helper beside it, adapting the stub set to whatever `GototrackService`'s constructor actually takes (read the constructor at `gototrack.service.ts:180-192` and pass a stub per injected model):

```ts
  function buildServiceWithMerchant(merchant: Record<string, unknown> | null) {
    const involveService = {
      createAffiliate: jest.fn(() =>
        Promise.resolve({ deeplink: 'https://tracking.example/x' }),
      ),
    };
    const merchantModel = {
      findOne: jest.fn(() => ({ lean: () => Promise.resolve(merchant) })),
      find: () => ({ lean: () => Promise.resolve(merchant ? [merchant] : []) }),
    };
    const service = buildGototrackService({
      merchantModel,
      involveService,
    });
    return { service, involveService, merchantModel };
  }
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.service.spec.ts`
Expected: FAIL — `createAffiliate` is called with `{ offer_id: 1, merchant_id: 2 }` (the client's values), not the merchant record's `4242`/`8888`.

- [ ] **Step 3: Add the resolver and use it**

In `apps/api/src/gototrack/gototrack.service.ts`, add this method directly above `createAffiliateDeeplink` (i.e. before `:510`):

```ts
  /**
   * The mint identity is OURS, not the caller's.
   *
   * Activation used to mint with the `offerId`/`networkMerchantId` the client
   * sent, so any authenticated caller could mint an arbitrary offer/merchant
   * pair against the paid provider — and varying them per call defeated the
   * in-flight de-dupe cache. Both now come from the merchant record, keyed by
   * `merchantId` alone.
   *
   * Seeded merchants ship with placeholder zero ids, so a zero is a
   * configuration error, never a real Involve identifier — reject rather than
   * call the provider with zeros.
   */
  private async resolveMintIdentity(
    merchantId: string,
  ): Promise<{ offer_id: number; network_merchant_id: number }> {
    const merchant = (await this.merchantModel
      .findOne(
        mongoFilter({
          merchant_id: requireTrimmedString(merchantId, 128, 'merchant id'),
          enabled: true,
        }),
      )
      .lean()) as LeanMerchant | null;

    if (!merchant) {
      throw new BadRequestException('Unknown or disabled GoGoTrack merchant');
    }
    if (!merchant.offer_id || !merchant.network_merchant_id) {
      throw new BadRequestException(
        'GoGoTrack merchant is not activatable yet',
      );
    }
    return {
      offer_id: merchant.offer_id,
      network_merchant_id: merchant.network_merchant_id,
    };
  }
```

Then change `createAffiliateDeeplink` (`:510-518`) to use it:

```ts
  private async createAffiliateDeeplink(
    validatedUserId: string,
    request: ActivationRequestDto,
  ): Promise<unknown> {
    const identity = await this.resolveMintIdentity(request.merchantId);
    try {
      return await this.involveService.createAffiliate(
        {
          offer_id: identity.offer_id,
          merchant_id: identity.network_merchant_id,
          deeplink: '',
        },
        validatedUserId,
      );
```

The rest of the method (the `catch` block and its error remapping) is unchanged.

- [ ] **Step 4: Stop persisting client-supplied ids on the activation event**

Still in `gototrack.service.ts`, the `activationEventModel.create({...})` call in `activate` (`:420-428`) records `offer_id: request.offerId` and `network_merchant_id: request.networkMerchantId`. Those must record what was actually minted, not what the client claimed. Hoist the resolution so both the mint and the event row share it:

In `activate`, immediately after the `assertDetectionEventMatchesActivation` call (`:389`), add:

```ts
    const mintIdentity = await this.resolveMintIdentity(request.merchantId);
```

Change `createAffiliateDeeplink`'s signature to accept it rather than re-resolving:

```ts
  private async createAffiliateDeeplink(
    validatedUserId: string,
    request: ActivationRequestDto,
    identity: { offer_id: number; network_merchant_id: number },
  ): Promise<unknown> {
```

(deleting the `const identity = await this.resolveMintIdentity(...)` line added in Step 3), update its call site to pass `mintIdentity`, and change the event row to:

```ts
      offer_id: mintIdentity.offer_id,
      network_merchant_id: mintIdentity.network_merchant_id,
```

Apply the same change inside `activateWithReservedDetectionEvent` (find it via `grep -n "activateWithReservedDetectionEvent" apps/api/src/gototrack/gototrack.service.ts`): resolve once at its top and use the resolved values for both the mint and the persisted row, so the detection-event path cannot diverge from the direct path.

- [ ] **Step 5: Relax the DTO so the fields become ignorable**

In `apps/api/src/gototrack/dto/activation-request.dto.ts`, change both numeric fields to optional so a client that stops sending them still validates:

```ts
  /**
   * @deprecated Ignored since the server derives the mint identity from
   * `merchantId`. Retained so existing app builds keep validating; remove once
   * no shipped client sends it.
   */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  offerId?: number;

  /** @deprecated Ignored — see `offerId`. */
  @ApiPropertyOptional()
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  networkMerchantId?: number;
```

`assertDetectionEventMatchesActivation` (`:596-599`) still reads `request.networkMerchantId` via `requireFiniteNumber` to match the detection event. Change that lookup to use the resolved `mintIdentity.network_merchant_id` instead, threading it in as a parameter — otherwise a client that omits the field breaks detection-event matching.

- [ ] **Step 6: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.service.spec.ts`
Expected: PASS (5 new tests). Existing activation tests that assert `createAffiliate` was called with client-supplied ids must be updated to expect the merchant record's ids — that is the intended behaviour change, not a regression.

- [ ] **Step 7: Run the full suite, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/gototrack/
git commit -m "fix(api): derive gototrack mint identity server-side"
```

---

### Task 10: Authenticate the merchants endpoints and drop internal ids

`GET /gototrack/merchants` and `/merchants/search` carry no guard (`gototrack.controller.ts:38-46`) and return raw `.lean()` documents including `network_merchant_id` and `confidence_threshold`.

**Hard dependency: Task 9 must ship first.** Until the server derives the mint identity, the client still needs `offer_id`/`network_merchant_id` from this response to send back on activate — stripping them earlier breaks activation outright.

**Do not change `listMerchants()` itself.** It is also consumed by `matchMerchant` (`gototrack.service.ts:222`) and by `gototrack-agent.service.ts:30`, both of which genuinely need `offer_id`, `network_merchant_id`, and `confidence_threshold`. The projection belongs at the controller boundary only.

**Files:**
- Create: `apps/api/src/gototrack/public-merchant.ts`
- Create: `apps/api/src/gototrack/public-merchant.spec.ts`
- Modify: `apps/api/src/gototrack/gototrack.service.ts`
- Modify: `apps/api/src/gototrack/gototrack.controller.ts`
- Modify: `apps/api/src/gototrack/gototrack.controller.spec.ts`

**Interfaces:**
- Produces: `toPublicMerchant(merchant: Record<string, unknown>): PublicMerchant` — allowlist projection returning `merchant_id`, `merchant_name`, `brand_slug`, `brand_id`, `android_packages`, `domains`, `cashback_rate`, `affiliate_network`, `supported_platforms`, `enabled`. Omits `offer_id`, `network_merchant_id`, `confidence_threshold`.
- Produces: `GototrackService.listPublicMerchants()` and `.searchPublicMerchants(query?: string)` — the controller-facing wrappers.

- [ ] **Step 1: Write the failing test**

Create `apps/api/src/gototrack/public-merchant.spec.ts`:

```ts
import { toPublicMerchant } from './public-merchant';

const internal = {
  _id: 'abc',
  merchant_id: 'shopee-th',
  brand_id: 'brand-1',
  brand_slug: 'shopee',
  merchant_name: 'Shopee TH',
  android_packages: ['com.shopee.th'],
  domains: ['shopee.co.th'],
  offer_id: 4242,
  network_merchant_id: 8888,
  cashback_rate: '1.5%',
  affiliate_network: 'involve',
  supported_platforms: ['android'],
  enabled: true,
  confidence_threshold: 0.75,
};

describe('toPublicMerchant', () => {
  it('given an internal merchant > keeps the fields detection needs', () => {
    const result = toPublicMerchant(internal);
    expect(result.merchant_id).toBe('shopee-th');
    expect(result.merchant_name).toBe('Shopee TH');
    expect(result.android_packages).toEqual(['com.shopee.th']);
    expect(result.domains).toEqual(['shopee.co.th']);
  });

  it('given an internal merchant > drops the affiliate network ids', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result.offer_id).toBeUndefined();
    expect(result.network_merchant_id).toBeUndefined();
  });

  it('given an internal merchant > drops the detection threshold', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result.confidence_threshold).toBeUndefined();
  });

  it('given an internal merchant > drops the mongo _id', () => {
    const result = toPublicMerchant(internal) as Record<string, unknown>;
    expect(result._id).toBeUndefined();
  });

  it('is an allowlist, so an unknown future field is not leaked', () => {
    const result = toPublicMerchant({
      ...internal,
      internal_margin_note: 'do not ship',
    }) as Record<string, unknown>;
    expect(result.internal_margin_note).toBeUndefined();
  });
});
```

- [ ] **Step 2: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/gototrack/public-merchant.spec.ts`
Expected: FAIL — `Cannot find module './public-merchant'`.

- [ ] **Step 3: Implement the projection**

Create `apps/api/src/gototrack/public-merchant.ts`:

```ts
export interface PublicMerchant {
  merchant_id?: string;
  merchant_name?: string;
  brand_id?: string;
  brand_slug?: string;
  android_packages?: string[];
  domains?: string[];
  cashback_rate?: string;
  affiliate_network?: string;
  supported_platforms?: string[];
  enabled?: boolean;
}

/**
 * Client-facing merchant shape.
 *
 * An ALLOWLIST, not a denylist: the client needs the detection signals
 * (packages, domains) and display fields, but `offer_id` /
 * `network_merchant_id` are our affiliate-network identifiers and
 * `confidence_threshold` is our detection tuning — neither has a client use
 * now that the server derives the mint identity itself (see
 * `GototrackService.resolveMintIdentity`). Allowlisting means a field added to
 * the schema later is not silently published.
 */
export function toPublicMerchant(
  merchant: Record<string, unknown>,
): PublicMerchant {
  return {
    merchant_id: merchant.merchant_id as string | undefined,
    merchant_name: merchant.merchant_name as string | undefined,
    brand_id: merchant.brand_id as string | undefined,
    brand_slug: merchant.brand_slug as string | undefined,
    android_packages: merchant.android_packages as string[] | undefined,
    domains: merchant.domains as string[] | undefined,
    cashback_rate: merchant.cashback_rate as string | undefined,
    affiliate_network: merchant.affiliate_network as string | undefined,
    supported_platforms: merchant.supported_platforms as string[] | undefined,
    enabled: merchant.enabled as boolean | undefined,
  };
}
```

- [ ] **Step 4: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/gototrack/public-merchant.spec.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Add the projected service wrappers**

In `apps/api/src/gototrack/gototrack.service.ts`, add the import:

```ts
import { PublicMerchant, toPublicMerchant } from './public-merchant';
```

and add these two methods immediately after `searchMerchants` (i.e. after `:217`), leaving `listMerchants`/`searchMerchants` untouched:

```ts
  /** Controller-facing list. `listMerchants` stays unprojected because
   * `matchMerchant` and the agent service need the internal ids. */
  async listPublicMerchants(): Promise<PublicMerchant[]> {
    const merchants = await this.listMerchants();
    return (merchants as Record<string, unknown>[]).map(toPublicMerchant);
  }

  async searchPublicMerchants(query?: string): Promise<PublicMerchant[]> {
    const merchants = await this.searchMerchants(query);
    return (merchants as Record<string, unknown>[]).map(toPublicMerchant);
  }
```

- [ ] **Step 6: Write the failing controller test**

Append to `apps/api/src/gototrack/gototrack.controller.spec.ts`:

```ts
describe('GototrackController > merchants route guards', () => {
  it('given the merchants list handler > requires authentication', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      GototrackController.prototype.getMerchants,
    );
    const names = (guards ?? []).map((g: { name: string }) => g.name);
    expect(names).toContain('FirebaseAuthGuard');
  });

  it('given the merchants search handler > requires authentication', () => {
    const guards = Reflect.getMetadata(
      '__guards__',
      GototrackController.prototype.searchMerchants,
    );
    const names = (guards ?? []).map((g: { name: string }) => g.name);
    expect(names).toContain('FirebaseAuthGuard');
  });

  it('given the merchants list handler > returns the projected shape', async () => {
    const service = {
      listPublicMerchants: jest.fn(() => Promise.resolve([{ merchant_id: 'x' }])),
    };
    const controller = new GototrackController(service as never);
    await controller.getMerchants();
    expect(service.listPublicMerchants).toHaveBeenCalled();
  });

  it('given the merchants search handler > returns the projected shape', async () => {
    const service = {
      searchPublicMerchants: jest.fn(() => Promise.resolve([])),
    };
    const controller = new GototrackController(service as never);
    await controller.searchMerchants('shopee');
    expect(service.searchPublicMerchants).toHaveBeenCalledWith('shopee');
  });
});
```

- [ ] **Step 7: Run the test and watch it fail for the right reason**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.controller.spec.ts`
Expected: FAIL — no `FirebaseAuthGuard` metadata on either handler, and `listPublicMerchants` is not called.

- [ ] **Step 8: Guard and reproject the routes**

In `apps/api/src/gototrack/gototrack.controller.ts`, replace the two merchant routes (`:38-46`) with:

```ts
  @UseGuards(FirebaseAuthGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('merchants')
  getMerchants() {
    return this.gototrackService.listPublicMerchants();
  }

  @UseGuards(FirebaseAuthGuard)
  @ApiSecurity('access-token')
  @ApiBearerAuth()
  @Get('merchants/search')
  searchMerchants(@Query('q') query?: string) {
    return this.gototrackService.searchPublicMerchants(query);
  }
```

- [ ] **Step 9: Run the test and confirm green**

Run: `npm test -w gogocash-api -- src/gototrack/gototrack.controller.spec.ts`
Expected: PASS.

- [ ] **Step 10: Verify the client actually sends a bearer token on these two GETs**

This is the one step that can break the app, so verify rather than assume. `useGoGoTrackApi` is documented as building "the authed GoGoTrack api from the shared mobile api client" (`apps/app/src/gototrack/useGoGoTrackApi.ts:11-17`), and `getMerchants` goes through that same `client.get` as the already-guarded `/gototrack/timeline` (`apps/app/src/gototrack/api.ts:111`, `:134`). Confirm by reading `apps/app/src/api/sharedClient.ts` and checking that its `get` attaches the `Authorization` header unconditionally — not only for `post`.

If it does: no app change is needed. If it does not, **stop and add a task** to attach the header before shipping Task 10, because every GoGoTrack screen would start 401ing.

Also confirm no unauthenticated consumer exists outside the app:

```bash
grep -rn "gototrack/merchants" apps e2e packages scripts --include="*.ts" --include="*.tsx" | grep -v "agent/v1"
```

The MCP server calls `/agent/v1/gototrack/merchants/search` (`packages/gototrack-mcp/src/client.ts:51`) — a different controller — so it is unaffected.

- [ ] **Step 11: Confirm the app tolerates the projected response**

`mapGoGoTrackMerchants` reads `offer_id`/`network_merchant_id` but assigns them only when defined (`apps/app/src/gototrack/useGoGoTrackMerchants.ts`, the `if (offerId !== undefined)` guards), so their absence yields a merchant object without those keys — no crash. After Task 9, nothing consumes them. Run the app suite to confirm no test asserts their presence:

```bash
npm test -w @gogocash/mobile -- src/__tests__/gototrack-merchants.test.ts
```

Update any assertion that requires `offerId`/`networkMerchantId` on a mapped merchant; that expectation is now obsolete by design.

- [ ] **Step 12: Run both suites, typecheck, lint, commit**

```bash
npm test -w gogocash-api && npm test -w @gogocash/mobile \
  && npm run typecheck -w gogocash-api && npm run lint:ci -w gogocash-api
git add apps/api/src/gototrack/ apps/app/src/gototrack/
git commit -m "fix(api): authenticate gototrack merchants routes and drop internal ids"
```

---

## Open questions to resolve before Task 8's trigger is wired

1. **How does `legacy_point_reconciliation_status` become `'ready'` for a brand-new conversion in steady state?** The only writer found is the one-time planner `buildLegacyRewardReconciliationPlan` (`apps/api/src/tasks/legacy-reward-reconciliation.ts:354`). If nothing sets it for ongoing traffic, the legacy cashback path is effectively dormant and Task 8's trigger is moot — which would itself be a significant finding.
2. **Does any clawback already exist elsewhere** (e.g. in the withdraw module) that Task 8 would duplicate? The audit did not find one, but did not exhaustively read `withdraw/`.
3. **Involve's postback retry policy and source IPs** — needed to finalise Task 4's cap.

## Self-review

**Spec coverage** — all seven audited findings map to a task: critical forged postback → Task 1 (+ Task 2 bounds); no rate limit on postback → Task 4; secret in query string → Task 3; silent attribution loss → Task 7; unvalidated `Linking.openURL` → Task 6; unthrottled `/gototrack/activate` → Task 5 (bounded) and Task 9 (root cause); public merchant-ID exposure → Task 10. Plus two additions beyond the original audit: legacy clawback (Task 8) and the client-supplied mint identity (Task 9) — the latter surfaced only while planning Task 10, and is the more serious of the two findings in that pair.

**Dependency graph** — Tasks 1–8 are mutually independent and can ship in any order (1 first is recommended: it defends even against an already-leaked secret). **Task 9 must precede Task 10** — stripping `offer_id`/`network_merchant_id` from the merchants response while the client still has to send them back on activate would break activation outright. Task 9 subsumes the root cause of Task 5, but Task 5 is still worth shipping: it bounds provider cost per user, which server-side identity derivation does not.

**Task 10 is the only task with a possible client dependency.** Its Step 10 is a verify-don't-assume gate: if `sharedClient.get` does not attach the `Authorization` header, Task 10 blocks on an app change rather than shipping and 401ing every GoGoTrack screen.

**Placeholder scan** — no TBD/TODO steps; every code step carries real code. Two steps deliberately require reading a file before editing (Task 1 Step 10's module sweep, Task 7 Step 5's `captureHandledException` signature) because the exact content is environment-dependent; both name precisely what to look for rather than hand-waving.

**Type consistency** — `QUARANTINE_STATUS`/`UNMATCHED_ATTRIBUTION_REASON` (Task 1) are asserted as the literals `'quarantined'`/`'unmatched_attribution'` in Task 1's ingest tests. `MAX_CONVERSION_AMOUNT`/`OUT_OF_RANGE_AMOUNT_REASON` (Task 2) match the `'amount_out_of_range'` literal used in its tests. `removePointsFromUser`'s five-parameter signature (Task 8 Step 3) matches both the `PointReverser` interface and the positional assertions `d.removed[0][1]` (amount) and `d.removed[0][4]` (key) in Task 8 Step 6. `safeHttpUrl` (Task 6) returns `string | null` and is consumed with `?? undefined` in `merchantMapper.ts`, matching that field's existing `string | undefined` type. `resolveMintIdentity` (Task 9) returns `{ offer_id, network_merchant_id }` — snake_case to match the `LeanMerchant` type at `gototrack.service.ts:37-51` it reads from — and Task 9 Step 4 threads that one object into both the mint call and the persisted activation row. `toPublicMerchant` (Task 10) returns `PublicMerchant`, whose omitted keys are exactly the three the Task 10 tests assert are `undefined`.

**Reuse check** — Task 1 extends the existing `flagged`/`flag_reason` convention (`involve-postback.mapper.ts:132-135`) rather than adding a parallel mechanism; Task 6 extracts one helper from two existing duplicates rather than adding a third; Task 8 mirrors `awardReconciledPurchaseConversion`'s freeze-then-CAS discipline rather than inventing a new fence style; Tasks 4/5 reuse the in-repo `RateLimitGuard` + `@RateLimit` pattern. No new index is introduced anywhere (Task 1's lookup rides the existing `affiliate_destination_identity_unique_v1` prefix).

**Ordering rationale** — Task 3 (stop the leak) precedes Task 4 (bound the abuse) which precedes nothing else; Task 1 is placed first regardless because it defends even against an already-leaked secret. Task 8 is last: it is the largest, touches live money math, and is blocked on an open question for its final wiring.
