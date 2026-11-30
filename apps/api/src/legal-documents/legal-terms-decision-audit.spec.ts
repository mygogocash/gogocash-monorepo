import { Types } from 'mongoose';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { UserReadPort } from 'src/user/user-read.port';
import { LegalDocumentService } from './legal-document.service';
import { MongoLegalDocumentsAdapter } from './legal-documents.mongo.adapter';

const userId = '507f1f77bcf86cd799439011';
const current = {
  version: '2.2',
  contentSha256:
    '9b59603a1ff3551c7f5d599176f21fc7812552b1d9693c91e8b4df9475387454',
  effectiveAt: '2026-08-01T17:00:00.000Z',
};

function serviceHarness() {
  const session = {
    withTransaction: jest.fn(async (operation: () => Promise<void>) =>
      operation(),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const acceptanceModel = { updateOne: jest.fn().mockResolvedValue({}) };
  const decisionModel = { create: jest.fn().mockResolvedValue([]) };
  const existsById = jest.fn().mockResolvedValue(true);
  const userModel = {
    findByIdAndUpdate: jest.fn().mockResolvedValue({ _id: userId }),
  };
  // The stand-ins sit behind the real adapter and transaction port (#6396
  // Part 8), so the calls asserted below are the ones the adapter sends.
  const service = new LegalDocumentService(
    {} as never,
    { existsById } as unknown as UserReadPort,
    new MongoLegalDocumentsAdapter(
      {} as never,
      {} as never,
      userModel as never,
      acceptanceModel as never,
      decisionModel as never,
    ),
    new MongoTransactionAdapter({
      startSession: jest.fn().mockResolvedValue(session),
    } as never),
  );
  jest.spyOn(service, 'currentTermsTarget').mockResolvedValue(current);
  jest.spyOn(service, 'acceptanceStatus').mockResolvedValue({
    required: false,
    grandfathered: false,
    current,
    accepted: {
      version: current.version,
      contentSha256: current.contentSha256,
      acceptedAt: '2026-08-03T00:00:00.000Z',
    },
  });
  return {
    acceptanceModel,
    decisionModel,
    existsById,
    service,
    session,
    userModel,
  };
}

describe('Terms decision audit timeline', () => {
  it('appends every acceptance while retaining idempotent acceptance evidence', async () => {
    const { acceptanceModel, decisionModel, service, session } =
      serviceHarness();

    await service.acceptTerms(userId, current);
    await service.acceptTerms(userId, current);

    expect(acceptanceModel.updateOne).toHaveBeenCalledTimes(2);
    expect(decisionModel.create).toHaveBeenCalledTimes(2);
    expect(decisionModel.create).toHaveBeenLastCalledWith(
      [
        expect.objectContaining({
          user_id: new Types.ObjectId(userId),
          version: current.version,
          content_sha256: current.contentSha256,
          decision: 'accepted',
          decided_at: expect.any(Date),
          source: 'reauthentication_notice',
        }),
      ],
      { session },
    );
  });

  it('sends the member update and the acceptance upsert of before the move, in the run session, at one instant (#6396 Part 8)', async () => {
    const { acceptanceModel, decisionModel, service, session, userModel } =
      serviceHarness();

    const at = new Date('2026-11-29T05:00:00.000Z');
    jest.useFakeTimers({ now: at });
    try {
      userModel.findByIdAndUpdate.mockImplementationOnce(async () => {
        jest.setSystemTime(at.getTime() + 1);
        return { _id: userId };
      });
      await service.acceptTerms(userId, current);
    } finally {
      jest.useRealTimers();
    }

    expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
      userId,
      {
        $set: {
          terms_version_accepted: current.version,
          terms_content_sha256_accepted: current.contentSha256,
          terms_accepted_at: at,
        },
      },
      { returnDocument: 'after', session, runValidators: true },
    );
    expect(acceptanceModel.updateOne).toHaveBeenCalledWith(
      {
        user_id: new Types.ObjectId(userId),
        version: current.version,
        content_sha256: current.contentSha256,
      },
      {
        $setOnInsert: {
          accepted_at: at,
          source: 'reauthenticated_acceptance',
        },
      },
      { upsert: true, session },
    );
    expect(decisionModel.create.mock.calls[0][0][0].decided_at).toEqual(at);
  });

  it('refuses a missing member before any acceptance evidence or decision is written (#6396 Part 8)', async () => {
    const { acceptanceModel, decisionModel, service, session, userModel } =
      serviceHarness();
    userModel.findByIdAndUpdate.mockResolvedValueOnce(null);

    await expect(service.acceptTerms(userId, current)).rejects.toMatchObject({
      status: 404,
    });
    expect(userModel.findByIdAndUpdate).toHaveBeenCalledTimes(1);
    expect(acceptanceModel.updateOne).not.toHaveBeenCalled();
    expect(decisionModel.create).not.toHaveBeenCalled();
    expect(session.endSession).toHaveBeenCalledTimes(1);
  });

  it('appends every Not now decision without creating acceptance evidence', async () => {
    const { acceptanceModel, decisionModel, existsById, service } =
      serviceHarness();

    await service.declineTerms(userId, current);
    await service.declineTerms(userId, current);

    expect(existsById).toHaveBeenCalledWith(userId);
    expect(acceptanceModel.updateOne).not.toHaveBeenCalled();
    expect(decisionModel.create).toHaveBeenCalledTimes(2);
    expect(decisionModel.create).toHaveBeenLastCalledWith([
      expect.objectContaining({
        user_id: new Types.ObjectId(userId),
        version: current.version,
        content_sha256: current.contentSha256,
        decision: 'not_now',
        decided_at: expect.any(Date),
        source: 'reauthentication_notice',
      }),
    ]);
  });

  it('rejects a stale decline without writing a misleading decision', async () => {
    const { decisionModel, service } = serviceHarness();

    await expect(
      service.declineTerms(userId, {
        version: '2.1',
        contentSha256: 'a'.repeat(64),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(decisionModel.create).not.toHaveBeenCalled();
  });
});
