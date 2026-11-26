import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import {
  FLASH_SALE_COUPON_SELECT,
  FLASH_SALE_OFFER_SELECT,
} from './flash-sale-items';
import {
  describeFlashSalePortContract,
  type FlashSaleContractHarness,
} from './flash-sale.port.contract';
import {
  FlashSalePort,
  type FlashSaleCampaignInsert,
  type FlashSaleCampaignReplace,
  type FlashSaleRow,
} from './flash-sale.port';

/**
 * The in-memory stand-in runs the same contract as the MongoDB adapter
 * (#6396 Part 6). It keeps the predicates the contract names; it is not a
 * second MongoDB.
 */

const LEAD_MS = 12 * 3_600_000;

class MemoryTransactions implements TransactionPort {
  async run<T>(work: (tx: TransactionToken) => Promise<T>): Promise<T> {
    return work({ kind: 'memory' } as unknown as TransactionToken);
  }
}

class BrokenPort extends FlashSalePort {
  private fail(): Promise<never> {
    return Promise.reject(new Error('store down'));
  }
  listCampaigns(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
  findCampaignById(): Promise<FlashSaleRow | null> {
    return this.fail();
  }
  insertCampaign(): Promise<FlashSaleRow> {
    return this.fail();
  }
  replaceCampaign(): Promise<FlashSaleRow | null> {
    return this.fail();
  }
  deleteCampaign(): Promise<number> {
    return this.fail();
  }
  findEnabledOverlap(): Promise<FlashSaleRow | null> {
    return this.fail();
  }
  provisionMarketLock(): Promise<void> {
    return this.fail();
  }
  bumpMarketLock(): Promise<void> {
    return this.fail();
  }
  findAdminCoupons(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
  findAdminOffers(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
  findCurrentCampaign(): Promise<FlashSaleRow | null> {
    return this.fail();
  }
  findPublicCoupons(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
  findPublicOffers(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
  findLinkedBrands(): Promise<FlashSaleRow[]> {
    return this.fail();
  }
}

function asRow(doc: Record<string, unknown>): FlashSaleRow {
  return { ...doc, _id: String(doc._id) };
}

function pickSelect(
  doc: Record<string, unknown>,
  select: string,
): FlashSaleRow {
  const out: Record<string, unknown> = { _id: String(doc._id) };
  for (const key of select.split(/\s+/)) {
    if (key && key !== '_id' && key in doc) {
      out[key] = doc[key];
    }
  }
  return out as FlashSaleRow;
}

function matchesMarket(
  doc: Record<string, unknown>,
  filter: Record<string, unknown>,
): boolean {
  const market = filter.market;
  if (market === undefined) return true;
  if (typeof market === 'string') return doc.market === market;
  if (market && typeof market === 'object' && '$in' in market) {
    return (market.$in as unknown[]).includes(doc.market);
  }
  return false;
}

function sellsIn(doc: Record<string, unknown>, market: string): boolean {
  if (doc.is_global === true) return true;
  const tokens = [market, 'INTERNATIONAL', 'GLOBAL'];
  const countries = Array.isArray(doc.countries_iso) ? doc.countries_iso : [];
  return countries.some((token) => tokens.includes(String(token)));
}

function publicOffer(doc: Record<string, unknown>): boolean {
  if (doc.disabled === true) return false;
  if (doc.status === 'pending_review' || doc.status === 'rejected')
    return false;
  if (doc.partner_availability === 'unavailable') return false;
  if (doc.cashback_allowed === false) return false;
  if (doc.source === 'manual') return false;
  if (typeof doc.offer_id !== 'number' || !(doc.offer_id > 0)) return false;
  if (typeof doc.merchant_id !== 'number' || !(doc.merchant_id > 0))
    return false;
  return true;
}

class MemoryFlashSale extends FlashSalePort {
  campaigns: Record<string, unknown>[] = [];
  coupons: Record<string, unknown>[] = [];
  offers: Record<string, unknown>[] = [];
  brands: Record<string, unknown>[] = [];
  locks: Record<string, unknown>[] = [];
  private seq = 0;

  listCampaigns(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<FlashSaleRow[]> {
    const rows = this.campaigns
      .filter((doc) => matchesMarket(doc, filter))
      .sort((a, b) => {
        const start =
          (b.starts_at as Date).getTime() - (a.starts_at as Date).getTime();
        if (start !== 0) return start;
        return String(b._id).localeCompare(String(a._id));
      })
      .slice(0, limit)
      .map(asRow);
    return Promise.resolve(rows);
  }

  findCampaignById(id: string): Promise<FlashSaleRow | null> {
    const found = this.campaigns.find((doc) => doc._id === id);
    return Promise.resolve(found ? asRow(found) : null);
  }

  insertCampaign(doc: FlashSaleCampaignInsert): Promise<FlashSaleRow> {
    this.seq += 1;
    const _id = `64f1000000000000000000${this.seq.toString(16).padStart(2, '0')}`;
    const now = new Date();
    const stored = { ...doc, _id, createdAt: now, updatedAt: now, __v: 0 };
    this.campaigns.push(stored);
    return Promise.resolve(asRow(stored));
  }

  replaceCampaign(
    id: string,
    market: string,
    set: FlashSaleCampaignReplace,
  ): Promise<FlashSaleRow | null> {
    const found = this.campaigns.find(
      (doc) => doc._id === id && doc.market === market,
    );
    if (!found) return Promise.resolve(null);
    Object.assign(found, set, { updatedAt: new Date() });
    return Promise.resolve(asRow(found));
  }

  deleteCampaign(id: string, market: string): Promise<number> {
    const before = this.campaigns.length;
    this.campaigns = this.campaigns.filter(
      (doc) => !(doc._id === id && doc.market === market),
    );
    return Promise.resolve(before - this.campaigns.length);
  }

  findEnabledOverlap(
    market: string,
    startsAt: Date,
    endsAt: Date,
    excludeId: string | undefined,
  ): Promise<FlashSaleRow | null> {
    const found = this.campaigns.find((doc) => {
      if (doc.market !== market || doc.enabled !== true) return false;
      if (excludeId && doc._id === excludeId) return false;
      const start = doc.starts_at as Date;
      const end = doc.ends_at as Date;
      return start < endsAt && end > startsAt;
    });
    if (!found) return Promise.resolve(null);
    return Promise.resolve({
      _id: String(found._id),
      title: found.title,
      starts_at: found.starts_at,
      ends_at: found.ends_at,
    });
  }

  provisionMarketLock(market: string): Promise<void> {
    if (!this.locks.some((lock) => lock._id === market)) {
      this.locks.push({ _id: market, rev: 0 });
    }
    return Promise.resolve();
  }

  bumpMarketLock(market: string): Promise<void> {
    const lock = this.locks.find((row) => row._id === market);
    if (lock) lock.rev = (lock.rev as number) + 1;
    else this.locks.push({ _id: market, rev: 1 });
    return Promise.resolve();
  }

  findAdminCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    return Promise.resolve(
      this.coupons
        .filter(
          (doc) => ids.includes(String(doc._id)) && !('archived_at' in doc),
        )
        .map((doc) => ({ _id: String(doc._id), offer_id: doc.offer_id })),
    );
  }

  findAdminOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    return Promise.resolve(
      this.offers
        .filter((doc) => ids.includes(String(doc._id)) && sellsIn(doc, market))
        .map((doc) => ({
          _id: String(doc._id),
          source: doc.source,
          offer_id: doc.offer_id,
          merchant_id: doc.merchant_id,
        })),
    );
  }

  findCurrentCampaign(market: string, now: Date): Promise<FlashSaleRow | null> {
    const opening = new Date(now.getTime() + LEAD_MS);
    const found = this.campaigns
      .filter((doc) => {
        if (doc.market !== market || doc.enabled !== true) return false;
        if (!((doc.ends_at as Date) > now)) return false;
        if (!((doc.starts_at as Date) <= opening)) return false;
        return true;
      })
      .sort((a, b) => {
        const start =
          (a.starts_at as Date).getTime() - (b.starts_at as Date).getTime();
        if (start !== 0) return start;
        return String(a._id).localeCompare(String(b._id));
      })[0];
    return Promise.resolve(found ? asRow(found) : null);
  }

  findPublicCoupons(ids: readonly string[]): Promise<FlashSaleRow[]> {
    return Promise.resolve(
      this.coupons
        .filter(
          (doc) => ids.includes(String(doc._id)) && !('archived_at' in doc),
        )
        .map((doc) => pickSelect(doc, FLASH_SALE_COUPON_SELECT)),
    );
  }

  findPublicOffers(
    ids: readonly string[],
    market: string,
  ): Promise<FlashSaleRow[]> {
    return Promise.resolve(
      this.offers
        .filter(
          (doc) =>
            ids.includes(String(doc._id)) &&
            sellsIn(doc, market) &&
            publicOffer(doc),
        )
        .map((doc) => pickSelect(doc, FLASH_SALE_OFFER_SELECT)),
    );
  }

  findLinkedBrands(ids: readonly string[]): Promise<FlashSaleRow[]> {
    return Promise.resolve(
      this.brands
        .filter((doc) => ids.includes(String(doc._id)) && doc.disabled !== true)
        .map((doc) => ({ _id: String(doc._id), brand_name: doc.brand_name })),
    );
  }
}

describeFlashSalePortContract('in-memory stand-in', () => {
  const memory = new MemoryFlashSale();
  const harness: FlashSaleContractHarness = {
    port: () => memory,
    transactions: () => new MemoryTransactions(),
    reset: async () => {
      memory.campaigns = [];
      memory.coupons = [];
      memory.offers = [];
      memory.brands = [];
      memory.locks = [];
    },
    seedCampaign: async (doc) => {
      memory.campaigns.push({ ...doc });
    },
    seedCoupon: async (doc) => {
      memory.coupons.push({ ...doc });
    },
    seedOffer: async (doc) => {
      memory.offers.push({ ...doc });
    },
    seedBrand: async (doc) => {
      memory.brands.push({ ...doc });
    },
    campaigns: async () => memory.campaigns.map((doc) => ({ ...doc })),
    locks: async () => memory.locks.map((doc) => ({ ...doc })),
    broken: () => new BrokenPort(),
  };
  return harness;
});
