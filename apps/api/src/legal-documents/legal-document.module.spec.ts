import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { AdminActivityService } from 'src/admin/activity/admin-activity.service';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { TransactionPort } from 'src/data-access/transaction.port';
import { User } from 'src/user/schemas/user.schema';
import { UserReadPort } from 'src/user/user-read.port';

import { LegalDocumentService } from './legal-document.service';
import { LegalDocumentModule } from './legal-document.module';
import {
  LEGAL_DOCUMENTS_PORT_PROVIDER,
  MongoLegalDocumentsAdapter,
} from './legal-documents.mongo.adapter';
import { LegalDocumentsPort } from './legal-documents.port';
import { LegalDocument } from './schemas/legal-document.schema';
import { LegalDocumentRevision } from './schemas/legal-document-revision.schema';
import { TermsAcceptance } from './schemas/terms-acceptance.schema';
import { TermsDecision } from './schemas/terms-decision.schema';

/**
 * #6396 Part 7. The service injects the port, and the adapter injects the
 * two legal models. One distinct stub per model: a token crossed with
 * another fails the test named for that model.
 */
describe('LegalDocumentModule wiring (#6396 Part 7)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, LegalDocumentModule) as unknown[] | undefined) ??
    [];

  it('provides the legal documents port and the transaction port', () => {
    expect(metadata(MODULE_METADATA.PROVIDERS)).toEqual(
      expect.arrayContaining([
        LEGAL_DOCUMENTS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        LegalDocumentService,
      ]),
    );
    expect(LEGAL_DOCUMENTS_PORT_PROVIDER).toEqual({
      provide: LegalDocumentsPort,
      useClass: MongoLegalDocumentsAdapter,
    });
  });

  const documents = () => ({
    find: jest.fn(() => ({
      select: () => ({ lean: async () => [{ slug: 'from-documents' }] }),
      sort: () => ({ lean: async () => [] }),
    })),
  });
  const revisions = () => ({
    find: jest.fn(() => ({
      sort: () => ({ lean: async () => [{ slug: 'from-revisions' }] }),
    })),
    findOne: jest.fn(() => ({
      sort: () => ({ lean: async () => null }),
    })),
  });

  const compile = async (
    docs: ReturnType<typeof documents>,
    revs: ReturnType<typeof revisions>,
  ) =>
    Test.createTestingModule({
      providers: [
        LegalDocumentService,
        LEGAL_DOCUMENTS_PORT_PROVIDER,
        TRANSACTION_PORT_PROVIDER,
        { provide: getModelToken(LegalDocument.name), useValue: docs },
        { provide: getModelToken(LegalDocumentRevision.name), useValue: revs },
        {
          provide: getModelToken(TermsAcceptance.name),
          useValue: { who: 'acceptance' },
        },
        {
          provide: getModelToken(TermsDecision.name),
          useValue: { who: 'decision' },
        },
        { provide: getModelToken(User.name), useValue: { who: 'user' } },
        { provide: getConnectionToken(), useValue: { who: 'connection' } },
        { provide: AdminActivityService, useValue: { who: 'activity' } },
        { provide: UserReadPort, useValue: { who: 'user-read' } },
      ],
    }).compile();

  it('reads active slugs from the document model', async () => {
    const docs = documents();
    const revs = revisions();
    const moduleRef = await compile(docs, revs);
    try {
      expect(moduleRef.get(LegalDocumentsPort)).toBeInstanceOf(
        MongoLegalDocumentsAdapter,
      );
      expect(moduleRef.get(TransactionPort)).toBeDefined();
      const slugs = await moduleRef.get(LegalDocumentService).listPublic();
      expect(docs.find).toHaveBeenCalledWith({ archived_at: null });
      expect(revs.find).not.toHaveBeenCalled();
      expect(slugs.documents).toEqual([]);
    } finally {
      await moduleRef.close();
    }
  });

  it('reads admin revisions from the revision model', async () => {
    const docs = documents();
    const revs = revisions();
    const moduleRef = await compile(docs, revs);
    try {
      const rows = await moduleRef.get(LegalDocumentsPort).listAdminRevisions();
      expect(rows).toEqual([{ slug: 'from-revisions' }]);
      expect(revs.find).toHaveBeenCalledWith();
      expect(docs.find).not.toHaveBeenCalled();
    } finally {
      await moduleRef.close();
    }
  });
});
