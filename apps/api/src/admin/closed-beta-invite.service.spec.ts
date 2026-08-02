import { BadRequestException } from '@nestjs/common';
import { ClosedBetaInviteService } from './closed-beta-invite.service';

describe('ClosedBetaInviteService', () => {
  const emailService = {
    sendBetaInvite: jest.fn(),
  };
  const userModel = {
    findOne: jest.fn(),
  };

  let service: ClosedBetaInviteService;

  beforeEach(() => {
    jest.clearAllMocks();
    emailService.sendBetaInvite.mockResolvedValue({
      providerMessageId: 're_test_1',
    });
    userModel.findOne.mockReturnValue({
      lean: () => ({
        exec: async () => null,
      }),
    });
    service = new ClosedBetaInviteService(
      emailService as never,
      userModel as never,
    );
  });

  it('sendInvites > given a recipient with no account > then it sends with after-install userId chip', async () => {
    const result = await service.sendInvites({
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      appVersion: '0.3.1',
      recipients: [{ email: 'tester@example.com', locale: 'en' }],
    });

    expect(emailService.sendBetaInvite).toHaveBeenCalledWith({
      to: 'tester@example.com',
      locale: 'en',
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      userId: 'see Profile after install',
      appVersion: '0.3.1',
    });
    expect(result).toEqual({
      dryRun: false,
      sent: 1,
      failed: 0,
      results: [
        {
          email: 'tester@example.com',
          status: 'sent',
          userId: 'see Profile after install',
          providerMessageId: 're_test_1',
        },
      ],
    });
  });

  it('sendInvites > given an existing user email > then it resolves Mongo user id for the chip', async () => {
    userModel.findOne.mockReturnValue({
      lean: () => ({
        exec: async () => ({
          _id: { toString: () => '695f25dabff67c7fc8e5c748' },
        }),
      }),
    });

    await service.sendInvites({
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      appVersion: '0.3.1',
      recipients: [{ email: 'known@example.com', locale: 'th' }],
    });

    expect(userModel.findOne).toHaveBeenCalled();
    expect(emailService.sendBetaInvite).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'known@example.com',
        locale: 'th',
        userId: '695f25dabff67c7fc8e5c748',
      }),
    );
  });

  it('sendInvites > given dryRun true > then it does not call Resend and reports dry_run', async () => {
    const result = await service.sendInvites({
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      appVersion: '0.3.1',
      dryRun: true,
      recipients: [{ email: 'dry@example.com' }],
    });

    expect(emailService.sendBetaInvite).not.toHaveBeenCalled();
    expect(result.dryRun).toBe(true);
    expect(result.results[0]?.status).toBe('dry_run');
    expect(result.sent).toBe(0);
  });

  it('sendInvites > given a non-https Play URL > then it rejects before sending', async () => {
    await expect(
      service.sendInvites({
        url: 'http://evil.example/join',
        appVersion: '0.3.1',
        recipients: [{ email: 'a@example.com' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(emailService.sendBetaInvite).not.toHaveBeenCalled();
  });

  it('sendInvites > given an empty recipients list > then it rejects', async () => {
    await expect(
      service.sendInvites({
        url: 'https://play.google.com/apps/testing/co.gogocash.app',
        appVersion: '0.3.1',
        recipients: [],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('sendInvites > given an explicit userId > then it prefers that over DB lookup', async () => {
    await service.sendInvites({
      url: 'https://play.google.com/apps/testing/co.gogocash.app',
      appVersion: '0.3.1',
      recipients: [
        {
          email: 'x@example.com',
          userId: 'manual-chip-id',
          locale: 'en',
        },
      ],
    });

    expect(userModel.findOne).not.toHaveBeenCalled();
    expect(emailService.sendBetaInvite).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'manual-chip-id' }),
    );
  });
});
