import {
  FakeAwardStore,
  FakeAwardTransactions,
  FakeQuestTaskAwards,
} from './quest-task-awards.fake';
import {
  describeQuestTaskAwardsPortContract,
  type AwardTable,
  type QuestTaskAwardsContractHarness,
} from './quest-task-awards.port.contract';

describeQuestTaskAwardsPortContract('fake', () => {
  const store = new FakeAwardStore();
  const harness: QuestTaskAwardsContractHarness = {
    port: () => new FakeQuestTaskAwards(store),
    transactions: () => new FakeAwardTransactions(store),
    reset: async () => {
      store.reset();
    },
    seed: async (table: AwardTable, row) => {
      store.seed(table, row);
    },
    stored: async (table: AwardTable) => store.rows(table),
    brokenPort: () => new FakeQuestTaskAwards(store, true),
    refuse: async (table, run) => {
      store.refused = table;
      try {
        await run();
      } finally {
        store.refused = null;
      }
    },
  };
  return harness;
});
