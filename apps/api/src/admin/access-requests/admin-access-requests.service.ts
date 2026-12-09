import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';

import type { AdminActor } from '../activity/admin-activity.actor';
import { AdminActivityService } from '../activity/admin-activity.service';
import { assertCanGrantAdminRole } from '../admin-role-grant';
import {
  TransactionPort,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import {
  HQ_SCOPE,
  requireInviteAdminGeoScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { AdminScopeService } from '../scope/admin-scope.service';
import { assertGlobalSettingWrite } from '../scope/global-setting-write';
import {
  AdminAccountsPort,
  type AdminAccountRow,
} from '../user-admin/admin-accounts.port';
import {
  AdminAccessRequestsPort,
  type AdminAccessRequestRow,
  type AdminAccessRequestStatus,
} from './admin-access-requests.port';
import type {
  ApproveAccessRequestDto,
  RejectAccessRequestDto,
  SubmitAccessRequestDto,
} from './admin-access-requests.dto';

export type PublicAccessRequestSummary = {
  id: string;
  email: string;
  displayName: string | null;
  purpose: string;
  requestedRole: string;
  requestedMarkets: string[];
  status: AdminAccessRequestStatus;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AdminAccessRequestView = PublicAccessRequestSummary & {
  reviewedByLabel: string | null;
  grantedRole: string | null;
  grantedScopeKind: string | null;
};

function toPublicSummary(
  row: AdminAccessRequestRow,
): PublicAccessRequestSummary {
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    purpose: row.purpose,
    requestedRole: row.requestedRole,
    requestedMarkets: row.requestedMarkets,
    status: row.status,
    reviewNote: row.reviewNote,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAdminView(row: AdminAccessRequestRow): AdminAccessRequestView {
  return {
    ...toPublicSummary(row),
    reviewedByLabel: row.reviewedByLabel,
    grantedRole: row.grantedRole,
    grantedScopeKind: row.grantedScopeKind,
  };
}

function deriveUsername(email: string, displayName: string | null): string {
  const fromName = displayName?.trim();
  if (fromName && fromName.length >= 2) {
    return fromName.slice(0, 80);
  }
  const local = email.split('@')[0]?.trim() || 'admin';
  return local.slice(0, 80);
}

@Injectable()
export class AdminAccessRequestsService {
  constructor(
    private readonly requests: AdminAccessRequestsPort,
    private readonly accounts: AdminAccountsPort,
    private readonly adminActivity: AdminActivityService,
    @Optional() private readonly adminScope?: AdminScopeService,
    @Optional() private readonly txPort?: TransactionPort,
  ) {}

  private runInTx<T>(
    fn: (tx: TransactionToken | null) => Promise<T>,
  ): Promise<T> {
    return this.txPort ? this.txPort.run((tx) => fn(tx)) : fn(null);
  }

  private async findExistingAdminsByEmail(
    normalizedEmail: string,
    tx?: TransactionToken | null,
  ): Promise<AdminAccountRow[]> {
    if (this.accounts.findAdminsByEmailIgnoreCase) {
      return this.accounts.findAdminsByEmailIgnoreCase(normalizedEmail, tx);
    }
    const exact = await this.accounts.findAdminByEmail(normalizedEmail);
    return exact ? [exact] : [];
  }

  async getMine(email: string): Promise<{
    email: string;
    whitelisted: boolean;
    request: PublicAccessRequestSummary | null;
  }> {
    const normalized = String(email).trim().toLowerCase();
    const existing = await this.findExistingAdminsByEmail(normalized);
    if (existing.length > 0) {
      return { email: normalized, whitelisted: true, request: null };
    }
    const latest = await this.requests.findLatestByEmail(normalized);
    return {
      email: normalized,
      whitelisted: false,
      request: latest ? toPublicSummary(latest) : null,
    };
  }

  async submit(
    email: string,
    dto: Pick<
      SubmitAccessRequestDto,
      'purpose' | 'displayName' | 'requestedRole' | 'requestedMarkets'
    >,
  ): Promise<PublicAccessRequestSummary> {
    const normalized = String(email).trim().toLowerCase();
    const existing = await this.findExistingAdminsByEmail(normalized);
    if (existing.length > 0) {
      throw new ConflictException({
        code: 'ADMIN_ACCESS_ALREADY_WHITELISTED',
        message: 'Your Google account already has GoGoCash Admin access.',
      });
    }

    const purpose = String(dto.purpose ?? '').trim();
    if (purpose.length < 10 || purpose.length > 1000) {
      throw new BadRequestException(
        'Please explain your purpose in 10 to 1000 characters.',
      );
    }

    const displayName = dto.displayName?.trim() || null;
    const requestedRole = dto.requestedRole?.trim() || 'viewer';
    const requestedMarkets = Array.isArray(dto.requestedMarkets)
      ? Array.from(
          new Set(
            dto.requestedMarkets
              .map((item) => String(item).trim().toUpperCase())
              .filter(Boolean),
          ),
        ).slice(0, 10)
      : [];

    const saved = await this.runInTx(async (tx) => {
      const row = await this.requests.upsertPending(
        {
          email: normalized,
          displayName,
          purpose,
          requestedRole,
          requestedMarkets,
        },
        tx,
      );

      await this.adminActivity.appendRequiredInTx(
        {
          actor_type: 'system',
          actor_id: normalized,
          actor_label: normalized,
          action: 'admin_access_request.submitted',
          entity_type: 'admin_access_request',
          entity_id: row.id,
          summary: `Admin access request submitted by ${normalized}`,
          metadata: {
            email: normalized,
            requested_role: requestedRole,
            requested_markets: requestedMarkets,
          },
        },
        tx,
      );

      return row;
    });

    return toPublicSummary(saved);
  }

  async list(
    status: AdminAccessRequestStatus | 'all' = 'pending',
    limit = 50,
  ): Promise<{ items: AdminAccessRequestView[] }> {
    const rows = await this.requests.listByStatus(status, limit);
    return { items: rows.map(toAdminView) };
  }

  async approve(
    id: string,
    dto: ApproveAccessRequestDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<AdminAccessRequestView> {
    assertGlobalSettingWrite(access);
    assertCanGrantAdminRole(actor.role, dto.role);

    const regions = await this.adminScope?.listRegions();
    const resolvedScope =
      dto.scope === undefined
        ? HQ_SCOPE
        : requireInviteAdminGeoScope(dto.scope, regions);

    const reviewNote = dto.note?.trim() || null;
    const unusablePasswordHash = await bcrypt.hash(
      randomBytes(32).toString('hex'),
      10,
    );

    const updated = await this.runInTx(async (tx) => {
      const request = await this.requests.findByIdForUpdate(id, tx);
      if (!request) {
        throw new NotFoundException('Access request not found.');
      }
      if (request.status !== 'pending') {
        throw new ConflictException(
          'This access request has already been reviewed.',
        );
      }

      const normalizedEmail = request.email.trim().toLowerCase();
      const existingAdmins = await this.findExistingAdminsByEmail(
        normalizedEmail,
        tx,
      );
      if (existingAdmins.length > 0) {
        throw new ConflictException({
          code: 'ADMIN_ACCESS_ALREADY_WHITELISTED',
          message:
            'This email already has an admin account. Manage its role from Admin users.',
        });
      }

      const created = await this.accounts.createAdmin(
        {
          email: normalizedEmail,
          username: deriveUsername(normalizedEmail, request.displayName),
          password: unusablePasswordHash,
          role: dto.role,
          scope: resolvedScope,
        },
        tx,
      );
      const createdAdminId = String(created._id);

      const approved = await this.requests.markApproved(
        {
          id: request.id,
          reviewedById: actor.id,
          reviewedByLabel: actor.label,
          reviewNote,
          grantedRole: dto.role,
          grantedScope: resolvedScope,
        },
        tx,
      );
      if (!approved) {
        throw new ConflictException(
          'This access request has already been reviewed.',
        );
      }

      await this.adminActivity.appendRequiredInTx(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'admin_access_request.approved',
          entity_type: 'admin_access_request',
          entity_id: approved.id,
          summary: `Approved admin access for ${normalizedEmail} (${dto.role})`,
          metadata: {
            email: normalizedEmail,
            granted_role: dto.role,
            granted_scope_kind: resolvedScope.kind,
            created_admin_id: createdAdminId,
          },
        },
        tx,
      );

      return approved;
    });

    return toAdminView(updated);
  }

  async reject(
    id: string,
    dto: RejectAccessRequestDto,
    actor: AdminActor,
    access: AdminGeoAccess,
  ): Promise<AdminAccessRequestView> {
    assertGlobalSettingWrite(access);

    const reviewNote = dto.note?.trim() || null;
    const updated = await this.runInTx(async (tx) => {
      const request = await this.requests.findByIdForUpdate(id, tx);
      if (!request) {
        throw new NotFoundException('Access request not found.');
      }
      if (request.status !== 'pending') {
        throw new ConflictException(
          'This access request has already been reviewed.',
        );
      }

      const rejected = await this.requests.markRejected(
        {
          id: request.id,
          reviewedById: actor.id,
          reviewedByLabel: actor.label,
          reviewNote,
        },
        tx,
      );
      if (!rejected) {
        throw new ConflictException(
          'This access request has already been reviewed.',
        );
      }

      await this.adminActivity.appendRequiredInTx(
        {
          actor_type: 'admin',
          actor_id: actor.id,
          actor_label: actor.label,
          action: 'admin_access_request.rejected',
          entity_type: 'admin_access_request',
          entity_id: rejected.id,
          summary: `Rejected admin access request for ${request.email}`,
          metadata: {
            email: request.email,
          },
        },
        tx,
      );

      return rejected;
    });

    return toAdminView(updated);
  }
}
