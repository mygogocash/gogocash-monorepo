import type { AdminGeoScope } from '../scope/admin-geo-scope';

export type AdminAccessRequestStatus = 'pending' | 'approved' | 'rejected';

export type AdminAccessRequestRow = {
  id: string;
  email: string;
  displayName: string | null;
  purpose: string;
  requestedRole: string;
  requestedMarkets: string[];
  status: AdminAccessRequestStatus;
  reviewedById: string | null;
  reviewedByLabel: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
  grantedRole: string | null;
  grantedScopeKind: string | null;
  grantedScopeRegionIds: string[] | null;
  grantedScopeCountryCodes: string[] | null;
  createdAt: Date;
  updatedAt: Date;
};

export type CreatePendingAccessRequestInput = {
  email: string;
  displayName: string | null;
  purpose: string;
  requestedRole: string;
  requestedMarkets: string[];
};

export type ApproveAccessRequestInput = {
  id: string;
  reviewedById: string;
  reviewedByLabel: string;
  reviewNote: string | null;
  grantedRole: string;
  grantedScope: AdminGeoScope;
};

export type RejectAccessRequestInput = {
  id: string;
  reviewedById: string;
  reviewedByLabel: string;
  reviewNote: string | null;
};

export abstract class AdminAccessRequestsPort {
  abstract findLatestByEmail(
    email: string,
  ): Promise<AdminAccessRequestRow | null>;

  abstract findById(id: string): Promise<AdminAccessRequestRow | null>;

  abstract upsertPending(
    input: CreatePendingAccessRequestInput,
  ): Promise<AdminAccessRequestRow>;

  abstract listByStatus(
    status: AdminAccessRequestStatus | 'all',
    limit: number,
  ): Promise<AdminAccessRequestRow[]>;

  abstract markApproved(
    input: ApproveAccessRequestInput,
  ): Promise<AdminAccessRequestRow | null>;

  abstract markRejected(
    input: RejectAccessRequestInput,
  ): Promise<AdminAccessRequestRow | null>;
}
