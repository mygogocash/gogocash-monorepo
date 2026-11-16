import { Types } from 'mongoose';
import type { UserReadPort } from 'src/user/user-read.port';
import { LegalDocumentService } from './legal-document.service';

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
  const service = new LegalDocumentService(
    {} as never,
    {} as never,
    acceptanceModel as never,
    decisionModel as never,
    userModel as never,
    { startSession: jest.fn().mockResolvedValue(session) } as never,
    {} as never,
    { existsById } as unknown as UserReadPort,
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
  return { acceptanceModel, decisionModel, existsById, service, session };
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
