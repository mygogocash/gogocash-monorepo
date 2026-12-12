import { createHash } from 'crypto';
import * as bcrypt from 'bcrypt';
import {
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  emailServiceWithFakeResend,
  settleOnFakeClock,
  tokenInEmail,
} from 'src/email/testing/fake-resend';
import {
  MongoTransactionAdapter,
  mongoSessionOf,
} from 'src/data-access/transaction.mongo.adapter';
import { MongoAdminInviteAdapter } from './admin-invite.mongo.adapter';
import { AdminInviteService } from './admin-invite.service';
import { AdminController } from './admin.controller';
import { ROLE_GRANT_FORBIDDEN_MESSAGE } from './admin-role-grant';
import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';

const actor = {
  id: 'admin-1',
  label: 'owner@gogocash.co',
  role: 'superadmin',
};
// Region and country leads are the Admin tier with a narrower geo scope.
const regionLead = {
  id: 'lead-1',
  label: 'sea-lead@gogocash.co',
  role: 'admin',
};

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function mockQuery<T>(value: T) {
  const exec = jest.fn().mockResolvedValue(value);
  const chain = { exec, collation: jest.fn().mockReturnValue({ exec }) };
  return jest.fn().mockReturnValue(chain);
}

function makeService(over: {
  userAdmin?: Partial<Record<string, jest.Mock>>;
  token?: Partial<Record<string, jest.Mock>>;
  inviteState?: Partial<Record<string, jest.Mock>>;
  sendEmail?: jest.Mock;
  append?: jest.Mock;
  appendRequired?: jest.Mock;
  connection?: Partial<Record<string, jest.Mock>>;
  adminAppUrl?: string | null;
  loginLockout?: { clearAccount: jest.Mock };
  // The live regions a region scope is checked against (#5650).
  adminScope?: { listRegions: jest.Mock };
}) {
  const sendEmail = over.sendEmail ?? jest.fn().mockResolvedValue(undefined);
  const append = over.append ?? jest.fn().mockResolvedValue(undefined);
  const recordedSessions: unknown[] = [];
  const appendRequired =
    over.appendRequired ??
    jest.fn(async (_entry: unknown, tx: unknown) => {
      if (tx && typeof tx === 'object' && 'kind' in tx) {
        recordedSessions.push(mongoSessionOf(tx as never));
      }
    });
  const userAdminModel = {
    findOne: mockQuery(null),
    create: jest.fn().mockResolvedValue({ _id: 'a1' }),
    updateOne: mockQuery({ matchedCount: 1, modifiedCount: 1 }),
    ...over.userAdmin,
  } as unknown as never;
  const tokenModel = {
    deleteMany: mockQuery({}),
    deleteOne: mockQuery({}),
    create: jest.fn().mockResolvedValue({ _id: 't1' }),
    findOne: mockQuery(null),
    findOneAndUpdate: mockQuery(null),
    updateOne: mockQuery({}),
    ...over.token,
  } as unknown as never;
  const inviteStateModel = {
    findOneAndUpdate: mockQuery({
      email: 'new@gogocash.co',
      activeTokenHash: 'previous-active-hash',
    }),
    findOne: mockQuery(null),
    updateOne: mockQuery({ matchedCount: 1 }),
    ...over.inviteState,
  } as unknown as never;
  const config = {
    get: (k: string) =>
      k === 'env.ADMIN_APP_URL'
        ? over.adminAppUrl === undefined
          ? 'https://admin-staging.gogocash.co'
          : over.adminAppUrl
        : undefined,
  } as unknown as never;
  const session = {
    withTransaction: jest.fn(async (operation: () => Promise<void>) =>
      operation(),
    ),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const connection = {
    startSession: jest.fn().mockResolvedValue(session),
    ...over.connection,
  } as unknown as never;
  // #6402 Part 17: the service reads and writes through its port; the real
  // MongoDB adapter over these model stand-ins sends them the same calls.
  const service = new AdminInviteService(
    new MongoAdminInviteAdapter(userAdminModel, tokenModel, inviteStateModel),
    new MongoTransactionAdapter(connection),
    sendEmailService(sendEmail),
    config,
    { append, appendRequiredInTx: appendRequired } as never,
    new BrandedEmailRenderer({
      get: () => 'https://logo.test/gogocash-logo.png',
    } as never),
    over.loginLockout as never,
    over.adminScope as never,
  );
  return {
    service,
    sendEmail,
    userAdminModel,
    tokenModel,
    inviteStateModel,
    append,
    appendRequired,
    connection,
    session,
    recordedSessions,
  };
}

// EmailService stand-in (only sendEmail is used).
const sendEmailService = (sendEmail: jest.Mock) =>
  ({ sendEmail }) as unknown as never;

describe('AdminInviteService', () => {
  describe('invite — role ceiling', () => {
    // POST /admin/invite is open to approvers (geo RBAC lets region leads add
    // staff), so the invited role must be capped at the inviter's own — or an
    // approver mints a superadmin and inherits every money power.
    const approver = {
      id: 'admin-2',
      label: 'lead@gogocash.co',
      role: 'approver',
    };

    it.each(['superadmin', 'super_admin'])(
      'refuses an approver inviting %s, and sends nothing',
      async (role) => {
        const { service, sendEmail, tokenModel } = makeService({});
        await expect(
          service.invite('new@gogocash.co', role, approver),
        ).rejects.toThrow(/higher role/i);
        expect(sendEmail).not.toHaveBeenCalled();
        expect(
          (tokenModel as { create: jest.Mock }).create,
        ).not.toHaveBeenCalled();
      },
    );

    it.each(['approver', 'admin', 'editor', 'viewer'])(
      'lets an approver invite %s (at or below their own tier)',
      async (role) => {
        const { service } = makeService({});
        await expect(
          service.invite('new@gogocash.co', role, approver),
        ).resolves.toMatchObject({ deliveryStatus: 'accepted' });
      },
    );

    it('fails closed when the inviter has no role claim', async () => {
      const { service } = makeService({});
      await expect(
        service.invite('new@gogocash.co', 'editor', {
          id: 'admin-3',
          label: 'legacy@gogocash.co',
        }),
      ).rejects.toThrow(/higher role/i);
    });
  });

  describe('invite', () => {
    it('uses the canonical production admin origin when ADMIN_APP_URL is absent', async () => {
      const { service, sendEmail } = makeService({ adminAppUrl: null });

      await service.invite('new@gogocash.co', 'editor', actor);

      const mail = sendEmail.mock.calls[0][0];
      expect(`${mail.html} ${mail.text}`).toContain(
        'https://admin.gogocash.co/accept-invite?token=',
      );
    });

    it('holds a per-email lease, then atomically promotes the acknowledged token as authoritative', async () => {
      const { service, sendEmail, tokenModel, inviteStateModel } = makeService(
        {},
      );
      const res = await service.invite('New@GoGoCash.co', 'editor', actor);

      const findOneAndUpdate = (
        inviteStateModel as unknown as { findOneAndUpdate: jest.Mock }
      ).findOneAndUpdate;
      expect(findOneAndUpdate).toHaveBeenCalledTimes(2);

      const [acquireFilter, acquireUpdate, acquireOptions] =
        findOneAndUpdate.mock.calls[0];
      expect(acquireFilter).toEqual(
        expect.objectContaining({
          email: 'new@gogocash.co',
          $or: expect.any(Array),
        }),
      );
      expect(acquireUpdate).toEqual(
        expect.objectContaining({
          $set: expect.objectContaining({
            leaseOwner: expect.any(String),
            leaseExpiresAt: expect.any(Date),
          }),
          $setOnInsert: expect.objectContaining({
            email: 'new@gogocash.co',
            activeTokenHash: null,
          }),
        }),
      );
      expect(acquireOptions).toEqual(
        expect.objectContaining({
          returnDocument: 'after',
          upsert: true,
          setDefaultsOnInsert: true,
        }),
      );

      const deleteMany = (tokenModel as unknown as { deleteMany: jest.Mock })
        .deleteMany;
      const created = (tokenModel as unknown as { create: jest.Mock }).create
        .mock.calls[0][0];
      expect(created).toEqual(
        expect.objectContaining({
          email: 'new@gogocash.co',
          purpose: 'invite',
          role: 'editor',
          scope: { kind: 'hq' },
        }),
      );
      const mail = sendEmail.mock.calls[0][0];
      expect(mail.to).toBe('new@gogocash.co');
      expect(`${mail.html} ${mail.text}`).toContain('/accept-invite?token=');
      // #5724 slice 3.1: every send is tagged.
      expect(mail.tags).toEqual({
        event: 'admin.invite',
        category: 'admin_account',
      });
      expect(`${mail.html} ${mail.text}`).toContain('email=new%40gogocash.co');

      const [promoteFilter, promoteUpdate] = findOneAndUpdate.mock.calls[1];
      expect(promoteFilter).toEqual({
        email: 'new@gogocash.co',
        leaseOwner: acquireUpdate.$set.leaseOwner,
      });
      expect(promoteUpdate).toEqual({
        $set: {
          activeTokenHash: created.tokenHash,
          leaseOwner: null,
          leaseExpiresAt: null,
        },
      });
      expect(sendEmail.mock.invocationCallOrder[0]).toBeLessThan(
        findOneAndUpdate.mock.invocationCallOrder[1],
      );
      expect(deleteMany).toHaveBeenCalledWith({
        purpose: 'invite',
        email: 'new@gogocash.co',
        tokenHash: 'previous-active-hash',
      });
      expect(findOneAndUpdate.mock.invocationCallOrder[1]).toBeLessThan(
        deleteMany.mock.invocationCallOrder[0],
      );
      expect(res).toEqual(
        expect.objectContaining({
          message: expect.stringMatching(/accepted for delivery/i),
          deliveryStatus: 'accepted',
        }),
      );
    });

    it('stores an explicit country scope on the invite token', async () => {
      const { service, tokenModel } = makeService({});

      await service.invite('vn-lead@gogocash.co', 'admin', actor, {
        kind: 'country',
        countryCodes: ['VN'],
      });

      expect(
        (tokenModel as unknown as { create: jest.Mock }).create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'vn-lead@gogocash.co',
          role: 'admin',
          scope: { kind: 'country', countryCodes: ['VN'] },
        }),
      );
    });

    const SEA_ACCESS = {
      scope: { kind: 'region' as const, regionIds: ['sea'] },
      countrySet: ['TH', 'VN', 'PH', 'LA'] as const,
    };
    const TH_ACCESS = {
      scope: { kind: 'country' as const, countryCodes: ['TH'] },
      countrySet: ['TH'] as const,
    };

    it('requires an explicit scope from a region lead', async () => {
      const { service } = makeService({});

      await expect(
        service.invite(
          'vn-lead@gogocash.co',
          'admin',
          regionLead,
          undefined,
          SEA_ACCESS,
        ),
      ).rejects.toMatchObject({ message: 'Invite scope is required' });
    });

    it('lets a region lead invite a country user inside the region', async () => {
      const { service, tokenModel } = makeService({});

      await service.invite(
        'vn-lead@gogocash.co',
        'admin',
        regionLead,
        { kind: 'country', countryCodes: ['VN'] },
        SEA_ACCESS,
      );

      expect(
        (tokenModel as unknown as { create: jest.Mock }).create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          scope: { kind: 'country', countryCodes: ['VN'] },
        }),
      );
    });

    it('rejects a country team inviting another admin', async () => {
      const { service } = makeService({});

      await expect(
        service.invite(
          'peer@gogocash.co',
          'editor',
          regionLead,
          { kind: 'country', countryCodes: ['TH'] },
          TH_ACCESS,
        ),
      ).rejects.toMatchObject({
        message: 'Country teams cannot invite admin users.',
      });
    });

    // #5650: `admin_regions` slugs are stored lower case and an invite names a
    // region that exists. An id typed 'SEA' used to be stored on the invite as
    // typed, and the admin who accepted it resolved to no countries.
    describe('region ids (#5650)', () => {
      const regions = [
        { slug: 'mekong', label: 'Mekong', countryCodes: ['VN', 'LA'] },
        {
          slug: 'sea',
          label: 'Southeast Asia',
          countryCodes: ['TH', 'VN', 'PH', 'LA'],
        },
      ];
      const withRegions = () => {
        const listRegions = jest.fn().mockResolvedValue(regions);
        return { listRegions, ...makeService({ adminScope: { listRegions } }) };
      };
      const created = (tokenModel: unknown) =>
        (tokenModel as { create: jest.Mock }).create;

      it('stores a region id in lower case, as the region slug is stored', async () => {
        const { service, tokenModel, sendEmail } = withRegions();

        await service.invite('lead@gogocash.co', 'admin', actor, {
          kind: 'region',
          regionIds: ['SEA', ' Mekong '],
        });

        expect(created(tokenModel)).toHaveBeenCalledWith(
          expect.objectContaining({
            scope: { kind: 'region', regionIds: ['sea', 'mekong'] },
          }),
        );
        expect(sendEmail).toHaveBeenCalledTimes(1);
      });

      it('refuses a region that does not exist with 400, and stores and sends nothing', async () => {
        const { service, tokenModel, inviteStateModel, sendEmail } =
          withRegions();

        const result = service.invite('lead@gogocash.co', 'admin', actor, {
          kind: 'region',
          regionIds: ['sea', 'EU'],
        });

        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        await expect(result).rejects.toThrow(/Unknown region: eu\./);
        expect(created(tokenModel)).not.toHaveBeenCalled();
        expect(
          (inviteStateModel as unknown as { findOneAndUpdate: jest.Mock })
            .findOneAndUpdate,
        ).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      });

      it('refuses every region id when there is no scope service to list the regions: fail closed, nothing stored or sent', async () => {
        const { service, tokenModel, sendEmail } = makeService({});

        await expect(
          service.invite('lead@gogocash.co', 'admin', actor, {
            kind: 'region',
            regionIds: ['sea'],
          }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(created(tokenModel)).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      });

      it('does not let a failed region read through: the error surfaces and nothing is stored or sent', async () => {
        const listRegions = jest
          .fn()
          .mockRejectedValue(new Error('read failed'));
        const { service, tokenModel, sendEmail } = makeService({
          adminScope: { listRegions },
        });

        await expect(
          service.invite('lead@gogocash.co', 'admin', actor, {
            kind: 'region',
            regionIds: ['sea'],
          }),
        ).rejects.toThrow('read failed');
        expect(created(tokenModel)).not.toHaveBeenCalled();
        expect(sendEmail).not.toHaveBeenCalled();
      });

      it('still takes a country scope and an invite with no scope, which name no region', async () => {
        const { service, tokenModel } = withRegions();

        await service.invite('vn@gogocash.co', 'admin', actor, {
          kind: 'country',
          countryCodes: ['vn'],
        });
        await service.invite('hq@gogocash.co', 'admin', actor);

        expect(created(tokenModel)).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({
            scope: { kind: 'country', countryCodes: ['VN'] },
          }),
        );
        expect(created(tokenModel)).toHaveBeenNthCalledWith(
          2,
          expect.objectContaining({ scope: { kind: 'hq' } }),
        );
      });
    });

    it('when two resends overlap > only the lease owner sends and the loser gets actionable 409', async () => {
      const duplicateKey = Object.assign(new Error('duplicate key'), {
        code: 11000,
      });
      let acquireCount = 0;
      const queryChain = <T>(result: Promise<T>) => {
        const exec = jest.fn(() => result);
        return { exec, collation: jest.fn().mockReturnValue({ exec }) };
      };
      const findOneAndUpdate = jest.fn((filter: Record<string, unknown>) => {
        if ('$or' in filter) {
          acquireCount += 1;
          return acquireCount === 1
            ? queryChain(
                Promise.resolve({
                  email: 'new@gogocash.co',
                  activeTokenHash: 'previous-active-hash',
                }),
              )
            : queryChain(Promise.reject(duplicateKey));
        }
        return queryChain(
          Promise.resolve({
            email: 'new@gogocash.co',
            activeTokenHash: 'promoted-hash',
          }),
        );
      });
      let markSendStarted: () => void = () => undefined;
      const sendStarted = new Promise<void>((resolve) => {
        markSendStarted = resolve;
      });
      let acknowledgeSend: () => void = () => undefined;
      const sendAcknowledged = new Promise<void>((resolve) => {
        acknowledgeSend = resolve;
      });
      const sendEmail = jest.fn(async () => {
        markSendStarted();
        await sendAcknowledged;
      });
      const { service, tokenModel } = makeService({
        sendEmail,
        inviteState: {
          findOneAndUpdate,
        },
      });

      const leaseOwnerRequest = service.invite(
        'new@gogocash.co',
        'editor',
        actor,
      );
      await sendStarted;
      const error = await service
        .invite('new@gogocash.co', 'editor', actor)
        .catch((caught: unknown) => caught);

      expect(error).toEqual(
        expect.objectContaining({
          getStatus: expect.any(Function),
          message: expect.stringMatching(/already being sent|try again/i),
        }),
      );
      expect((error as { getStatus: () => number }).getStatus()).toBe(409);
      // #5710 round 2: coded, so the admin error kit reads "still running"
      // with these words, never "Someone changed it since you opened it".
      expect(
        (error as { getResponse: () => unknown }).getResponse(),
      ).toMatchObject({
        code: 'IN_FLIGHT',
        message:
          'An invitation is already being sent for this email. Please wait a moment and try again.',
      });
      expect(
        (tokenModel as unknown as { create: jest.Mock }).create,
      ).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledTimes(1);

      acknowledgeSend();
      await expect(leaseOwnerRequest).resolves.toEqual(
        expect.objectContaining({ deliveryStatus: 'accepted' }),
      );
    });

    it('when delivery fails > deletes only the candidate token and preserves prior valid invites', async () => {
      const deliveryError = new Error('provider unavailable');
      const sendEmail = jest.fn().mockRejectedValue(deliveryError);
      const { service, tokenModel, inviteStateModel } = makeService({
        sendEmail,
      });

      await expect(
        service.invite('new@gogocash.co', 'editor', actor),
      ).rejects.toBe(deliveryError);

      expect(
        (tokenModel as unknown as { deleteOne: jest.Mock }).deleteOne,
      ).toHaveBeenCalledWith({ _id: 't1' });
      expect(
        (tokenModel as unknown as { deleteMany: jest.Mock }).deleteMany,
      ).not.toHaveBeenCalled();
      const findOneAndUpdate = (
        inviteStateModel as unknown as { findOneAndUpdate: jest.Mock }
      ).findOneAndUpdate;
      expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
      const leaseOwner = findOneAndUpdate.mock.calls[0][1].$set.leaseOwner;
      expect(
        (inviteStateModel as unknown as { updateOne: jest.Mock }).updateOne,
      ).toHaveBeenCalledWith(
        { email: 'new@gogocash.co', leaseOwner },
        { $set: { leaseOwner: null, leaseExpiresAt: null } },
      );
    });

    /**
     * #5722 slice 1.3b (#5747 review L3): Resend took the invitation email,
     * but its answer did not come back inside the send's time limit. The new
     * admin most likely has the email, so its link must work: the token is
     * kept and made the one that counts, as when the send is confirmed.
     */
    describe('through the real EmailService and a fake Resend', () => {
      const viaFakeResend = (
        behaviour: Parameters<typeof emailServiceWithFakeResend>[0],
      ) => {
        const { emailService, requests } =
          emailServiceWithFakeResend(behaviour);
        const sendEmail = jest.fn(
          (opts: Parameters<typeof emailService.sendEmail>[0]) =>
            emailService.sendEmail(opts),
        );
        return { sendEmail, requests };
      };

      it('given Resend accepts the email and then times out > then the emailed link is kept and made authoritative, the invite is recorded, and the answer says to check the inbox', async () => {
        const { sendEmail, requests } = viaFakeResend('accepts-then-times-out');
        const { service, tokenModel, inviteStateModel, append } = makeService({
          sendEmail,
        });

        const outcome = await settleOnFakeClock(() =>
          service.invite('new@gogocash.co', 'editor', actor),
        );

        const tokens = tokenModel as unknown as {
          create: jest.Mock;
          deleteOne: jest.Mock;
          deleteMany: jest.Mock;
        };
        expect(requests.length).toBeGreaterThan(0);
        expect(tokens.deleteOne).not.toHaveBeenCalled();
        const created = tokens.create.mock.calls[0][0] as {
          tokenHash: string;
        };
        expect(sha256(tokenInEmail(requests[0]))).toBe(created.tokenHash);
        const findOneAndUpdate = (
          inviteStateModel as unknown as { findOneAndUpdate: jest.Mock }
        ).findOneAndUpdate;
        expect(findOneAndUpdate).toHaveBeenCalledTimes(2);
        expect(findOneAndUpdate.mock.calls[1][1]).toEqual({
          $set: {
            activeTokenHash: created.tokenHash,
            leaseOwner: null,
            leaseExpiresAt: null,
          },
        });
        expect(tokens.deleteMany).toHaveBeenCalledWith({
          purpose: 'invite',
          email: 'new@gogocash.co',
          tokenHash: 'previous-active-hash',
        });
        expect(append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'admin_user.invited',
            metadata: expect.objectContaining({ delivery: 'unconfirmed' }),
          }),
        );
        expect(outcome.error).toBeInstanceOf(ServiceUnavailableException);
        expect((outcome.error as Error).message).toBe(
          'We could not confirm that the invitation email was sent. Ask them to check their inbox and spam folder: if it arrived, the link works for 7 days. If it has not arrived, send the invitation again shortly.',
        );
      });

      it.each([
        ['a 400 refusal', { statusCode: 400, name: 'validation_error' }],
        ['a used-up quota', { statusCode: 429, name: 'daily_quota_exceeded' }],
        ['a missing key', { statusCode: 401, name: 'missing_api_key' }],
      ])(
        'given %s (the email was certainly not sent) > then only the candidate token is deleted, the earlier invite stays, and the answer is the usual 503',
        async (_label, refuses) => {
          const { sendEmail } = viaFakeResend({ refuses });
          const { service, tokenModel, inviteStateModel, append } = makeService(
            { sendEmail },
          );

          const outcome = await settleOnFakeClock(() =>
            service.invite('new@gogocash.co', 'editor', actor),
          );

          const tokens = tokenModel as unknown as {
            deleteOne: jest.Mock;
            deleteMany: jest.Mock;
          };
          expect(tokens.deleteOne).toHaveBeenCalledWith({ _id: 't1' });
          expect(tokens.deleteMany).not.toHaveBeenCalled();
          expect(
            (inviteStateModel as unknown as { findOneAndUpdate: jest.Mock })
              .findOneAndUpdate,
          ).toHaveBeenCalledTimes(1);
          expect(append).not.toHaveBeenCalled();
          expect((outcome.error as Error).message).toBe(
            'Email delivery is temporarily unavailable. Please try again, or contact an administrator if it continues.',
          );
        },
      );
    });

    it('rejects when an admin with that email already exists', async () => {
      const { service } = makeService({
        userAdmin: {
          findOne: mockQuery({ _id: 'x' }),
        },
      });
      await expect(
        service.invite('dupe@gogocash.co', 'viewer', actor),
      ).rejects.toThrow();
    });

    it('records the verified inviter only after successful delivery and promotion', async () => {
      const append = jest.fn().mockResolvedValue(undefined);
      const { service, inviteStateModel } = makeService({ append });

      await service.invite('new@gogocash.co', 'editor', actor);

      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'admin_user.invited',
          summary: expect.not.stringContaining(actor.id),
        }),
      );
      const promote = (
        inviteStateModel as unknown as { findOneAndUpdate: jest.Mock }
      ).findOneAndUpdate;
      expect(promote.mock.invocationCallOrder[1]).toBeLessThan(
        append.mock.invocationCallOrder[0],
      );
    });
  });

  /**
   * #3113 slice C. The invite route admits the Admin tier (@Roles('approver'))
   * so region leads can mint country users, and accept-invite creates the
   * account with whatever role the token carries. Without a ceiling an Admin
   * could invite a new Super Admin and so bypass the Accountant-only approval
   * rule. Drives the REAL controller into the REAL service, so the inviter's
   * database-authoritative role (req.user.role, set by AuthAdminGuard) is what
   * the ceiling sees.
   */
  describe('#3113 role ceiling on POST /admin/invite', () => {
    function inviteAs(
      inviterRole: string | undefined,
      body: { email: string; role: string },
    ) {
      const harness = makeService({});
      const controller = new AdminController(
        {} as never,
        {} as never,
        harness.service,
        {} as never,
        {} as never,
        undefined as never,
        {} as never,
        {} as never,
      );
      const request = {
        user: {
          sub: 'inviter-1',
          email: 'inviter@gogocash.co',
          ...(inviterRole ? { role: inviterRole } : {}),
        },
      };
      return {
        ...harness,
        result: controller.invite(body as never, request as never),
      };
    }

    function expectNothingWritten(harness: ReturnType<typeof inviteAs>) {
      const mock = (model: unknown, method: string) =>
        (model as Record<string, jest.Mock>)[method];
      // Refused before the existing-admin lookup, so an unauthorised grant
      // cannot probe which emails already hold an admin account.
      expect(mock(harness.userAdminModel, 'findOne')).not.toHaveBeenCalled();
      expect(
        mock(harness.inviteStateModel, 'findOneAndUpdate'),
      ).not.toHaveBeenCalled();
      expect(mock(harness.tokenModel, 'create')).not.toHaveBeenCalled();
      expect(harness.sendEmail).not.toHaveBeenCalled();
      expect(harness.append).not.toHaveBeenCalled();
    }

    it.each([
      ['admin', 'superadmin'],
      ['admin', 'super_admin'],
      ['approver', 'superadmin'],
      ['approver', 'super_admin'],
    ])(
      'refuses an Admin-tier inviter (%s) inviting %s with 403 and writes nothing',
      async (inviterRole, role) => {
        const harness = inviteAs(inviterRole, {
          email: 'new-owner@gogocash.co',
          role,
        });

        await expect(harness.result).rejects.toMatchObject({ status: 403 });
        expectNothingWritten(harness);
      },
    );

    it('refuses an Admin-tier inviter giving the Accountant role, even past the DTO allowlist', async () => {
      const harness = inviteAs('admin', {
        email: 'new-accountant@gogocash.co',
        role: 'accountant',
      });

      await expect(harness.result).rejects.toMatchObject({
        status: 403,
        message: ROLE_GRANT_FORBIDDEN_MESSAGE,
      });
      expectNothingWritten(harness);
    });

    it('refuses an inviter granting a role above its own rank', async () => {
      const harness = inviteAs('editor', {
        email: 'new-admin@gogocash.co',
        role: 'admin',
      });

      await expect(harness.result).rejects.toMatchObject({ status: 403 });
      expectNothingWritten(harness);
    });

    it('fails closed when the session carries no role', async () => {
      const harness = inviteAs(undefined, {
        email: 'new@gogocash.co',
        role: 'editor',
      });

      await expect(harness.result).rejects.toMatchObject({ status: 403 });
      expectNothingWritten(harness);
    });

    it.each(['superadmin', 'super_admin'])(
      'lets a Super Admin (%s) invite an Accountant (#4262)',
      async (inviterRole) => {
        const harness = inviteAs(inviterRole, {
          email: 'books@gogocash.co',
          role: 'accountant',
        });

        await expect(harness.result).resolves.toEqual(
          expect.objectContaining({ deliveryStatus: 'accepted' }),
        );
        expect(
          (harness.tokenModel as unknown as { create: jest.Mock }).create,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'books@gogocash.co',
            purpose: 'invite',
            role: 'accountant',
          }),
        );
        expect(harness.sendEmail).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['superadmin', 'super_admin'])(
      'lets a Super Admin (%s) invite another Super Admin and keeps the invite audit',
      async (inviterRole) => {
        const harness = inviteAs(inviterRole, {
          email: 'second-owner@gogocash.co',
          role: 'superadmin',
        });

        await expect(harness.result).resolves.toEqual(
          expect.objectContaining({ deliveryStatus: 'accepted' }),
        );
        expect(
          (harness.tokenModel as unknown as { create: jest.Mock }).create,
        ).toHaveBeenCalledWith(
          expect.objectContaining({
            email: 'second-owner@gogocash.co',
            purpose: 'invite',
            role: 'superadmin',
          }),
        );
        expect(harness.sendEmail).toHaveBeenCalledTimes(1);
        expect(harness.append).toHaveBeenCalledTimes(1);
        expect(harness.append).toHaveBeenCalledWith(
          expect.objectContaining({
            actor_type: 'admin',
            actor_id: 'inviter-1',
            actor_label: 'inviter@gogocash.co',
            action: 'admin_user.invited',
            entity_id: 'second-owner@gogocash.co',
            metadata: expect.objectContaining({
              email: 'second-owner@gogocash.co',
              role: 'superadmin',
            }),
          }),
        );
      },
    );

    it.each(['viewer', 'support', 'editor', 'approver', 'admin'])(
      'still lets an Admin-tier inviter invite %s (at or below its own rank)',
      async (role) => {
        const harness = inviteAs('admin', {
          email: 'country-user@gogocash.co',
          role,
        });

        await expect(harness.result).resolves.toEqual(
          expect.objectContaining({ deliveryStatus: 'accepted' }),
        );
        expect(harness.append).toHaveBeenCalledWith(
          expect.objectContaining({
            action: 'admin_user.invited',
            metadata: expect.objectContaining({ role }),
          }),
        );
      },
    );
  });

  describe('acceptInvite', () => {
    it('creates the admin with the invited role + hashed password and consumes the token', async () => {
      const raw = 'rawtoken123';
      const append = jest.fn().mockResolvedValue(undefined);
      const { service, userAdminModel, tokenModel } = makeService({
        append,
        token: {
          findOne: mockQuery({
            _id: 't1',
            email: 'new@gogocash.co',
            role: 'editor',
          }),
        },
      });

      const res = await service.acceptInvite({
        token: raw,
        email: 'new@gogocash.co',
        password: 'sup3rsecret',
      });

      // looked up by the HASHED token, scoped to invite purpose
      const findArg = (tokenModel as unknown as { findOne: jest.Mock }).findOne
        .mock.calls[0][0];
      expect(findArg).toEqual(
        expect.objectContaining({ tokenHash: sha256(raw), purpose: 'invite' }),
      );

      const created = (userAdminModel as unknown as { create: jest.Mock })
        .create.mock.calls[0][0];
      expect(created.email).toBe('new@gogocash.co');
      expect(created.role).toBe('editor');
      expect(created.username).toBeTruthy();
      expect(await bcrypt.compare('sup3rsecret', created.password)).toBe(true);
      expect(
        (tokenModel as unknown as { updateOne: jest.Mock }).updateOne,
      ).toHaveBeenCalled();
      expect(res).toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
      expect(append).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'a1',
          actor_label: 'new@gogocash.co',
          action: 'admin_user.accepted_invite',
        }),
      );
    });

    it('accepts invites when the submitted email casing differs from the stored token', async () => {
      const raw = 'rawtoken123';
      const { service } = makeService({
        token: {
          findOne: mockQuery({
            _id: 't1',
            email: 'admin.editor@example.com',
            role: 'editor',
          }),
        },
      });

      await expect(
        service.acceptInvite({
          token: raw,
          email: 'Admin.Editor@example.com',
          password: 'sup3rsecret',
        }),
      ).resolves.toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
    });

    it('rejects a stale invite role when authoritative state points at a replacement token', async () => {
      const raw = 'older-super-admin-token';
      const { service, userAdminModel } = makeService({
        token: {
          findOne: mockQuery({
            _id: 'old-token',
            email: 'new@gogocash.co',
            role: 'super_admin',
          }),
        },
        inviteState: {
          findOne: mockQuery({
            email: 'new@gogocash.co',
            activeTokenHash: sha256('newer-viewer-token'),
          }),
        },
      });

      await expect(
        service.acceptInvite({
          token: raw,
          email: 'new@gogocash.co',
          password: 'sup3rsecret',
        }),
      ).rejects.toThrow('Invalid or expired invitation');
      expect(
        (userAdminModel as unknown as { create: jest.Mock }).create,
      ).not.toHaveBeenCalled();
    });

    it('accepts the token selected by authoritative state', async () => {
      const raw = 'current-editor-token';
      const { service } = makeService({
        token: {
          findOne: mockQuery({
            _id: 'current-token',
            email: 'new@gogocash.co',
            role: 'editor',
          }),
        },
        inviteState: {
          findOne: mockQuery({
            email: 'new@gogocash.co',
            activeTokenHash: sha256(raw),
          }),
        },
      });

      await expect(
        service.acceptInvite({
          token: raw,
          email: 'new@gogocash.co',
          password: 'sup3rsecret',
        }),
      ).resolves.toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
    });

    it('rejects an otherwise valid token while authoritative state has not promoted one', async () => {
      const raw = 'unpromoted-editor-token';
      const { service, userAdminModel } = makeService({
        token: {
          findOne: mockQuery({
            _id: 'unpromoted-token',
            email: 'new@gogocash.co',
            role: 'editor',
          }),
        },
        inviteState: {
          findOne: mockQuery({
            email: 'new@gogocash.co',
            activeTokenHash: null,
          }),
        },
      });

      await expect(
        service.acceptInvite({
          token: raw,
          email: 'new@gogocash.co',
          password: 'sup3rsecret',
        }),
      ).rejects.toThrow('Invalid or expired invitation');
      expect(
        (userAdminModel as unknown as { create: jest.Mock }).create,
      ).not.toHaveBeenCalled();
    });

    it('keeps a legacy pending invite usable when no authoritative state exists', async () => {
      const raw = 'legacy-editor-token';
      const { service } = makeService({
        token: {
          findOne: mockQuery({
            _id: 'legacy-token',
            email: 'new@gogocash.co',
            role: 'editor',
          }),
        },
        inviteState: { findOne: mockQuery(null) },
      });

      await expect(
        service.acceptInvite({
          token: raw,
          email: 'new@gogocash.co',
          password: 'sup3rsecret',
        }),
      ).resolves.toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
    });

    it('rejects an invalid/expired invite token', async () => {
      const { service } = makeService({});
      await expect(
        service.acceptInvite({
          token: 'bad',
          email: 'x@y.co',
          password: 'longenough',
        }),
      ).rejects.toThrow();
    });
  });

  describe('forgotPassword', () => {
    it('emails a reset link to an existing admin', async () => {
      const { service, sendEmail, tokenModel } = makeService({
        userAdmin: {
          findOne: mockQuery({
            _id: 'a1',
            email: 'me@gogocash.co',
            session_version: 4,
          }),
        },
      });
      await service.forgotPassword('me@gogocash.co');
      const mail = sendEmail.mock.calls[0][0];
      expect(mail.to).toBe('me@gogocash.co');
      expect(`${mail.html} ${mail.text}`).toContain('/reset-password?token=');
      expect(mail.tags).toEqual({
        event: 'admin.password_reset',
        category: 'admin_account',
      });
      expect(
        (tokenModel as unknown as { create: jest.Mock }).create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          adminId: 'a1',
          sessionVersion: 4,
          email: 'me@gogocash.co',
          purpose: 'reset',
        }),
      );
    });

    it('does NOT email (but still returns generic success) for an unknown email', async () => {
      const { service, sendEmail } = makeService({}); // findOne → null
      const res = await service.forgotPassword('ghost@gogocash.co');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(res).toEqual(
        expect.objectContaining({ message: expect.any(String) }),
      );
    });

    it('returns the same generic success when delivery fails for a registered admin', async () => {
      const { service } = makeService({
        userAdmin: {
          findOne: mockQuery({ _id: 'a1', email: 'me@gogocash.co' }),
        },
        sendEmail: jest.fn().mockRejectedValue(new Error('provider failure')),
      });

      await expect(service.forgotPassword('me@gogocash.co')).resolves.toEqual({
        message: 'If that email is registered, a reset link has been sent.',
      });
    });

    /**
     * #5722 slice 1.3b (#5747 review L3), pinned: the reset link the email
     * probably carried keeps working after a send that timed out, and the
     * answer stays the same for known and unknown mailboxes.
     */
    it('given Resend accepts the email and then times out > then the emailed reset link is kept and the answer is the generic one', async () => {
      const { emailService, requests } = emailServiceWithFakeResend(
        'accepts-then-times-out',
      );
      const { service, tokenModel } = makeService({
        userAdmin: {
          findOne: mockQuery({ _id: 'a1', email: 'me@gogocash.co' }),
        },
        sendEmail: jest.fn(
          (opts: Parameters<typeof emailService.sendEmail>[0]) =>
            emailService.sendEmail(opts),
        ),
      });

      const outcome = await settleOnFakeClock(() =>
        service.forgotPassword('me@gogocash.co'),
      );

      expect(outcome.value).toEqual({
        message: 'If that email is registered, a reset link has been sent.',
      });
      const tokens = tokenModel as unknown as {
        create: jest.Mock;
        deleteOne: jest.Mock;
        deleteMany: jest.Mock;
      };
      expect(sha256(tokenInEmail(requests[0]))).toBe(
        (tokens.create.mock.calls[0][0] as { tokenHash: string }).tokenHash,
      );
      // The only delete is the one before the new token, never after the send.
      expect(tokens.deleteMany).toHaveBeenCalledTimes(1);
      expect(tokens.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        tokens.create.mock.invocationCallOrder[0],
      );
      expect(tokens.deleteOne).not.toHaveBeenCalled();
    });
  });

  describe('resetPassword', () => {
    const resetRecord = {
      _id: 't1',
      email: 'me@gogocash.co',
      adminId: 'a1',
      sessionVersion: 4,
    };

    it('claims the token and updates the bound account generation in one transaction', async () => {
      const raw = 'resetraw';
      const {
        service,
        tokenModel,
        userAdminModel,
        appendRequired,
        session,
        recordedSessions,
      } = makeService({
        token: {
          findOneAndUpdate: mockQuery(resetRecord),
        },
        userAdmin: {
          updateOne: mockQuery({ matchedCount: 1, modifiedCount: 1 }),
        },
      });

      await service.resetPassword({
        token: raw,
        email: 'me@gogocash.co',
        password: 'brandNewPass',
      });

      const tokenClaim = (
        tokenModel as unknown as { findOneAndUpdate: jest.Mock }
      ).findOneAndUpdate.mock.calls[0];
      expect(tokenClaim[0]).toEqual(
        expect.objectContaining({
          tokenHash: sha256(raw),
          purpose: 'reset',
          email: 'me@gogocash.co',
          usedAt: null,
        }),
      );
      expect(tokenClaim[1]).toEqual({
        $set: { usedAt: expect.any(Date) },
      });
      expect(tokenClaim[2]).toEqual(
        expect.objectContaining({ returnDocument: 'after', session }),
      );

      const adminUpdate = (
        userAdminModel as unknown as { updateOne: jest.Mock }
      ).updateOne.mock.calls[0];
      expect(adminUpdate[0]).toEqual({ _id: 'a1', session_version: 4 });
      expect(adminUpdate[1]).toEqual({
        $set: { password: expect.any(String) },
        $inc: { session_version: 1 },
      });
      expect(
        await bcrypt.compare('brandNewPass', adminUpdate[1].$set.password),
      ).toBe(true);
      expect(adminUpdate[2]).toEqual({ session });
      expect(session.withTransaction).toHaveBeenCalledTimes(1);
      expect(session.endSession).toHaveBeenCalledTimes(1);
      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({
          actor_type: 'admin',
          actor_id: 'a1',
          actor_label: 'me@gogocash.co',
          action: 'admin_user.password_reset',
        }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(recordedSessions).toEqual([session]);
    });

    // FE-1: a reset proves the operator owns the mailbox, so it lifts the
    // sign-in backoff instead of leaving them locked out for up to 15 minutes.
    it('clears the sign-in backoff for the account after a successful reset', async () => {
      const loginLockout = {
        clearAccount: jest.fn().mockResolvedValue(undefined),
      };
      const { service } = makeService({
        token: { findOneAndUpdate: mockQuery(resetRecord) },
        userAdmin: {
          updateOne: mockQuery({ matchedCount: 1, modifiedCount: 1 }),
        },
        loginLockout,
      });

      await service.resetPassword({
        token: 'resetraw',
        email: ' Me@GoGoCash.co ',
        password: 'brandNewPass',
      });

      expect(loginLockout.clearAccount).toHaveBeenCalledWith('me@gogocash.co');
    });

    it('does not clear the backoff when the reset link is refused', async () => {
      const loginLockout = {
        clearAccount: jest.fn().mockResolvedValue(undefined),
      };
      const { service } = makeService({
        token: { findOneAndUpdate: mockQuery(null) },
        loginLockout,
      });

      await expect(
        service.resetPassword({
          token: 'stale',
          email: 'me@gogocash.co',
          password: 'brandNewPass',
        }),
      ).rejects.toThrow('Invalid or expired reset link');
      expect(loginLockout.clearAccount).not.toHaveBeenCalled();
    });

    it('still confirms the new password when clearing the backoff fails', async () => {
      const loginLockout = {
        clearAccount: jest.fn().mockRejectedValue(new Error('mongo blip')),
      };
      const { service } = makeService({
        token: { findOneAndUpdate: mockQuery(resetRecord) },
        userAdmin: {
          updateOne: mockQuery({ matchedCount: 1, modifiedCount: 1 }),
        },
        loginLockout,
      });

      await expect(
        service.resetPassword({
          token: 'resetraw',
          email: 'me@gogocash.co',
          password: 'brandNewPass',
        }),
      ).resolves.toEqual({ message: 'Password updated. You can now sign in.' });
    });

    it('allows only one concurrent claimant to change the password', async () => {
      const claim = jest
        .fn()
        .mockImplementationOnce(() => ({
          exec: jest.fn().mockResolvedValue(resetRecord),
        }))
        .mockImplementationOnce(() => ({
          exec: jest.fn().mockResolvedValue(null),
        }));
      const updateOne = mockQuery({ matchedCount: 1, modifiedCount: 1 });
      const { service, userAdminModel } = makeService({
        token: { findOneAndUpdate: claim },
        userAdmin: { updateOne },
      });
      const input = {
        token: 'one-use-token',
        email: 'me@gogocash.co',
        password: 'brandNewPass',
      };

      const attempts = await Promise.allSettled([
        service.resetPassword(input),
        service.resetPassword(input),
      ]);

      expect(
        attempts.filter(({ status }) => status === 'fulfilled'),
      ).toHaveLength(1);
      const rejected = attempts.find(({ status }) => status === 'rejected');
      expect(rejected).toEqual(
        expect.objectContaining({
          status: 'rejected',
          reason: expect.objectContaining({
            message: 'Invalid or expired reset link',
          }),
        }),
      );

      expect(
        (userAdminModel as unknown as { updateOne: jest.Mock }).updateOne,
      ).toHaveBeenCalledTimes(1);
    });

    it('rejects a reset token after the account credential generation changes', async () => {
      const { service, appendRequired } = makeService({
        token: { findOneAndUpdate: mockQuery(resetRecord) },
        userAdmin: {
          updateOne: mockQuery({ matchedCount: 0, modifiedCount: 0 }),
        },
      });

      await expect(
        service.resetPassword({
          token: 'stale-generation-token',
          email: 'me@gogocash.co',
          password: 'brandNewPass',
        }),
      ).rejects.toThrow('Invalid or expired reset link');
      expect(appendRequired).not.toHaveBeenCalled();
    });

    it('aborts reset when its transactional audit event cannot be persisted', async () => {
      const appendRequired = jest
        .fn()
        .mockRejectedValue(new Error('audit unavailable'));
      const { service, session } = makeService({
        token: { findOneAndUpdate: mockQuery(resetRecord) },
        userAdmin: {
          updateOne: mockQuery({ matchedCount: 1, modifiedCount: 1 }),
        },
        appendRequired,
      });

      await expect(
        service.resetPassword({
          token: 'audited-reset-token',
          email: 'me@gogocash.co',
          password: 'brandNewPass',
        }),
      ).rejects.toThrow('audit unavailable');

      expect(appendRequired).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'admin_user.password_reset' }),
        expect.objectContaining({ kind: 'transaction-token' }),
      );
      expect(session.endSession).toHaveBeenCalled();
    });

    it('binds a reset link to the original admin id, not a recreated mailbox', async () => {
      const updateOne = mockQuery({ matchedCount: 0, modifiedCount: 0 });
      const { service, userAdminModel } = makeService({
        token: {
          findOneAndUpdate: mockQuery({
            ...resetRecord,
            adminId: 'deleted-admin-id',
            sessionVersion: 0,
          }),
        },
        userAdmin: { updateOne },
      });

      await expect(
        service.resetPassword({
          token: 'old-account-token',
          email: 'me@gogocash.co',
          password: 'brandNewPass',
        }),
      ).rejects.toThrow('Invalid or expired reset link');
      expect(
        (userAdminModel as unknown as { updateOne: jest.Mock }).updateOne,
      ).toHaveBeenCalledWith(
        {
          _id: 'deleted-admin-id',
          $or: [
            { session_version: 0 },
            { session_version: { $exists: false } },
          ],
        },
        expect.any(Object),
        expect.any(Object),
      );
    });

    it('rejects an invalid/expired reset token', async () => {
      const { service } = makeService({});
      await expect(
        service.resetPassword({
          token: 'bad',
          email: 'x@y.co',
          password: 'longenough',
        }),
      ).rejects.toThrow();
    });
  });
});
