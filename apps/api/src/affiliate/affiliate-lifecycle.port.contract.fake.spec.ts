import { Types } from 'mongoose';

import { AffiliateLifecyclePort } from './affiliate-lifecycle.port';
import type { TrackingActiveOfferRow } from './affiliate-lifecycle.mongo.adapter';
import { describeAffiliateLifecyclePortContract } from './affiliate-lifecycle.port.contract';

class FakeAffiliateLifecyclePort extends AffiliateLifecyclePort {
  private offers = new Map<string, Record<string, unknown>>();
  primaryThrows = false;

  async reset(): Promise<void> {
    this.offers.clear();
    this.primaryThrows = false;
  }

  async seedOffer(doc: Record<string, unknown>): Promise<void> {
    const id = String(doc._id ?? new Types.ObjectId());
    this.offers.set(id, { ...doc, _id: id });
  }

  async backupFindPrimaryRow(): Promise<null> {
    if (this.primaryThrows) {
      return Promise.reject(new Error('broken'));
    }
    return null;
  }

  backupFindCandidateRows() {
    return Promise.resolve([]);
  }

  backupFindBrandMainLinks(): Promise<null> {
    return Promise.resolve(null);
  }

  backupCashbackRefusedExists(): Promise<boolean> {
    return Promise.resolve(false);
  }

  trackingFindActiveOffer(request: {
    source: string;
    offer_id: number;
    merchant_id: number;
  }): Promise<TrackingActiveOfferRow | null> {
    for (const row of this.offers.values()) {
      if (
        row.offer_id === request.offer_id &&
        row.merchant_id === request.merchant_id
      ) {
        return Promise.resolve(row as TrackingActiveOfferRow);
      }
    }
    return Promise.resolve(null);
  }

  trackingFindUnmanagedOffer(): Promise<null> {
    return Promise.resolve(null);
  }

  autoReturnFindCandidates() {
    return Promise.resolve([]);
  }

  autoReturnCompareSetReturn(): Promise<number> {
    return Promise.resolve(0);
  }

  autoReturnUpdateHopProbe(): Promise<void> {
    return Promise.resolve();
  }

  autoReturnReadReturnLanded(): Promise<null> {
    return Promise.resolve(null);
  }

  autoLiveFindWaitingCandidates() {
    return Promise.resolve([]);
  }

  autoLiveCompareSetLive(): Promise<number> {
    return Promise.resolve(0);
  }

  autoLiveFindBrandLogos() {
    return Promise.resolve([]);
  }
}

describeAffiliateLifecyclePortContract('fake', () => {
  const port = new FakeAffiliateLifecyclePort();
  return {
    port: () => port,
    reset: () => port.reset(),
    seedOffer: (doc) => port.seedOffer(doc),
    seedBrand: async () => undefined,
    brokenPrimaryRead: () => {
      const broken = new FakeAffiliateLifecyclePort();
      broken.primaryThrows = true;
      return broken;
    },
  };
});
