import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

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
      findByIdForUpdate: jest.fn(),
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
      appendRequiredInTx: jest.fn().mockResolvedValue(undefined),
    } as unknown as jest.Mocked<AdminActivityService>;

    const adminScope = {
      listRegions: jest.fn().mockResolvedValue([]),
    } as unknown as AdminScopeService;

    const txToken = {
      kind: 'transaction-token',
    } as unknown as TransactionToken;
    const txPort = {
      run: jest.fn(async <T>(fn: (tx: TransactionToken) => Promise<T>) =>
        fn(txToken),
      ),
    } as unknown as jest.Mocked<TransactionPort>;

    const service = new AdminAccessRequestsService(
      requests,
      accounts,
      adminActivity,
      adminScope,
      txPort,
    );

    return { service, requests, accounts, adminActivity, txPort, txToken };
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

  it('upserts a pending request and records required admin_activity in tx on submit', async () => {
    const { service, requests, adminActivity, txToken } = setup();
    const saved = makeRow();
    requests.upsertPending.mockResolvedValue(saved);

    const out = await service.submit('  New.Teammate@GoGoCash.CO ', {
      displayName: 'New Teammate',
      purpose: 'Manage Thailand offer campaigns and review conversions.',
      requestedRole: 'editor',
      requestedMarkets: ['th', 'MY', 'th'],
    });

    expect(requests.upsertPending).toHaveBeenCalledWith(
      {
        email: 'new.teammate@gogocash.co',
        displayName: 'New Teammate',
        purpose: 'Manage Thailand offer campaigns and review conversions.',
        requestedRole: 'editor',
        requestedMarkets: ['TH', 'MY'],
      },
      txToken,
    );
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'admin_access_request.submitted',
        entity_id: saved.id,
      }),
      txToken,
    );
    expect(out.status).toBe('pending');
  });

  it('approve requires HQ scope, locks row in tx, creates user_admin, marks approved, and logs required activity in tx', async () => {
    const { service, requests, accounts, adminActivity, txToken } = setup();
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
    requests.findByIdForUpdate.mockResolvedValue(pending);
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

    expect(requests.findByIdForUpdate).toHaveBeenCalledWith(
      pending.id,
      txToken,
    );
    expect(accounts.createAdmin).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'new.teammate@gogocash.co',
        username: 'New Teammate',
        role: 'editor',
        scope: { kind: 'country', countryCodes: ['TH'] },
      }),
      txToken,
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
      txToken,
    );
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin_access_request.approved' }),
      txToken,
    );
    expect(res.status).toBe('approved');
  });

  it('approve fails with 409 ADMIN_ACCESS_ALREADY_WHITELISTED if an account exists and never records an unapplied grant', async () => {
    const { service, requests, accounts, adminActivity } = setup();
    requests.findByIdForUpdate.mockResolvedValue(makeRow());
    accounts.findAdminsByEmailIgnoreCase!.mockResolvedValue([
      { _id: '507f1f77bcf86cd799439123', email: 'new.teammate@gogocash.co' },
    ]);

    let caught: unknown;
    try {
      await service.approve(
        '507f1f77bcf86cd799439099',
        { role: 'editor' },
        HQ_ACTOR,
        HQ_ACCESS,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getResponse()).toMatchObject({
      code: 'ADMIN_ACCESS_ALREADY_WHITELISTED',
    });
    expect(accounts.createAdmin).not.toHaveBeenCalled();
    expect(requests.markApproved).not.toHaveBeenCalled();
    expect(adminActivity.appendRequiredInTx).not.toHaveBeenCalled();
  });

  it('approve stops on locked contention and propagates required audit errors', async () => {
    const { service, requests, accounts, adminActivity } = setup();
    requests.findByIdForUpdate.mockResolvedValueOnce(
      makeRow({ status: 'rejected' }),
    );
    await expect(
      service.approve(
        '507f1f77bcf86cd799439099',
        { role: 'editor' },
        HQ_ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(accounts.createAdmin).not.toHaveBeenCalled();

    requests.findByIdForUpdate.mockResolvedValueOnce(makeRow());
    accounts.createAdmin.mockResolvedValueOnce({
      _id: '507f1f77bcf86cd799439123',
      email: 'new.teammate@gogocash.co',
    });
    requests.markApproved.mockResolvedValueOnce(
      makeRow({ status: 'approved' }),
    );
    adminActivity.appendRequiredInTx.mockRejectedValueOnce(
      new Error('audit tx write failed'),
    );
    await expect(
      service.approve(
        '507f1f77bcf86cd799439099',
        { role: 'editor' },
        HQ_ACTOR,
        HQ_ACCESS,
      ),
    ).rejects.toThrow('audit tx write failed');
  });

  it('reject throws 404 when missing, 409 when already reviewed, propagates audit failure, and marks rejected in tx', async () => {
    const { service, requests, adminActivity, txToken } = setup();
    requests.findByIdForUpdate.mockResolvedValueOnce(null);
    await expect(
      service.reject('missing-id', {}, HQ_ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(NotFoundException);

    requests.findByIdForUpdate.mockResolvedValueOnce(
      makeRow({ status: 'approved' }),
    );
    await expect(
      service.reject('reviewed-id', {}, HQ_ACTOR, HQ_ACCESS),
    ).rejects.toBeInstanceOf(ConflictException);

    const pending = makeRow();
    requests.findByIdForUpdate.mockResolvedValueOnce(pending);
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
    expect(requests.findByIdForUpdate).toHaveBeenLastCalledWith(
      pending.id,
      txToken,
    );
    expect(requests.markRejected).toHaveBeenCalledWith(
      expect.objectContaining({ id: pending.id }),
      txToken,
    );
    expect(out.status).toBe('rejected');
    expect(out.reviewNote).toBe('Use shared support account instead.');
    expect(adminActivity.appendRequiredInTx).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'admin_access_request.rejected' }),
      txToken,
    );

    requests.findByIdForUpdate.mockResolvedValueOnce(pending);
    requests.markRejected.mockResolvedValueOnce(
      makeRow({ status: 'rejected' }),
    );
    adminActivity.appendRequiredInTx.mockRejectedValueOnce(
      new Error('reject audit failed'),
    );
    await expect(
      service.reject(pending.id, {}, HQ_ACTOR, HQ_ACCESS),
    ).rejects.toThrow('reject audit failed');
  });
});
