import { MongoPointLedgerReadAdapter } from './point-ledger-read.mongo.adapter';
import {
  describePointLedgerReadPortContract,
  SLOW_MS_PER_ROW,
  SLOW_POINT_ROWS,
} from './point-ledger-read.port.contract';
import { fakePointLedgerReadStore } from './testing/point-ledger-read.fake';

describe('Point ledger reads on in-memory collections', () => {
  const clean = fakePointLedgerReadStore();
  const broken = fakePointLedgerReadStore({ broken: true });
  const slow = fakePointLedgerReadStore({ msPerPointRow: SLOW_MS_PER_ROW });

  beforeAll(async () => slow.seed({ points: SLOW_POINT_ROWS }));

  afterAll(async () => {
    await clean.close();
    await broken.close();
    await slow.close();
  });

  const adapter = (store: typeof clean) =>
    new MongoPointLedgerReadAdapter(
      store.models.user,
      store.models.point,
      store.models.conversion,
      store.models.referralPayout,
      store.models.quest,
    );
  describePointLedgerReadPortContract('fake', () => ({
    reset: () => clean.reset(),
    seed: (rows) => clean.seed(rows),
    port: () => adapter(clean),
    brokenPort: () => adapter(broken),
    slowPort: () => adapter(slow),
  }));
});
