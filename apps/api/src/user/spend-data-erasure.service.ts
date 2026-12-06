import { Injectable, Logger, Optional } from '@nestjs/common';
import type { Types } from 'mongoose';

import { SaltEdgeCustomerClient } from './salt-edge-customer.client';
import { SpendDataErasurePort } from './spend-data-erasure.port';

/**
 * Account erasure of a member's GoGoSpend data (#6834 step 2).
 *
 * The Spend routes, the import worker and the bank link are gone, but the
 * five Spend collections stay until the founder decides what happens to the
 * data. While a member's rows exist, deleting their account must still erase
 * them, and revoke the Salt Edge customer a bank link left behind. This is
 * the purge the Spend import service ran (#2232), moved next to account
 * deletion with only the Salt Edge call it needs. The same reads and writes,
 * in the same order, with the same error handling; the one difference is
 * that the bank-connection model is required here, where it was optional
 * there (the module graph always supplied it). The five Spend collections
 * are read and written through `SpendDataErasurePort` (#6404 Part 7).
 * `UserService.purgeDueAccountDeletions` calls it for every due account and
 * retries the account next run if it throws.
 */
@Injectable()
export class SpendDataErasureService {
  private readonly logger = new Logger(SpendDataErasureService.name);
  private readonly saltEdge: SaltEdgeCustomerClient;

  constructor(
    private readonly port: SpendDataErasurePort,
    @Optional() saltEdge?: SaltEdgeCustomerClient,
  ) {
    this.saltEdge = saltEdge ?? new SaltEdgeCustomerClient();
  }

  /**
   * Erase every Salt Edge customer this member holds before the local rows go.
   *
   * Order matters and is the whole point: `saltedge_customer_id` lives ONLY on
   * the `spend_bank_connections` row, so deleting locally first would strand
   * the aggregator's copy with no id left to erase it by: an unreachable
   * PDPA s.33 orphan.
   *
   * A remote failure does not abort the purge. The member's right to erasure
   * of our own copy is not contingent on Salt Edge being reachable, and this
   * runs inside the account-deletion sweep, where throwing would block every
   * other member queued behind them. The orphan is logged at `error` with its
   * customer id so it can be retried by hand; `deleteCustomer` is idempotent,
   * so a retry after a partial run is safe.
   */
  private async revokeSaltEdgeCustomers(userId: Types.ObjectId): Promise<void> {
    if (!this.saltEdge.isConfigured()) return;
    const rows = await this.port.findSaltEdgeCustomerRefs(userId);
    const customerIds = [
      ...new Set(
        rows
          .map(
            (row) =>
              (row as { saltedge_customer_id?: string }).saltedge_customer_id,
          )
          .filter((id): id is string => Boolean(id?.trim())),
      ),
    ];
    for (const customerId of customerIds) {
      try {
        await this.saltEdge.deleteCustomer(customerId);
      } catch (error) {
        this.logger.error(
          `Salt Edge erasure failed for customer ${customerId} (user ${userId.toHexString()}); local rows still purged, retry by hand: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  async purgeForUser(userId: Types.ObjectId): Promise<void> {
    await this.revokeSaltEdgeCustomers(userId);
    await this.port.failInFlightImportJobs(userId, new Date());
    await this.port.deleteAllForMember(userId);
  }
}
