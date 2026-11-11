import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  QuestOutbox,
  QuestOutboxDocument,
} from 'src/quest-task-engine/schemas/quest-outbox.schema';

import { isPartnerEnabled } from './partner-kill-switch';
import {
  buildPartnerActionOutboxDoc,
  partnerActionLegacySourceEventIdRegex,
  partnerActionSourceEventId,
} from './partner-outbox-emit';
import { PARTNER_ACTION_SOURCE_TYPE } from './partner-program.contract';
import { PartnerRegistryService } from './partner-registry.service';
import { evaluatePartnerIngestStatus } from './partner-status-gate';
import {
  PartnerEventReceipt,
  PartnerEventReceiptDocument,
} from './schemas/partner-event-receipt.schema';

/**
 * Re-attribution + promotion of quarantined partner receipts (#1060 Phase 6/8).
 *
 * When a partner posts an event for an `external_user_id` that isn't linked
 * yet, ingest parks a receipt with `outcome=quarantined` and
 * `quarantine_reason=PARTNER_IDENTITY_UNLINKED`. Later, when
 * `UserIdentityService.link()` mints the identity row, THIS service:
 *
 * 1. Finds every matching quarantine receipt still waiting on that identity
 * 2. Emits the LIVE QuestOutbox award (same shape as ingest accept)
 * 3. Atomically flips the receipt to `outcome=accepted` with `user_id` set
 *
 * Without step 2–3, partner retries hit `(partner_key, event_id)` uniqueness
 * and return `duplicate` forever — permanent no-credit for events that
 * arrived before the user linked.
 *
 * Notes:
 *
 * - Calls are best-effort. A re-attribution failure MUST NOT fail the
 *   underlying `link()`: the identity link is a stronger money-path
 *   invariant than a delayed reward.
 * - Kill-switch / PartnerApp.status brake / missing-action / disabled-action
 *   cases stamp `user_id` but leave the receipt quarantined so ops can
 *   replay once the brake clears — they must not mint. Status must be
 *   re-checked here: ingest already gated the original post, but an
 *   operator can suspend/draft/demote the partner while the receipt waits.
 * - Sandbox receipts flip to accepted with no outbox (matches ingest).
 */
@Injectable()
export class PartnerIdentityReattributionService {
  private readonly logger = new Logger(
    PartnerIdentityReattributionService.name,
  );

  constructor(
    @InjectModel(PartnerEventReceipt.name)
    private readonly receiptModel: Model<PartnerEventReceiptDocument>,
    private readonly registry: PartnerRegistryService,
    @Optional()
    @InjectModel(QuestOutbox.name)
    private readonly outboxModel: Model<QuestOutboxDocument> | null = null,
  ) {}

  /**
   * Promote every quarantined receipt waiting on
   * `(provider, external_user_id)` for `userId`.
   *
   * Returns the number of receipts successfully accepted (or sandbox-
   * accepted). Zero is a valid, common result.
   */
  async reattributeQuarantined(input: {
    userId: Types.ObjectId | string;
    provider: string;
    externalUserId: string;
  }): Promise<number> {
    const provider = String(input.provider ?? '').trim();
    const external = String(input.externalUserId ?? '').trim();
    if (!provider || !external || !input.userId) return 0;

    const userId =
      input.userId instanceof Types.ObjectId
        ? input.userId
        : new Types.ObjectId(String(input.userId));

    try {
      const pending = await this.receiptModel
        .find({
          identity_provider: provider,
          external_user_id: external,
          outcome: 'quarantined',
          quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
          user_id: null,
        })
        .lean();

      let promoted = 0;
      for (const receipt of pending) {
        const ok = await this.promoteIdentityQuarantineReceipt({
          receipt: receipt as PartnerEventReceiptDocument & {
            _id: Types.ObjectId;
          },
          userId,
        });
        if (ok) promoted += 1;
      }
      if (promoted > 0) {
        this.logger.log(
          `Promoted ${promoted} partner receipt(s) for provider=${provider} external=${external}`,
        );
      }
      return promoted;
    } catch (error) {
      // Best-effort: swallow so a link() call is never blocked by this scan.
      this.logger.warn(
        `Re-attribution failed for provider=${provider} external=${external}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 0;
    }
  }

  /**
   * Promote one identity-quarantine receipt. Also used by ingest when a
   * partner retries an event that was parked before the user linked.
   *
   * Returns true when the receipt flipped to `accepted`.
   */
  async promoteIdentityQuarantineReceipt(input: {
    receipt: {
      _id: Types.ObjectId;
      partner_key: string;
      credential_env: 'live' | 'sandbox';
      event_id: string;
      action_key: string;
      occurred_at?: Date | null;
      amount_minor?: number | null;
      tx_hash?: string | null;
      log_index?: number | null;
      chain_id?: number | null;
      config_revision: number;
    };
    userId: Types.ObjectId;
  }): Promise<boolean> {
    const { receipt, userId } = input;
    const partnerKey = String(receipt.partner_key ?? '')
      .trim()
      .toLowerCase();

    // Operator money brake — same gate as live ingest. A receipt may sit in
    // PARTNER_IDENTITY_UNLINKED for a long time; status can change to
    // suspended/draft/sandbox before the user finally links.
    const partnerConfig = await this.registry.getByKey(partnerKey);
    const statusGate = evaluatePartnerIngestStatus(
      partnerConfig?.status,
      receipt.credential_env,
    );
    if (statusGate.allowed === false) {
      await this.stampUserIdOnly(receipt._id, userId);
      return false;
    }

    if (receipt.credential_env === 'live') {
      if (!isPartnerEnabled(partnerKey)) {
        await this.stampUserIdOnly(receipt._id, userId);
        return false;
      }
      if (!this.outboxModel) {
        this.logger.warn(
          `QuestOutbox unbound; leaving receipt ${String(receipt._id)} quarantined after identity link`,
        );
        await this.stampUserIdOnly(receipt._id, userId);
        return false;
      }

      const action = (partnerConfig?.actions ?? []).find(
        (candidate) => candidate.action_key === receipt.action_key,
      );
      if (!action || !action.enabled) {
        await this.stampUserIdOnly(receipt._id, userId);
        return false;
      }

      // Outbox first (idempotent on source_event_id), then flip the receipt.
      // Matching ingest accept order: award side before durable "accepted".
      const eventId = String(receipt.event_id ?? '').trim();
      if (await this.hasPartnerOutboxForEvent(partnerKey, eventId)) {
        // Stable or legacy `:vN` row already covers the award.
      } else {
        try {
          await this.outboxModel.create(
            buildPartnerActionOutboxDoc({
              partnerKey,
              action,
              eventId,
              userId,
              configRevision: receipt.config_revision,
              occurredAt: receipt.occurred_at,
              amountMinor: receipt.amount_minor,
              txHash: receipt.tx_hash,
              logIndex: receipt.log_index,
              chainId: receipt.chain_id,
            }),
          );
        } catch (error) {
          if ((error as { code?: number })?.code !== 11000) {
            throw error;
          }
          // Duplicate outbox — award side already covered; continue to accept.
        }
      }
    }

    const updated = await this.receiptModel.findOneAndUpdate(
      {
        _id: receipt._id,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      {
        $set: {
          user_id: userId,
          outcome: 'accepted',
          quarantine_reason: null,
        },
      },
      { returnDocument: 'after' },
    );
    return updated != null;
  }

  private async stampUserIdOnly(
    receiptId: Types.ObjectId,
    userId: Types.ObjectId,
  ): Promise<void> {
    await this.receiptModel.updateOne(
      {
        _id: receiptId,
        outcome: 'quarantined',
        quarantine_reason: 'PARTNER_IDENTITY_UNLINKED',
        user_id: null,
      },
      { $set: { user_id: userId } },
    );
  }

  private async hasPartnerOutboxForEvent(
    partnerKey: string,
    eventId: string,
  ): Promise<boolean> {
    if (!this.outboxModel || !partnerKey || !eventId) return false;
    const stableId = partnerActionSourceEventId(partnerKey, eventId);
    const exact = await this.outboxModel
      .findOne({
        source_type: PARTNER_ACTION_SOURCE_TYPE,
        source_event_id: stableId,
      })
      .select('_id')
      .lean();
    if (exact) return true;
    const legacy = await this.outboxModel
      .findOne({
        source_type: PARTNER_ACTION_SOURCE_TYPE,
        source_event_id: mongoose.trusted({
          $regex: partnerActionLegacySourceEventIdRegex(partnerKey, eventId),
        }),
      })
      .select('_id')
      .lean();
    return legacy != null;
  }
}
