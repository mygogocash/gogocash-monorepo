import { Types } from 'mongoose';
import {
  LegalDocumentService,
  legalContentSha256,
} from './legal-document.service';

const markdown =
  '# Terms of Service\n\n**Version:** 2.3\n\n# เงื่อนไขการใช้งาน\n\n**เวอร์ชัน:** 2.3';
const actor = { id: 'admin-1', label: 'Editor' };

function sessionHarness() {
  const session = {
    withTransaction: jest.fn(async (operation: () => Promise<void>) =>
      operation(),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  return {
    session,
    connection: { startSession: jest.fn().mockResolvedValue(session) },
  };
}

describe('legal draft transactional audit', () => {
  it('fails the draft update transaction when its audit append fails', async () => {
    const { session, connection } = sessionHarness();
    const row = {
      _id: new Types.ObjectId(),
      slug: 'terms-of-service',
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
        label_th: 'ข้อกำหนด',
        order: 10,
      },
    };
    const revisionModel = {
      findOneAndUpdate: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue(row),
      }),
    };
    const activity = {
      appendRequired: jest.fn().mockRejectedValue(new Error('audit down')),
    };
    const service = new LegalDocumentService(
      {} as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      connection as never,
      activity as never,
    );

    await expect(
      service.updateDraft(
        row.slug,
        String(row._id),
        { expectedRevision: 0, title: 'Updated Terms' },
        actor,
      ),
    ).rejects.toThrow('audit down');
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('fails the cloned-draft transaction when its audit append fails', async () => {
    const { session, connection } = sessionHarness();
    const source = {
      slug: 'terms-of-service',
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
    const revisionModel = {
      findOne: jest.fn().mockReturnValue({
        sort: jest
          .fn()
          .mockReturnValue({ lean: jest.fn().mockResolvedValue(source) }),
      }),
      create: jest
        .fn()
        .mockResolvedValue([
          { _id: new Types.ObjectId(), toObject: () => ({}) },
        ]),
    };
    const activity = {
      appendRequired: jest.fn().mockRejectedValue(new Error('audit down')),
    };
    const service = new LegalDocumentService(
      documentModel as never,
      revisionModel as never,
      {} as never,
      {} as never,
      {} as never,
      connection as never,
      activity as never,
    );

    await expect(
      service.createNextDraft(
        source.slug,
        { version: '2.3', effectiveAt: '2026-09-01T00:00:00.000Z' },
        actor,
      ),
    ).rejects.toThrow('audit down');
    expect(session.withTransaction).toHaveBeenCalledTimes(1);
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });
});
