import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { LegalDocumentsFakeStore } from './testing/fake-legal-documents-store';
import { describeLegalDocumentsPortContract } from './legal-documents.port.contract';

function isDuplicate(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 11000;
}

type Row = Record<string, unknown>;
const SNAPSHOT_TABLES = [
  'documents',
  'revisions',
  'members',
  'acceptances',
] as const;

describeLegalDocumentsPortContract('fake store', () => {
  const store = new LegalDocumentsFakeStore();
  const broken = new LegalDocumentsFakeStore(true);
  const copy = (table: (typeof SNAPSHOT_TABLES)[number] | 'decisions'): Row[] =>
    store[table].map((row) => ({ ...row }));
  return {
    port: () => store,
    brokenPort: () => broken,
    reset: async () => {
      for (const table of SNAPSHOT_TABLES) store[table] = [];
      store.decisions = [];
      store.acceptanceTimeFence = false;
      store.decisionTimeFence = false;
    },
    seedDocument: async (doc) => {
      store.documents.push({ ...doc });
    },
    seedRevision: async (doc) => {
      store.revisions.push({ ...doc });
    },
    seedMember: async (doc) => {
      store.members.push({ ...doc });
    },
    seedAcceptance: async (doc) => {
      store.acceptances.push({ ...doc });
    },
    seedDecision: async (doc) => {
      store.decisions.push({ ...doc });
    },
    storedDocuments: async () => copy('documents'),
    storedRevisions: async () => copy('revisions'),
    storedMembers: async () => copy('members'),
    storedAcceptances: async () => copy('acceptances'),
    storedDecisions: async () => copy('decisions'),
    addAcceptanceTimeFence: async () => {
      store.acceptanceTimeFence = true;
    },
    addDecisionTimeFence: async () => {
      store.decisionTimeFence = true;
    },
    run: async <T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> => {
      const saved = SNAPSHOT_TABLES.map(
        (table) => [table, copy(table)] as const,
      );
      const token: TransactionToken = { kind: 'transaction-token' };
      const pending: Row[] = [];
      store.pendingDecisions.set(token, pending);
      try {
        const result = await fn(token);
        // fn swallowed a duplicate: the run still fails, as on MongoDB.
        const poisoned = store.poisoned.get(token);
        if (poisoned) throw poisoned;
        store.decisions.push(...pending);
        return result;
      } catch (error) {
        for (const [table, rows] of saved) store[table] = rows;
        if (isDuplicate(error)) {
          throw new DuplicateKeyError(undefined, { cause: error });
        }
        throw error;
      } finally {
        store.pendingDecisions.delete(token);
      }
    },
  };
});
