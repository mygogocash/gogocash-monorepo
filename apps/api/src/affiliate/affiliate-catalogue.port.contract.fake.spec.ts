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
        }) as AffiliateCataloguePort,
    };
  },
);
