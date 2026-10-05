/**
 * Phase C — resolve the real Involve `offer_id`, `merchant_id`, `brand_id`,
 * and customer-facing `cashback_rate` for each row in `gogosense_merchants`.
 *
 * Join contract — two paths, tried in this order
 * ----------------------------------------------
 *   1. PRIMARY (what onboarding uses). The seed row names a catalogue offer:
 *        gogosense_merchants.offer_id
 *          → offers.{ offer_id, source: 'involve' }, live + reviewed
 *          → { merchant_id, cashback_rate }
 *
 *   2. FALLBACK, only when the row's `offer_id` is still 0:
 *        gogosense_merchants.brand_slug
 *          → brands.brand_slug (unique sparse)
 *          → brands._id
 *          → offers.brand_id filtered `source: 'involve'`
 *          → { offer_id, merchant_id }
 *
 * Path 2 was the original and only contract. It cannot resolve anything in
 * production: `brands` holds 0 documents and not one of the 262 offers carries a
 * `brand_id`, so it failed closed for every row with a brand error that pointed
 * at the wrong thing. Path 1 removes that dependency — the operator supplies one
 * verifiable integer from our own catalogue and the script still derives
 * `network_merchant_id` and `cashback_rate` itself, so a mistyped merchant id
 * cannot enter. Path 2 is retained so populating `brands` later is not a
 * regression.
 *
 * Supplying an offer_id does NOT weaken any check: the provider proof below and
 * every safety rail run identically on both paths.
 *
 * `network_merchant_id` on the gototrack row is the same integer as
 * `offers.merchant_id` — the affiliate provider (Involve) has one merchant id,
 * proven in `gototrack.service.ts` and `involve.service.ts` where the mint
 * routes `identity.network_merchant_id` into Involve's `merchant_id` field.
 *
 * Provider identity proof
 * -----------------------
 * We reuse `InvolveService.findOfferByOfferId` — the exact same live lookup
 * the admin "Auto applying with N% fee" flow uses — and assert the local
 * `offers.merchant_id` equals the provider's. Never assume identity from a
 * list endpoint; prove it per offer.
 *
 * Safety rails
 * ------------
 * - `--dry-run` is the default. Writing needs `--apply --approve-file <path>`.
 *   The apply path re-derives the plan live and refuses if any id changed
 *   since the operator reviewed the plan.
 * - Fails closed (exit non-zero, writes nothing) when:
 *     • a seeded offer_id names no live involve offer (absent, disabled,
 *       pending/rejected review, or source !== 'involve' — the last of which is
 *       what keeps a manual stub's synthetic ids out)
 *     • brand_slug matches 0 or >1 brands (fallback path)
 *     • brand matches 0 or >1 involve offers (fallback path)
 *     • provider disowns the offer (identity unproven)
 *     • local `offers.merchant_id` disagrees with provider's
 *     • existing non-zero id already differs from the resolved one
 * - Never touches `enabled`. Enabling a merchant is a separate action wired
 *   through `--enable <csv>`, which is deliberately mutually exclusive with
 *   the mapping path.
 *
 * Run:
 *   npm run gototrack:map-merchants:dry
 *   npm run gototrack:map-merchants  --  --approve-file /tmp/plan.json
 */

import 'dotenv/config';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

export type MapMerchantsMode = 'map' | 'enable';

/**
 * Flat option shape rather than a discriminated union — this file typechecks
 * under the repo's TS `strict: false` config, where union narrowing on
 * literal-typed discriminants doesn't kick in reliably. Runtime asserts still
 * enforce the invariants below.
 */
export type MapMerchantsOptions = {
  mode: MapMerchantsMode;
  dryRun?: boolean;
  approveFile?: string;
  approvePlan?: ApprovePlan;
  selectors?: string[];
  logger?: MapMerchantsLogger;
};

export type ParsedArgs = {
  mode: MapMerchantsMode;
  dryRun?: boolean;
  approveFile?: string;
  selectors?: string[];
};

export type MerchantPlan = {
  merchant_id: string;
  brand_slug: string;
  brand_id: string;
  offer_id: number;
  network_merchant_id: number;
  cashback_rate: string;
};

export type ApprovePlan = {
  generatedAt: string;
  operations: MerchantPlan[];
};

export type MapMerchantsStats = {
  merchantsScanned: number;
  partnerRequired: number;
  plans: MerchantPlan[];
  writes: number;
  errors: { merchantId: string; error: string }[];
  exitCode: number;
};

type MerchantRow = {
  merchant_id: string;
  brand_slug: string;
  offer_id: number;
  network_merchant_id: number;
  brand_id: string;
  cashback_rate?: string;
  enabled?: boolean;
  supply_status?: 'catalog_offer' | 'partner_required';
  supply_blocker?: string;
};

type BrandRow = { _id: string; brand_slug: string };

type OfferRow = {
  _id: string;
  offer_id: number;
  merchant_id: number;
  brand_id: string;
  source: string;
  commissions?: unknown[];
  commission_store?: number;
};

type RemoteOffer = { offer_id: number; merchant_id: number };

export type MapMerchantsPort = {
  scanMerchants(): AsyncIterable<MerchantRow>;
  findBrandsBySlug(slug: string): Promise<BrandRow[]>;
  findInvolveOffersByBrand(brandId: string): Promise<OfferRow[]>;
  /**
   * Direct catalogue lookup by the seed-supplied `offer_id`.
   *
   * The brand hop above cannot resolve anything in production today: `brands` is
   * empty and not one of the 262 offers carries a `brand_id`, so
   * `findBrandsBySlug` returns 0 and every row fails closed. This is the path
   * that works — the seed names a catalogue `offer_id`, and the script still
   * derives `network_merchant_id` and `cashback_rate` from that offer rather than
   * trusting an operator to type two matching integers.
   *
   * Scoped to live, mintable rows: `source: 'involve'` (which also excludes a
   * manual stub, whose synthetic `Date.now()` ids would pass a non-zero check and
   * then fail every click-out), not `disabled`, and not awaiting or refused
   * review.
   */
  findInvolveOfferByOfferId(offerId: number): Promise<OfferRow | null>;
  /**
   * Read the provider catalogue once, before any per-merchant lookup. Involve has
   * no per-offer endpoint, so every `findRemoteInvolveOffer` resolves against one
   * shared catalogue index; discovering it lazily inside the loop meant the first
   * merchant paid the whole read and a failure there was reported as that
   * merchant's identity verdict. Warming separately keeps a provider fault
   * distinguishable from a supply fact.
   */
  warmRemoteOfferIndex(): Promise<void>;
  findRemoteInvolveOffer(offerId: number): Promise<RemoteOffer | null>;
  updateMerchant(
    merchantId: string,
    patch: {
      offer_id: number;
      network_merchant_id: number;
      brand_id: string;
      cashback_rate: string;
    },
  ): Promise<void>;
  enableMerchants(
    ids: string[],
  ): Promise<{ matchedCount: number; modifiedCount: number }>;
};

export type MapMerchantsLogger = Pick<
  Console,
  'log' | 'warn' | 'error' | 'table'
>;

/**
 * Seed rows carry placeholder `brand_id` strings like `brand-shopee`; only a
 * 24-character lowercase hex string is a real Mongo ObjectId. Anything else
 * counts as "unmapped" and is safe to overwrite with the resolved brand id.
 */
export function isRealBrandObjectId(value: unknown): boolean {
  return typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
}

const DEFAULT_PLATFORM_FEE_PERCENT = 30;
const round2 = (n: number) => Math.round(n * 100) / 100;

function parseCommissionPercent(value: unknown): number | null {
  if (value == null) return null;
  const str = typeof value === 'string' ? value : String(value);
  const match = str.trim().match(/([\d.]+)\s*%/);
  if (!match) return null;
  const parsed = parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function collectInvolvePercents(commissions: unknown[] | undefined): number[] {
  const percents: number[] = [];
  for (const row of commissions ?? []) {
    if (row != null && typeof row === 'object' && !Array.isArray(row)) {
      for (const value of Object.values(row as Record<string, unknown>)) {
        const percent = parseCommissionPercent(value);
        if (percent != null) percents.push(percent);
      }
    } else {
      const percent = parseCommissionPercent(row);
      if (percent != null) percents.push(percent);
    }
  }
  return percents;
}

/**
 * Mirrors `apps/admin/src/lib/offerDeeplink.ts#formatOfferCashbackLabel` — the
 * customer-facing label. Keeps the mapping script from re-inventing what the
 * admin already agreed on: `commission_store` wins when positive, otherwise the
 * best Involve `Commission` percent net of the platform fee.
 */
export function deriveCashbackRate(offer: {
  commission_store?: number;
  commissions?: unknown[];
}): string {
  const store = offer.commission_store;
  if (typeof store === 'number' && Number.isFinite(store) && store > 0) {
    return `${store}%`;
  }
  const percents = collectInvolvePercents(offer.commissions);
  if (percents.length === 0) return '';
  const max = Math.max(...percents);
  const net = round2(max * (1 - DEFAULT_PLATFORM_FEE_PERCENT / 100));
  return `${net}%`;
}

export function buildMappingUpdate(resolved: {
  offer_id: number;
  network_merchant_id: number;
  brand_id: string;
  cashback_rate: string;
}): {
  offer_id: number;
  network_merchant_id: number;
  brand_id: string;
  cashback_rate: string;
} {
  return {
    offer_id: resolved.offer_id,
    network_merchant_id: resolved.network_merchant_id,
    brand_id: resolved.brand_id,
    cashback_rate: resolved.cashback_rate,
  };
}

export function isValidApproveFile(value: unknown): value is ApprovePlan {
  if (!value || typeof value !== 'object') return false;
  const operations = (value as { operations?: unknown }).operations;
  if (!Array.isArray(operations)) return false;
  for (const op of operations) {
    if (!op || typeof op !== 'object') return false;
    const shape = op as Record<string, unknown>;
    if (typeof shape.merchant_id !== 'string') return false;
    if (typeof shape.brand_slug !== 'string') return false;
    if (typeof shape.brand_id !== 'string') return false;
    if (typeof shape.offer_id !== 'number') return false;
    if (typeof shape.network_merchant_id !== 'number') return false;
    if (typeof shape.cashback_rate !== 'string') return false;
  }
  return true;
}

function csvSelectors(value: string): string[] {
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function parseMapMerchantsArgs(argv: string[]): ParsedArgs {
  let apply = false;
  let dryRun = false;
  let approveFile: string | undefined;
  const enableSelectors: string[] = [];
  let sawEnable = false;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--apply') {
      apply = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg === '--approve-file') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('--approve-file requires a path argument');
      }
      approveFile = next;
      index += 1;
      continue;
    }
    if (arg.startsWith('--approve-file=')) {
      approveFile = arg.slice('--approve-file='.length);
      continue;
    }
    if (arg === '--enable') {
      const next = argv[index + 1];
      if (!next) {
        throw new Error('--enable requires a merchant-id csv');
      }
      sawEnable = true;
      enableSelectors.push(...csvSelectors(next));
      index += 1;
      continue;
    }
    if (arg.startsWith('--enable=')) {
      sawEnable = true;
      enableSelectors.push(...csvSelectors(arg.slice('--enable='.length)));
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }

  if (sawEnable && (apply || dryRun || approveFile)) {
    throw new Error(
      'cannot combine --enable with mapping flags (--apply / --dry-run / --approve-file)',
    );
  }
  if (apply && dryRun) {
    throw new Error('Choose either --apply or --dry-run, not both');
  }
  if (sawEnable) {
    return { mode: 'enable', selectors: enableSelectors };
  }
  if (apply) {
    if (!approveFile) {
      throw new Error(
        '--apply requires --approve-file <path> so writes are gated on a reviewed plan',
      );
    }
    return { mode: 'map', dryRun: false, approveFile };
  }
  return { mode: 'map', dryRun: true };
}

async function derivePlanFor(
  port: MapMerchantsPort,
  merchant: MerchantRow,
): Promise<MerchantPlan> {
  const slug = merchant.brand_slug?.trim().toLowerCase();
  if (!slug) {
    throw new Error(`brand_slug is empty for merchant ${merchant.merchant_id}`);
  }

  // Two ways to reach the offer, tried in this order.
  //
  // 1. The seed named a catalogue `offer_id` directly. This is the path that
  //    works today and the one the 30+ brand onboarding uses.
  // 2. The original brand hop, kept so nothing regresses if `brands` and
  //    `offers.brand_id` are populated later. It cannot resolve anything in
  //    production right now — `brands` is empty and no offer carries a
  //    `brand_id` — which is why (1) exists.
  //
  // Deliberately NOT a fallback chain that swallows failures: if the seed named
  // an offer_id and that offer is missing or not mintable, we fail closed rather
  // than quietly trying the brand hop and reporting a brand error for what is
  // actually a bad offer id.
  let offer: OfferRow;
  // On the direct path there is no brands row to resolve, so `brand_id` keeps
  // whatever the row already carries (the seed's `brand-<slug>` placeholder).
  // `brand_id` is read by no runtime path — it exists so an operator can tell a
  // mapped row from a placeholder — so leaving it untouched is honest, whereas
  // inventing an ObjectId would fake a join that does not exist.
  let resolvedBrandId = merchant.brand_id;
  if (merchant.offer_id !== 0) {
    const seeded = await port.findInvolveOfferByOfferId(merchant.offer_id);
    if (!seeded) {
      throw new Error(
        `seeded offer_id ${merchant.offer_id} for ${merchant.merchant_id} is not a live involve offer ` +
          `(absent, disabled, pending/rejected review, or source !== 'involve')`,
      );
    }
    offer = seeded;
  } else {
    const brands = await port.findBrandsBySlug(slug);
    if (brands.length !== 1) {
      throw new Error(
        `brand_slug matched ${brands.length} brands (expected 1) for ${merchant.merchant_id}. ` +
          `Give the seed row a catalogue offer_id instead — brands is empty in production, ` +
          `so this join cannot resolve.`,
      );
    }
    const [brand] = brands;
    const offers = await port.findInvolveOffersByBrand(brand._id);
    if (offers.length !== 1) {
      throw new Error(
        `brand ${brand._id} matched ${offers.length} involve offers (expected 1) for ${merchant.merchant_id}`,
      );
    }
    [offer] = offers;
    resolvedBrandId = String(brand._id);
  }

  const remote = await port.findRemoteInvolveOffer(offer.offer_id);
  if (!remote) {
    throw new Error(
      `identity unproven: provider returned no row for offer_id ${offer.offer_id}`,
    );
  }
  if (remote.offer_id !== offer.offer_id) {
    throw new Error(
      `identity unproven: provider offer_id ${remote.offer_id} differs from local ${offer.offer_id}`,
    );
  }
  if (remote.merchant_id !== offer.merchant_id) {
    throw new Error(
      `local offers.merchant_id ${offer.merchant_id} disagrees with provider ${remote.merchant_id}`,
    );
  }
  return {
    merchant_id: merchant.merchant_id,
    brand_slug: slug,
    brand_id: resolvedBrandId,
    offer_id: offer.offer_id,
    network_merchant_id: offer.merchant_id,
    cashback_rate: deriveCashbackRate(offer),
  };
}

/**
 * Existing non-zero numeric ids or a real ObjectId brand_id can only be
 * rewritten by the operator, not silently by the script. `enabled` is never
 * touched by this path — that's what the `enable` mode is for.
 */
function assertSafeToWrite(merchant: MerchantRow, plan: MerchantPlan): void {
  if (merchant.offer_id !== 0 && merchant.offer_id !== plan.offer_id) {
    throw new Error(
      `existing offer_id ${merchant.offer_id} differs from resolved ${plan.offer_id}`,
    );
  }
  if (
    merchant.network_merchant_id !== 0 &&
    merchant.network_merchant_id !== plan.network_merchant_id
  ) {
    throw new Error(
      `existing network_merchant_id ${merchant.network_merchant_id} differs from resolved ${plan.network_merchant_id}`,
    );
  }
  if (
    isRealBrandObjectId(merchant.brand_id) &&
    merchant.brand_id !== plan.brand_id
  ) {
    throw new Error(
      `existing brand_id ${merchant.brand_id} differs from resolved ${plan.brand_id}`,
    );
  }
}

function plansEqual(a: MerchantPlan, b: MerchantPlan): boolean {
  return (
    a.merchant_id === b.merchant_id &&
    a.brand_slug === b.brand_slug &&
    a.brand_id === b.brand_id &&
    a.offer_id === b.offer_id &&
    a.network_merchant_id === b.network_merchant_id &&
    a.cashback_rate === b.cashback_rate
  );
}

function diffAgainstApproveFile(
  live: MerchantPlan[],
  approved: MerchantPlan[],
): string[] {
  const diffs: string[] = [];
  const approvedById = new Map(
    approved.map((op) => [op.merchant_id, op] as const),
  );
  const liveById = new Map(live.map((op) => [op.merchant_id, op] as const));
  for (const [id, op] of liveById) {
    const approvedOp = approvedById.get(id);
    if (!approvedOp) {
      diffs.push(
        `${id}: not present in approve-file (live derived a new operation)`,
      );
      continue;
    }
    if (!plansEqual(op, approvedOp)) {
      diffs.push(
        `${id}: live plan differs from approve-file (expected ${JSON.stringify(
          approvedOp,
        )}, got ${JSON.stringify(op)})`,
      );
    }
  }
  for (const [id] of approvedById) {
    if (!liveById.has(id)) {
      diffs.push(
        `${id}: present in approve-file but no live plan derived (drop or removal)`,
      );
    }
  }
  return diffs;
}

export async function runMapMerchants(
  port: MapMerchantsPort,
  options: MapMerchantsOptions,
): Promise<MapMerchantsStats> {
  const logger = options.logger ?? console;
  const stats: MapMerchantsStats = {
    merchantsScanned: 0,
    partnerRequired: 0,
    plans: [],
    writes: 0,
    errors: [],
    exitCode: 0,
  };

  if (options.mode === 'enable') {
    if (options.selectors.length === 0) {
      stats.errors.push({
        merchantId: '(enable)',
        error: '--enable received an empty selector list',
      });
      stats.exitCode = 1;
      return stats;
    }
    // Refuse to publish a row that has not been mapped.
    //
    // `enabled` is the only gate on customer visibility — `listMerchants` filters
    // on it alone. Enabling a row whose ids are still 0 puts a brand in the
    // catalogue, feeds its packages to the client detection allowlist where they
    // burn the shared per-IP detect budget, gets it matched by `matchMerchant`,
    // then downgrades it to `manual_review` so no nudge ever renders, and finally
    // has `resolveMintIdentity` reject it as "not activatable yet". The brand looks
    // supported to operators and can never pay anyone. That is the ordering hazard
    // — enable before map — and the only way to make it impossible is to check here.
    //
    // All-or-nothing on purpose: a partial enable would leave some brands published
    // and some not, with no record of which, and the operator's next instinct is to
    // re-run the command.
    const mapped = new Map<string, MerchantRow>();
    for await (const merchant of port.scanMerchants()) {
      mapped.set(merchant.merchant_id, merchant);
    }
    const unmapped: string[] = [];
    const missing: string[] = [];
    for (const selector of options.selectors) {
      const row = mapped.get(selector);
      if (!row) {
        missing.push(selector);
        continue;
      }
      if (
        row.supply_status === 'partner_required' ||
        !row.offer_id ||
        !row.network_merchant_id
      ) {
        unmapped.push(
          `${selector} (supply_status=${row.supply_status ?? 'catalog_offer'}, offer_id=${row.offer_id}, network_merchant_id=${row.network_merchant_id})`,
        );
      }
    }
    if (missing.length > 0) {
      stats.errors.push({
        merchantId: '(enable)',
        error: `no such merchant row: ${missing.join(', ')}`,
      });
    }
    if (unmapped.length > 0) {
      stats.errors.push({
        merchantId: '(enable)',
        error:
          `refusing to enable unmapped merchant(s): ${unmapped.join('; ')}. ` +
          `Run the mapping path first — an enabled row with placeholder ids is ` +
          `visible to customers and can never activate.`,
      });
    }
    if (stats.errors.length > 0) {
      stats.exitCode = 1;
      return stats;
    }

    const result = await port.enableMerchants(options.selectors);
    logger.log(
      `[map-gototrack-merchants] enable matched=${result.matchedCount} modified=${result.modifiedCount}`,
    );
    return stats;
  }

  // One catalogue read for the whole audit, before any verdict is formed. If the
  // provider cannot be read, no merchant's commercial status is knowable, so stop
  // here — reporting 47 individual "identity unproven" lines for one upstream
  // failure invites the reader to conclude the supply is missing.
  try {
    await port.warmRemoteOfferIndex();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    stats.errors.push({
      merchantId: '(catalogue)',
      error: `provider catalogue unavailable, no merchant audited: ${message}`,
    });
    logger.error(
      `[map-gototrack-merchants] provider catalogue unavailable: ${message}`,
    );
    stats.exitCode = 2;
    return stats;
  }

  const livePlans: MerchantPlan[] = [];
  const perMerchant = new Map<string, MerchantRow>();
  for await (const merchant of port.scanMerchants()) {
    stats.merchantsScanned += 1;
    perMerchant.set(merchant.merchant_id, merchant);
    if (merchant.supply_status === 'partner_required') {
      stats.partnerRequired += 1;
      logger.warn(
        `[map-gototrack-merchants] ${merchant.merchant_id}: partner required; skipped (${merchant.supply_blocker || 'no provider supply'})`,
      );
      continue;
    }
    try {
      const plan = await derivePlanFor(port, merchant);
      assertSafeToWrite(merchant, plan);
      livePlans.push(plan);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stats.errors.push({ merchantId: merchant.merchant_id, error: message });
      logger.error(
        `[map-gototrack-merchants] ${merchant.merchant_id}: ${message}`,
      );
    }
  }

  stats.plans = livePlans;

  if (stats.errors.length > 0) {
    stats.exitCode = 2;
    return stats;
  }

  if (options.dryRun) {
    logger.log(
      `[map-gototrack-merchants] dry-run merchants=${stats.merchantsScanned} plans=${livePlans.length} partnerRequired=${stats.partnerRequired}`,
    );
    return stats;
  }

  const approvedPlan =
    options.approvePlan ??
    (options.approveFile ? loadApproveFile(options.approveFile) : undefined);
  if (!approvedPlan) {
    stats.errors.push({
      merchantId: '(apply)',
      error:
        '--apply requires an --approve-file, or a caller-provided approvePlan in-process',
    });
    stats.exitCode = 1;
    return stats;
  }
  if (!isValidApproveFile(approvedPlan)) {
    stats.errors.push({
      merchantId: '(apply)',
      error: 'approve-file failed shape validation',
    });
    stats.exitCode = 1;
    return stats;
  }
  const diffs = diffAgainstApproveFile(livePlans, approvedPlan.operations);
  if (diffs.length > 0) {
    for (const diff of diffs) {
      stats.errors.push({
        merchantId: '(apply)',
        error: `approve-file differs: ${diff}`,
      });
      logger.error(`[map-gototrack-merchants] approve-file differs: ${diff}`);
    }
    stats.exitCode = 3;
    return stats;
  }

  for (const plan of livePlans) {
    const update = buildMappingUpdate(plan);
    await port.updateMerchant(plan.merchant_id, update);
    stats.writes += 1;
  }
  logger.log(
    `[map-gototrack-merchants] apply merchants=${stats.merchantsScanned} writes=${stats.writes}`,
  );
  return stats;
}

function loadApproveFile(path: string): ApprovePlan {
  const raw = readFileSync(path, 'utf8');
  const parsed = JSON.parse(raw);
  if (!isValidApproveFile(parsed)) {
    throw new Error(`approve-file at ${path} failed shape validation`);
  }
  return parsed;
}

/*
 * ---------------------------------------------------------------------------
 * Concrete Mongoose/Involve port — only wired in when the script is run
 * directly. Tests build their own port implementations against
 * `MapMerchantsPort` so nothing here touches a real DB during Jest.
 * ---------------------------------------------------------------------------
 */

// Only the catalogue read is required. `findOfferByOfferId` was deliberately
// dropped: it collapses an infra fault into the same `null` a genuine miss
// returns, which is the conflation this audit must not make.
type InvolveClientLike = {
  loadOfferIndex(): Promise<Map<number, Record<string, unknown>>>;
};

export function createMongoosePort(
  involve: InvolveClientLike,
): MapMerchantsPort {
  // Untyped collection handles: `offers.brand_id` is an ObjectId at rest and
  // `brands._id` is likewise an ObjectId, but our port speaks in string ids so
  // callers never handle Mongo types directly. Keeping the driver-level types
  // as `any` avoids fighting the ObjectId/string mismatch in every filter.
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const db = mongoose.connection.db!;
  const merchants: any = db.collection('gogosense_merchants');
  const brands: any = db.collection('brands');
  const offers: any = db.collection('offers');
  /* eslint-enable @typescript-eslint/no-explicit-any */
  // The one catalogue read every verdict derives from. Held here so the audit
  // never re-enters the service mid-loop: the service's index has a 5-minute
  // TTL, so a long run would otherwise trigger a fresh read inside the loop and
  // report an infra timeout as that merchant's identity verdict.
  let warmedIndex: Map<number, Record<string, unknown>> | null = null;
  return {
    scanMerchants: () => merchants.find({}),
    async findBrandsBySlug(slug) {
      const rows = await brands.find({ brand_slug: slug }).toArray();
      return rows.map((row: { _id: unknown; brand_slug: string }) => ({
        _id: String(row._id),
        brand_slug: row.brand_slug,
      }));
    },
    async findInvolveOfferByOfferId(offerId) {
      // Mirrors ACTIVE_OFFER_FILTER's intent rather than importing it: a row that
      // is disabled or still awaiting review must not be onboarded, even though
      // it would mint. `source: 'involve'` is what excludes a manual stub —
      // those carry synthetic Date.now() ids that clear a non-zero check and then
      // fail every click-out, which is the documented Lazada failure.
      const row = await offers.findOne({
        offer_id: offerId,
        source: 'involve',
        disabled: { $ne: true },
        status: { $nin: ['pending_review', 'rejected'] },
      });
      if (!row) return null;
      return {
        _id: String(row._id),
        offer_id: row.offer_id,
        merchant_id: row.merchant_id,
        brand_id: row.brand_id ? String(row.brand_id) : '',
        source: row.source,
        commissions: row.commissions,
        commission_store: row.commission_store,
      };
    },
    async findInvolveOffersByBrand(brandId) {
      const rows = await offers
        .find({
          brand_id: new mongoose.Types.ObjectId(brandId),
          source: 'involve',
        })
        .toArray();
      return rows.map(
        (row: {
          _id: unknown;
          offer_id: number;
          merchant_id: number;
          brand_id: unknown;
          source: string;
          commissions?: unknown[];
          commission_store?: number;
        }) => ({
          _id: String(row._id),
          offer_id: row.offer_id,
          merchant_id: row.merchant_id,
          brand_id: String(row.brand_id),
          source: row.source,
          commissions: row.commissions,
          commission_store: row.commission_store,
        }),
      );
    },
    async warmRemoteOfferIndex() {
      // Throws on a provider fault (OFFER_INDEX_TIMEOUT, auth failure) rather
      // than resolving empty, so the caller can abort instead of reading a
      // failed catalogue as an empty one.
      warmedIndex = await involve.loadOfferIndex();
    },
    async findRemoteInvolveOffer(offerId) {
      if (!warmedIndex) {
        // Never silently fall back to a lazy read — that is the path that turns
        // a provider fault into 47 "identity unproven" verdicts.
        throw new Error(
          'offer index not warmed; call warmRemoteOfferIndex before resolving offers',
        );
      }
      if (!Number.isFinite(offerId)) return null;
      const row = warmedIndex.get(offerId);
      // Identity guard, carried over from InvolveService.findOfferByOfferId.
      // `/offers/all` is a LIST endpoint, so identity is not structural here.
      // What this port returns is PERSISTED onto the merchant, so a mismatched
      // row would write one merchant's commissions against another's id.
      if (!row || Number(row.offer_id) !== offerId) return null;
      const remoteOfferId = Number(row.offer_id);
      const remoteMerchantId = Number(row.merchant_id);
      if (
        !Number.isFinite(remoteOfferId) ||
        !Number.isFinite(remoteMerchantId)
      ) {
        return null;
      }
      return { offer_id: remoteOfferId, merchant_id: remoteMerchantId };
    },
    async updateMerchant(merchantId, patch) {
      await merchants.updateOne(
        { merchant_id: merchantId },
        {
          $set: {
            offer_id: patch.offer_id,
            network_merchant_id: patch.network_merchant_id,
            brand_id: patch.brand_id,
            cashback_rate: patch.cashback_rate,
          },
        },
      );
    },
    async enableMerchants(ids) {
      const result = await merchants.updateMany(
        { merchant_id: { $in: ids } },
        { $set: { enabled: true } },
      );
      return {
        matchedCount: result.matchedCount ?? 0,
        modifiedCount: result.modifiedCount ?? 0,
      };
    },
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  const parsed = parseMapMerchantsArgs(argv);
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is not set. Aborting.');
  }

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('map-gototrack-merchants'),
  );
  try {
    // Lazy require so tests never pull the whole Nest DI graph. AppModule's
    // MongooseModule.forRoot reads MONGO_APP_NAME when app.module is first
    // loaded, so its connection announces this script's name too (#3015).
    process.env.MONGO_APP_NAME = 'gogocash-script-map-gototrack-merchants';
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { NestFactory } = require('@nestjs/core');
    const { AppModule } = require('../src/app.module');
    const { InvolveService } = require('../src/involve/involve.service');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    });
    try {
      const involve = app.get(InvolveService) as InvolveClientLike;
      const port = createMongoosePort(involve);

      const options: MapMerchantsOptions =
        parsed.mode === 'enable'
          ? { mode: 'enable', selectors: parsed.selectors }
          : parsed.dryRun
            ? { mode: 'map', dryRun: true }
            : { mode: 'map', dryRun: false, approveFile: parsed.approveFile };

      const stats = await runMapMerchants(port, options);
      console.table({
        'Merchants scanned': stats.merchantsScanned,
        'Plans derived': stats.plans.length,
        'Partner required': stats.partnerRequired,
        Writes: stats.writes,
        Errors: stats.errors.length,
      });
      if (parsed.mode === 'map' && parsed.dryRun) {
        console.log(
          JSON.stringify(
            { generatedAt: new Date().toISOString(), operations: stats.plans },
            null,
            2,
          ),
        );
      }
      return stats.exitCode;
    } finally {
      await app.close();
    }
  } finally {
    await mongoose.disconnect();
  }
}

const directExecution =
  typeof require !== 'undefined' && typeof module !== 'undefined'
    ? require.main === module
    : process.argv[1]?.endsWith('map-gototrack-merchants.ts');
if (directExecution) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error('[map-gototrack-merchants] fatal error:', error);
      process.exitCode = 1;
    });
}
