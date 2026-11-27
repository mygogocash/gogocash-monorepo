import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { LegalDocumentsFakeStore } from './testing/fake-legal-documents-store';
import { describeLegalDocumentsPortContract } from './legal-documents.port.contract';

function isDuplicate(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 11000;
}

describeLegalDocumentsPortContract('fake store', () => {
  const store = new LegalDocumentsFakeStore();
  const broken = new LegalDocumentsFakeStore(true);
  let documents: Array<Record<string, unknown>> = [];
  let revisions: Array<Record<string, unknown>> = [];
  return {
    port: () => store,
    brokenPort: () => broken,
    reset: async () => {
      store.documents = [];
      store.revisions = [];
      documents = store.documents;
      revisions = store.revisions;
    },
    seedDocument: async (doc) => {
      store.documents.push({ ...doc });
    },
    seedRevision: async (doc) => {
      store.revisions.push({ ...doc });
    },
    storedDocuments: async () => store.documents.map((row) => ({ ...row })),
    storedRevisions: async () => store.revisions.map((row) => ({ ...row })),
    run: async <T>(fn: (tx: TransactionToken) => Promise<T>): Promise<T> => {
      const savedDocuments = documents.map((row) => ({ ...row }));
      const savedRevisions = revisions.map((row) => ({ ...row }));
      try {
        return await fn({ kind: 'transaction-token' });
      } catch (error) {
        store.documents = savedDocuments;
        store.revisions = savedRevisions;
        documents = store.documents;
        revisions = store.revisions;
        if (isDuplicate(error)) {
          throw new DuplicateKeyError(undefined, { cause: error });
        }
        throw error;
      }
    },
  };
});
