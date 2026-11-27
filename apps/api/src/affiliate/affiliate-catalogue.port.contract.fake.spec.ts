import type { FeedVerdict } from './catalogue-visibility';
import { AffiliateCataloguePort } from './affiliate-catalogue.port';
import {
  describeAffiliateCataloguePortContract,
  type AffiliateCatalogueContractHarness,
} from './affiliate-catalogue.port.contract';

class FakeAffiliateCataloguePort extends AffiliateCataloguePort {
  private baselines: Record<string, unknown>[] = [];

  async readFeedBaseline(source: 'involve' | 'optimise') {
    return this.baselines.find((r) => r._id === source)?.last_good_count;
  }

  async recordFeedVerdict(
    source: 'involve' | 'optimise',
    verdict: FeedVerdict,
    now: Date,
  ): Promise<void> {
    if (verdict.hide === false) return;
    const row = {
      _id: source,
      last_good_count: verdict.feedCount,
      last_good_at: now,
    };
    this.baselines = [...this.baselines.filter((r) => r._id !== source), row];
  }

  async hideProgrammesMissingFromFeed(): Promise<[]> {
    return [];
  }

  // Interim (fix round 1, slice 1): the cap-currency methods arrive with the
  // full stand-in in the contract slice.
  clearPartnerCurrencyHeld(): Promise<void> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  writeGuardedCurrency(): Promise<boolean> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  recordCapCurrency(): Promise<boolean> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  recordPartnerCurrencyHeld(): Promise<boolean> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  findCapPrograms(): Promise<[]> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  claimHeldMark(): Promise<boolean> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  releaseHeldMark(): Promise<void> {
    return Promise.reject(new Error('not in this stand-in yet'));
  }

  snapshotBaselines(): Record<string, unknown>[] {
    return [...this.baselines];
  }

  reset(): void {
    this.baselines = [];
  }
}

describeAffiliateCataloguePortContract(
  'fake',
  (): AffiliateCatalogueContractHarness => {
    const port = new FakeAffiliateCataloguePort();
    return {
      port: () => port,
      reset: async () => {
        port.reset();
      },
      seedBaseline: async () => undefined,
      seedOffer: async () => undefined,
      offers: async () => [],
      baselines: async () => port.snapshotBaselines(),
      session: async () => {
        throw new Error('no session on fake');
      },
      brokenRead: () =>
        ({
          readFeedBaseline: async () => {
            throw new Error('mongo down');
          },
          recordFeedVerdict: async () => undefined,
          hideProgrammesMissingFromFeed: async () => [],
        }) as unknown as AffiliateCataloguePort,
    };
  },
);
