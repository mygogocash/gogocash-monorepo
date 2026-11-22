import { describeSpendPortContract } from './spend.port.contract';
import { StubSpendPort } from './spend.port.contract.stub';

/**
 * RED anchor (#6404 Part 3). CI runs the green contract on fake + mongo instead.
 * Re-run locally to capture output for the PR body:
 *
 *   npm test -w gogocash-api -- --runTestsByPath src/spend/spend.port.contract.red-run.spec.ts
 */
const describeRed =
  process.env.CAPTURE_SPEND_RED === '1' ? describe : describe.skip;

describeRed(
  'SpendPort contract RED run against throwing stub (#6404 Part 3)',
  () => {
    describeSpendPortContract('throwing stub', () => ({
      port: () => new StubSpendPort(),
      reset: async () => undefined,
      brokenPort: () => new StubSpendPort(),
      storeWallet: async () => undefined,
      storeCategory: async () => undefined,
      storeTx: async () => undefined,
      countWallets: async () => 0,
      countCategories: async () => 0,
      countTxs: async () => 0,
    }));
  },
);
