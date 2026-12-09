import 'reflect-metadata';
import {
  MODULE_METADATA,
  SELF_DECLARED_DEPS_METADATA,
} from '@nestjs/common/constants';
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
 * #6396 Parts 7 and 8. The service injects the port, and the adapter injects
 * the two legal models plus the User, TermsAcceptance and TermsDecision
 * models it writes for the Terms decisions. One distinct stub per model: a
 * token crossed with another fails the test named for that model.
 */
describe('LegalDocumentModule wiring (#6396 Parts 7 and 8)', () => {
  const metadata = (key: string): unknown[] =>
    (Reflect.getMetadata(key, LegalDocumentModule) as unknown[] | undefined) ??
    [];

  it('provides the legal documents port and the transaction port', () => {
    const providers = metadata(MODULE_METADATA.PROVIDERS);
    expect(providers).toEqual(
      expect.arrayContaining([
        MongoLegalDocumentsAdapter,
        expect.objectContaining({ provide: LegalDocumentsPort }),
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

  const terms = () => ({
    user: {
      who: 'user',
      findByIdAndUpdate: jest.fn(async () => ({ who: 'updated member' })),
    },
    acceptance: { who: 'acceptance', updateOne: jest.fn(async () => ({})) },
    decision: { who: 'decision', create: jest.fn(async () => []) },
  });
  const session = {
    withTransaction: async (work: () => Promise<void>) => work(),
    endSession: async () => undefined,
  };

  const compile = async (
    docs: ReturnType<typeof documents>,
    revs: ReturnType<typeof revisions>,
    models: ReturnType<typeof terms> = terms(),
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
          useValue: models.acceptance,
        },
        {
          provide: getModelToken(TermsDecision.name),
          useValue: models.decision,
        },
        { provide: getModelToken(User.name), useValue: models.user },
        {
          provide: getConnectionToken(),
          useValue: { who: 'connection', startSession: async () => session },
        },
        { provide: AdminActivityService, useValue: { who: 'activity' } },
        { provide: UserReadPort, useValue: { who: 'user-read' } },
      ],
    }).compile();

  it('builds the adapter from the five model tokens, one per parameter (#6396 Part 8)', () => {
    const declared = (
      (Reflect.getMetadata(
        SELF_DECLARED_DEPS_METADATA,
        MongoLegalDocumentsAdapter,
      ) ?? []) as Array<{ index: number; param: unknown }>
    )
      .map((entry) => [entry.index, entry.param])
      .sort(([a], [b]) => (a as number) - (b as number));
    expect(declared).toEqual([
      [0, getModelToken(LegalDocument.name)],
      [1, getModelToken(LegalDocumentRevision.name)],
      [2, getModelToken(User.name)],
      [3, getModelToken(TermsAcceptance.name)],
      [4, getModelToken(TermsDecision.name)],
    ]);
  });

  it('writes the member, the acceptance and the decision through their own models (#6396 Part 8)', async () => {
    const models = terms();
    const moduleRef = await compile(documents(), revisions(), models);
    try {
      const port = moduleRef.get(LegalDocumentsPort);
      const member = '507f1f77bcf86cd799439011';
      const at = new Date('2026-11-29T05:00:00.000Z');
      const version = { version: '9.9', content_sha256: '1'.repeat(64) };
      await moduleRef.get(TransactionPort).run(async (tx) => {
        await expect(
          port.markMemberTermsAccepted(
            member,
            { ...version, accepted_at: at },
            tx,
          ),
        ).resolves.toBe(true);
        await port.recordTermsAcceptance(
          {
            user_id: member,
            ...version,
            accepted_at: at,
            source: 'reauthenticated_acceptance',
          },
          tx,
        );
        await port.appendTermsDecision(
          {
            user_id: member,
            ...version,
            decision: 'accepted',
            decided_at: at,
            source: 'reauthentication_notice',
          },
          tx,
        );
      });
      expect(models.user.findByIdAndUpdate).toHaveBeenCalledTimes(1);
      expect(models.acceptance.updateOne).toHaveBeenCalledTimes(1);
      expect(models.decision.create).toHaveBeenCalledTimes(1);
    } finally {
      await moduleRef.close();
    }
  });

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
