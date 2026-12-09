import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type { AdminActivityService } from '../activity/admin-activity.service';
import type { AdminActor } from '../activity/admin-activity.actor';
import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import type { AdminScopeService } from '../scope/admin-scope.service';
import type { AdminAccountsPort } from '../user-admin/admin-accounts.port';
import type {
  AdminAccessRequestRow,
  AdminAccessRequestsPort,
} from './admin-access-requests.port';
import { AdminAccessRequestsService } from './admin-access-requests.service';

const HQ_ACTOR: AdminActor = {
  id: '507f1f77bcf86cd799439011',
  label: 'fronk.kunanon@gogocash.co',
  role: 'superadmin',
};

function makeRow(
  overrides: Partial<AdminAccessRequestRow> = {},
): AdminAccessRequestRow {
  const now = new Date('2026-12-09T06:00:00.000Z');
  return {
    id: '507f1f77bcf86cd799439099',
    email: 'new.teammate@gogocash.co',
    displayName: 'New Teammate',
    purpose: 'Manage Thailand offer campaigns and review conversions.',
    requestedRole: 'editor',
    requestedMarkets: ['TH'],
    status: 'pending',
    reviewedById: null,
    reviewedByLabel: null,
    reviewedAt: null,
    reviewNote: null,
    grantedRole: null,
    grantedScopeKind: null,
    grantedScopeRegionIds: null,
    grantedScopeCountryCodes: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('AdminAccessRequestsService', () => {
  function setup() {
    const requests = {
      findLatestByEmail: jest.fn(),
      findById: jest.fn(),
      upsertPending: jest.fn(),
      listByStatus: jest.fn(),
      markApproved: jest.fn(),
      markRejected: jest.fn(),
    } as unknown as jest.Mocked<AdminAccessRequestsPort>;

    const accounts = {
      findAdminsByEmailIgnoreCase: jest.fn().mockResolvedValue([]),
      findAdminByEmail: jest.fn().mockResolvedValue(null),
      createAdmin: jest.fn(),
    } as unknown as jest.Mocked<AdminAccountsPort>;

    const adminActivity = {
      append: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AdminActivityService>;

    const adminScope = {
      listRegions: jest.fn().mockResolvedValue([]),
    } as unknown as AdminScopeService;

    const service = new AdminAccessRequestsService(
      requests,
      accounts,
      adminActivity,
      adminScope,
    );

    return { service, requests, accounts, adminActivity };
  }

  it('returns whitelisted=true and hides requests if user_admins already contains the email', async () => {
    const { service, accounts, requests } = setup();
    accounts.findAdminsByEmailIgnoreCase!.mockResolvedValue([
      { _id: '507f1f77bcf86cd799439011', email: 'Fronk.Kunanon@gogocash.co' },
    ]);

    await expect(service.getMine('fronk.kunanon@gogocash.co')).resolves.toEqual(
      {
        email: 'fronk.kunanon@gogocash.co',
        whitelisted: true,
        request: null,
      },
    );
    expect(requests.findLatestByEmail).not.toHaveBeenCalled();
  });

  it('rejects submit with 409 ADMIN_ACCESS_ALREADY_WHITELISTED for existing admins', async () => {
    const { service, accounts, requests } = setup();
    accounts.findAdminsByEmailIgnoreCase!.mockResolvedValue([
      { _id: '507f1f77bcf86cd799439011', email: 'ops@gogocash.co' },
    ]);

    let caught: unknown;
    try {
      await service.submit('OPS@gogocash.co', {
        purpose: 'Review Thailand offers daily.',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getResponse()).toMatchObject({
      code: 'ADMIN_ACCESS_ALREADY_WHITELISTED',
    });
    expect(requests.upsertPending).not.toHaveBeenCalled();
  });

  it('upserts a pending request and records admin_activity on submit', async () => {
    const { service, requests, adminActivity } = setup();
    const saved = makeRow();
    requests.upsertPending.mockResolvedValue(saved);

    const out = await service.submit('  New.Teammate@GoGoCash.CO ', {
      displayName: 'New Teammate',
      purpose: 'Manage Thailand offer campaigns and review conversions.',
      requestedRole: 'editor',
      requestedMarkets: ['th', 'MY', 'th'],
    });

    expect(requests.upsertPending).toHaveBeenCalledWith({
      email: 'new.teammate@gogocash.co',
      displayName: 'New Teammate',
      purpose: 'Manage Thailand offer campaigns and review conversions.',
      requestedRole: 'editor',
      requestedMarkets: ['TH', 'MY'],
    });
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_access_request.submitted',
        entity_id: saved.id,
      }),
    );
    expect(out.status).toBe('pending');
  });

  it('approve requires HQ scope, creates user_admin with hashed random password, marks approved, and logs activity', async () => {
    const { service, requests, accounts, adminActivity } = setup();
    const pending = makeRow();
    const approved = makeRow({
      status: 'approved',
      reviewedById: HQ_ACTOR.id,
      reviewedByLabel: HQ_ACTOR.label,
      reviewedAt: new Date('2026-12-09T07:00:00.000Z'),
      grantedRole: 'editor',
      grantedScopeKind: 'country',
      grantedScopeCountryCodes: ['TH'],
    });
    requests.findById.mockResolvedValue(pending);
    accounts.createAdmin.mockResolvedValue({
      _id: '507f1f77bcf86cd799439123',
      email: pending.email,
      username: 'New Teammate',
      role: 'editor',
    });
    requests.markApproved.mockResolvedValue(approved);

    const countryScoped: AdminGeoAccess = {
      scope: { kind: 'country', countryCodes: ['TH'] },
      countrySet: ['TH'],
    };
    await expect(
      service.approve(
        pending.id,
        { role: 'editor', scope: { kind: 'country', countryCodes: ['TH'] } },
        HQ_ACTOR,
        countryScoped,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const res = await service.approve(
      pending.id,
      {
        role: 'editor',
        scope: { kind: 'country', countryCodes: ['th'] },
        note: 'Approved for TH ops',
      },
      HQ_ACTOR,
      HQ_ACCESS,
    );

    expect(accounts.createAdmin).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'new.teammate@gogocash.co',
        username: 'New Teammate',
        role: 'editor',
        scope: { kind: 'country', countryCodes: ['TH'] },
      }),
    );
    const createdPassword = accounts.createAdmin.mock.calls[0][0] as {
      password?: string;
    };
    expect(createdPassword.password).toMatch(/^\$2[aby]\$/);
    expect(requests.markApproved).toHaveBeenCalledWith(
      expect.objectContaining({
        id: pending.id,
        grantedRole: 'editor',
        reviewNote: 'Approved for TH ops',
      }),
    );
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin_access_request.approved' }),
    );
    expect(res.status).toBe('approved');
  });

  it('reject throws 404 when missing, 409 when already reviewed, and marks rejected with note', async () => {
    const { service, requests, adminActivity } = setup();
    requests.findById.mockResolvedValueOnce(null);
    await expect(
      service.reject('missing-id', {}, HQ_ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);

    requests.findById.mockResolvedValueOnce(makeRow({ status: 'approved' }));
    await expect(
      service.reject('reviewed-id', {}, HQ_ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ConflictException);

    const pending = makeRow();
    requests.findById.mockResolvedValueOnce(pending);
    requests.markRejected.mockResolvedValueOnce(
      makeRow({
        status: 'rejected',
        reviewNote: 'Use shared support account instead.',
      }),
    );
    const out = await service.reject(
      pending.id,
      { note: 'Use shared support account instead.' },
      HQ_ACTOR,
      HQ_ACCESS,
    );
    expect(out.status).toBe('rejected');
    expect(out.reviewNote).toBe('Use shared support account instead.');
    expect(adminActivity.append).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin_access_request.rejected' }),
    );
  });
});
