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
    verdict: { hide: boolean; feedCount: number },
    now: Date,
  ): Promise<void> {
    if (!verdict.hide) return;
    this.baselines = [
      { _id: source, last_good_count: verdict.feedCount, last_good_at: now },
    ];
  }

  async hideProgrammesMissingFromFeed(): Promise<[]> {
    return [];
  }
}

describeAffiliateCataloguePortContract('fake', (): AffiliateCatalogueContractHarness => ({
  port: () => new FakeAffiliateCataloguePort(),
  reset: async () => undefined,
  seedBaseline: async () => undefined,
  seedOffer: async () => undefined,
  offers: async () => [],
  baselines: async () => [],
  session: async () => {
    throw new Error('no session on fake');
  },
  brokenRead: () => ({
    readFeedBaseline: async () => {
      throw new Error('mongo down');
    },
    recordFeedVerdict: async () => undefined,
    hideProgrammesMissingFromFeed: async () => [],
  } as AffiliateCataloguePort),
}));