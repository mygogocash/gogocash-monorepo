import { Injectable, NotFoundException } from '@nestjs/common';

import { requireObjectId } from 'src/common/mongo-query';
import { ReferralProgrammeService } from 'src/point/referral-programme.service';
import {
  HQ_ACCESS,
  assertInScope,
  marketCodesOf,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import {
  applyAttributionRepair,
  hashRepairRecord,
  previewAttributionRepair,
  repairQueuesJoinPoints,
  undoAttributionRepair,
  type RepairActor,
  type RepairContext,
  type RepairRecord,
} from './referral-attribution-repair';
import { ReferralAttributionRepairPort } from './referral-attribution-repair.port';

/** A stored inviter that can be looked up by id; anything else stays unnamed. */
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * The inviter repair service (#2608). Storage and scope queries live behind
 * {@link ReferralAttributionRepairPort}; every rule lives in
 * `referral-attribution-repair.ts`.
 */
@Injectable()
export class ReferralAttributionRepairService {
  constructor(
    private readonly repairs: ReferralAttributionRepairPort,
    private readonly referralProgramme: ReferralProgrammeService,
  ) {}

  private async context(): Promise<RepairContext> {
    const reward = await this.referralProgramme.rewardSettings();
    return {
      store: this.repairs.store(),
      now: () => new Date(),
      maxConversions: reward.inviter_max_conversions,
      // Read per request (#2608 D17 brake).
      queueJoinPoints: repairQueuesJoinPoints(),
    };
  }

  /** The friend must be inside the operator's markets before anything else. */
  private async assertFriendInScope(friendId: string, access: AdminGeoAccess) {
    const friendObjectId = requireObjectId(friendId, 'friend id');
    const friend = await this.repairs.findFriendById(friendObjectId);
    if (!friend) throw new NotFoundException(`User ${friendId} not found`);
    assertInScope(marketCodesOf(friend), access.countrySet);
    return friendObjectId.toHexString();
  }

  /** A member id as typed, or the member an invite code belongs to. */
  private async resolveInviter(value: string): Promise<string> {
    const trimmed = (value ?? '').trim();
    if (/^[a-fA-F0-9]{24}$/.test(trimmed)) return trimmed;
    const owner = await this.repairs.resolveReferralCodeOwner(trimmed);
    return owner ? owner.toHexString() : '';
  }

  async preview(
    friendId: string,
    inviter: string,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const id = await this.assertFriendInScope(friendId, access);
    return previewAttributionRepair(await this.context(), {
      friendId: id,
      inviterId: await this.resolveInviter(inviter),
    });
  }

  async apply(
    friendId: string,
    body: { inviter: string; reason: string },
    actor: RepairActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const id = await this.assertFriendInScope(friendId, access);
    return applyAttributionRepair(await this.context(), {
      friendId: id,
      inviterId: await this.resolveInviter(body.inviter),
      reason: body.reason,
      actor,
    });
  }

  async undo(
    repairId: string,
    body: { reason: string },
    actor: RepairActor,
    access: AdminGeoAccess = HQ_ACCESS,
  ) {
    const ctx = await this.context();
    const original = await ctx.store.findRepair(repairId);
    if (!original) throw new NotFoundException('That repair does not exist.');
    await this.assertFriendInScope(original.friend_id, access);
    return undoAttributionRepair(ctx, {
      repairId,
      reason: body.reason,
      actor,
    });
  }

  /**
   * Every repair and undo for one friend, each with its own hash checked, and
   * since #4067 each inviter's username beside their id, so the page can print
   * "Nobody → Suda Rattana" as board 8A draws it.
   *
   * The names are read here, at request time, and never stored: the hash
   * covers the stored record only, so naming cannot disturb `hash_ok` or the
   * chain. They are read with the operator's market clause, the one the
   * friends list applies to an inviter's name, so an inviter outside their
   * markets keeps an empty name and the page shows the id it already shows.
   */
  async history(friendId: string, access: AdminGeoAccess = HQ_ACCESS) {
    const id = await this.assertFriendInScope(friendId, access);
    const records = await this.repairs.store().listForFriend(id);
    const undone = new Set(
      records.filter((r) => r.reverts).map((r) => r.reverts as string),
    );
    const nameOf = await this.inviterNames(records, access);
    const nameFor = (inviter: string | null) =>
      inviter ? (nameOf.get(inviter.toLowerCase()) ?? '') : '';
    return {
      items: records.map((record) => ({
        ...record,
        occurred_at: record.occurred_at.toISOString(),
        hash_ok: hashRepairRecord(record) === record.hash,
        undone: undone.has(record.id),
        from_inviter_name: nameFor(record.from_inviter),
        to_inviter_name: nameFor(record.to_inviter),
      })),
    };
  }

  /** One read for every inviter in a history, however many rows name them. */
  private async inviterNames(
    records: RepairRecord[],
    access: AdminGeoAccess,
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        records
          .flatMap((r) => [r.from_inviter, r.to_inviter])
          .filter(
            (value): value is string =>
              typeof value === 'string' && OBJECT_ID_HEX.test(value),
          )
          .map((value) => value.toLowerCase()),
      ),
    ];
    return this.repairs.readInviterUsernames(ids, access.countrySet);
  }
}
