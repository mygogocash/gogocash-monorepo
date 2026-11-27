import { Types } from 'mongoose';
import {
  LegalDocumentService,
  legalContentSha256,
} from './legal-document.service';

jest.mock('src/data-access/transaction.mongo.adapter', () => ({
  ...jest.requireActual('src/data-access/transaction.mongo.adapter'),
  mongoSessionOf: () => ({ id: 'unit-session' }),
}));

const markdown =
  '# Terms of Service\n\n**Version:** 2.3\n\n# Mga Tuntunin ng Serbisyo\n\n**Bersyon:** 2.3';
const actor = { id: 'admin-1', label: 'Editor' };

function runTransactions() {
  const run = jest.fn(
    async (fn: (tx: { kind: 'transaction-token' }) => Promise<unknown>) =>
      fn({ kind: 'transaction-token' }),
  );
  return { run };
}

describe('legal draft transactional audit', () => {
  it('fails the draft update transaction when its audit append fails', async () => {
    const transactions = runTransactions();
    const row = {
      _id: new Types.ObjectId(),
      slug: 'terms-of-service-ph',
      type: 'terms_of_service',
      title: 'Terms',
      version: '2.3',
      effective_at: new Date('2026-09-01T00:00:00.000Z'),
      markdown,
      content_sha256: legalContentSha256(markdown),
      publication_status: 'draft',
      revision: 1,
      navigation: {
        profile: true,
        footer: true,
        label_en: 'Terms',
        label_th: 'Terms',
        order: 10,
      },
    };
    const activity = {
      appendRequired: jest.fn().mockRejectedValue(new Error('audit down')),
    };
    const service = new LegalDocumentService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      activity as never,
      undefined as never,
      { updateDraft: jest.fn(async () => row) } as never,
      transactions as never,
    );

    await expect(
      service.updateDraft(
        row.slug,
        String(row._id),
        { expectedRevision: 0, title: 'Updated Terms' },
        actor,
      ),
    ).rejects.toThrow('audit down');
    expect(transactions.run).toHaveBeenCalledTimes(1);
  });

  it('fails the cloned-draft transaction when its audit append fails', async () => {
    const transactions = runTransactions();
    const source = {
      slug: 'terms-of-service-ph',
      title: 'Terms',
      version: '2.2',
      effective_at: new Date('2026-08-02T00:00:00.000Z'),
      markdown,
      content_sha256: legalContentSha256(markdown),
      navigation: {},
    };
    const documentModel = {
      findOne: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ type: 'terms_of_service' }),
      }),
    };
    const activity = {
      appendRequired: jest.fn().mockRejectedValue(new Error('audit down')),
    };
    const service = new LegalDocumentService(
      documentModel as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      activity as never,
      undefined as never,
      {
        findLatestPublicRevision: jest.fn(async () => source),
        insertRevision: jest.fn(async () => ({
          _id: new Types.ObjectId(),
          toObject: () => ({}),
        })),
      } as never,
      transactions as never,
    );

    await expect(
      service.createNextDraft(
        source.slug,
        { version: '2.3', effectiveAt: '2026-09-01T00:00:00.000Z' },
        actor,
      ),
    ).rejects.toThrow('audit down');
    expect(transactions.run).toHaveBeenCalledTimes(1);
  });
});
