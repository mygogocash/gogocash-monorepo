import { Types } from 'mongoose';

import { PdpaConsentService } from './pdpa-consent.service';
import type { RecordConsentDto } from './dto/record-consent.dto';

// prod-readiness F13: consent must be persisted server-side (the app banner
// previously POSTed to a non-existent route and swallowed the 404).
describe('PdpaConsentService.recordConsent', () => {
  const dto: RecordConsentDto = {
    consentId: 'install-abc',
    method: 'IN_APP_ONBOARDING',
    purposes: [
      { purposeCode: 'CASHBACK_TRACKING', granted: true, consentText: 'x' },
      { purposeCode: 'ANALYTICS_TRACKING', granted: false, consentText: 'y' },
    ],
    locale: 'en',
  };

  const build = () => {
    const created = { _id: new Types.ObjectId() };
    const exec = jest.fn();
    const lean = jest.fn(() => ({ exec }));
    const sort = jest.fn(() => ({ lean }));
    const consentModel = {
      create: jest.fn().mockResolvedValue(created),
      findOne: jest.fn(() => ({ sort })),
    };
    const service = new PdpaConsentService(consentModel as never);
    return { service, consentModel, created, exec, sort };
  };

  it('persists an anonymous consent record keyed by consentId', async () => {
    const { service, consentModel, created } = build();

    const result = await service.recordConsent(dto);

    expect(consentModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        consentId: 'install-abc',
        method: 'IN_APP_ONBOARDING',
        purposes: dto.purposes,
        locale: 'en',
        userId: undefined,
      }),
    );
    expect(result).toEqual({ recorded: true, id: created._id.toString() });
  });

  it('links a userId when a valid one is supplied', async () => {
    const { service, consentModel } = build();
    const userId = new Types.ObjectId().toHexString();

    await service.recordConsent(dto, userId);

    const arg = consentModel.create.mock.calls[0][0];
    expect(arg.userId).toBeInstanceOf(Types.ObjectId);
    expect(String(arg.userId)).toBe(userId);
  });

  it('ignores an invalid userId (records anonymously)', async () => {
    const { service, consentModel } = build();

    await service.recordConsent(dto, 'not-an-objectid');

    expect(consentModel.create.mock.calls[0][0].userId).toBeUndefined();
  });

  it('returns true only when the latest install record grants the requested purpose', async () => {
    const { service, consentModel, exec, sort } = build();
    exec.mockResolvedValue({
      purposes: [
        { purposeCode: 'MARKETING_ANALYTICS', granted: true },
        { purposeCode: 'ANALYTICS_TRACKING', granted: true },
      ],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'MARKETING_ANALYTICS',
      }),
    ).resolves.toBe(true);

    expect(consentModel.findOne).toHaveBeenCalledWith(
      {
        consentId: 'install-abc',
        'purposes.purposeCode': 'MARKETING_ANALYTICS',
      },
      { purposes: 1 },
    );
    expect(sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
  });

  it('returns false when the purpose is absent or denied', async () => {
    const { service, exec } = build();
    exec.mockResolvedValue({
      purposes: [{ purposeCode: 'MARKETING_ANALYTICS', granted: false }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'install-abc',
        purposeCode: 'MARKETING_ANALYTICS',
      }),
    ).resolves.toBe(false);
  });

  it('falls back to a valid user id when no install record exists', async () => {
    const { service, consentModel, exec } = build();
    const userId = new Types.ObjectId().toHexString();
    exec.mockResolvedValueOnce(null).mockResolvedValueOnce({
      purposes: [{ purposeCode: 'MARKETING_ANALYTICS', granted: true }],
    });

    await expect(
      service.hasGrantedPurpose({
        consentId: 'unknown-install',
        purposeCode: 'MARKETING_ANALYTICS',
        userId,
      }),
    ).resolves.toBe(true);

    expect(consentModel.findOne).toHaveBeenCalledTimes(2);
    expect(consentModel.findOne).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        'purposes.purposeCode': 'MARKETING_ANALYTICS',
        userId: expect.any(Types.ObjectId),
      }),
      { purposes: 1 },
    );
  });
});
