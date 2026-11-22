import { SpendPort } from './spend.port';

const STUB = 'SpendPort stub has no adapter';

/**
 * Throwing stand-in used for the RED contract run before `MongoSpendAdapter`
 * lands (#6404 Part 3).
 */
export class StubSpendPort extends SpendPort {
  findTxForMember(): Promise<never> {
    throw new Error(STUB);
  }
  listTxsInMonth(): Promise<never> {
    throw new Error(STUB);
  }
  listAllTxsForMember(): Promise<never> {
    throw new Error(STUB);
  }
  listTxsInMonthPage(): Promise<never> {
    throw new Error(STUB);
  }
  findImportedDupCandidates(): Promise<never> {
    throw new Error(STUB);
  }
  createTx(): Promise<never> {
    throw new Error(STUB);
  }
  findTxByFingerprint(): Promise<never> {
    throw new Error(STUB);
  }
  updateTxFields(): Promise<never> {
    throw new Error(STUB);
  }
  deleteTxForMember(): Promise<never> {
    throw new Error(STUB);
  }
  listCategoriesNewestFirst(): Promise<never> {
    throw new Error(STUB);
  }
  findCategoriesByIds(): Promise<never> {
    throw new Error(STUB);
  }
  findWalletsByIds(): Promise<never> {
    throw new Error(STUB);
  }
  upsertWalletOnAdd(): Promise<never> {
    throw new Error(STUB);
  }
  upsertCategoryForTx(): Promise<never> {
    throw new Error(STUB);
  }
  upsertCategoryManage(): Promise<never> {
    throw new Error(STUB);
  }
}
