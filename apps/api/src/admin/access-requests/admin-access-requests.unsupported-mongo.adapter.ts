import { Injectable, ServiceUnavailableException } from '@nestjs/common';

import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  AdminAccessRequestsPort,
  type AdminAccessRequestRow,
  type AdminAccessRequestStatus,
  type ApproveAccessRequestInput,
  type CreatePendingAccessRequestInput,
  type RejectAccessRequestInput,
} from './admin-access-requests.port';

function unavailable(): never {
  throw new ServiceUnavailableException(
    'Admin access requests require PostgreSQL storage.',
  );
}

/**
 * Placeholder adapter for DATA_STORE=mongo boots/inventories without adding
 * new Mongoose collections or call sites to a retired Mongo store.
 */
@Injectable()
export class UnsupportedMongoAdminAccessRequestsAdapter extends AdminAccessRequestsPort {
  async findLatestByEmail(): Promise<AdminAccessRequestRow | null> {
    unavailable();
  }

  async findById(): Promise<AdminAccessRequestRow | null> {
    unavailable();
  }

  async findByIdForUpdate(
    _id: string,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    unavailable();
  }

  async upsertPending(
    _input: CreatePendingAccessRequestInput,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow> {
    unavailable();
  }

  async listByStatus(
    _status: AdminAccessRequestStatus | 'all',
    _limit: number,
  ): Promise<AdminAccessRequestRow[]> {
    unavailable();
  }

  async markApproved(
    _input: ApproveAccessRequestInput,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    unavailable();
  }

  async markRejected(
    _input: RejectAccessRequestInput,
    _tx?: TransactionToken | null,
  ): Promise<AdminAccessRequestRow | null> {
    unavailable();
  }
}
