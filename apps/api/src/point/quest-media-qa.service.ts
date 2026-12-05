import {
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Types } from 'mongoose';

import type { CommandOwnedStoredMediaAsset } from 'src/media/stored-media.service';
import { requireObjectId, requireTrimmedString } from 'src/common/mongo-query';

import { QuestMediaQaCleanupDto } from './dto/create-quest.dto';
import { QuestMediaCleanupService } from './quest-media-cleanup.service';
import {
  questMediaQaMutationEnabled,
  assertQuestMediaQaMutationEnabled,
} from './quest-media-qa.guard';
import {
  QuestMediaQaPort,
  type QuestMediaQaQuest,
} from './quest-media-qa.port';

const QA_ROLES = [
  'banner_en',
  'banner_th',
  'sub_banner_en',
  'sub_banner_th',
] as const;

type QaRole = (typeof QA_ROLES)[number];

type QaCommand = {
  request_key: string;
  payload_hash: string;
  quest_id: Types.ObjectId;
  attempt_token: string;
  status: 'committed';
  committed_revision: number;
  qa_marker: string;
  qa_cleanup_nonce_hash: string;
  qa_cleanup_objects_deleted_at?: Date;
  planned_assets: Array<{
    role: QaRole;
    asset: CommandOwnedStoredMediaAsset;
  }>;
};

function nonceMatches(nonce: string, expectedHash: string): boolean {
  const received = Buffer.from(
    createHash('sha256').update(nonce).digest('hex'),
    'hex',
  );
  const expected = Buffer.from(expectedHash, 'hex');
  return (
    expected.length === received.length && timingSafeEqual(received, expected)
  );
}

function exactQaAssets(command: QaCommand) {
  const byRole = new Map<QaRole, CommandOwnedStoredMediaAsset>();
  for (const plan of command.planned_assets ?? []) {
    if (
      !QA_ROLES.includes(plan.role) ||
      plan.asset?.provider !== 'r2' ||
      plan.asset.ownership !== 'command-owned' ||
      plan.asset.owner_key !== command.request_key ||
      plan.asset.owner_attempt_token !== command.attempt_token
    ) {
      throw new ConflictException('QA command media provenance is invalid');
    }
    byRole.set(plan.role, plan.asset);
  }
  if (byRole.size !== QA_ROLES.length) {
    throw new ConflictException('QA command does not own exactly four banners');
  }
  const assets = QA_ROLES.map((role) => byRole.get(role)!);
  if (
    new Set(assets.map((asset) => asset.object_key)).size !== assets.length ||
    new Set(assets.map((asset) => asset.url)).size !== assets.length
  ) {
    throw new ConflictException('QA command banners are not distinct');
  }
  return { assets, byRole };
}

@Injectable()
export class QuestMediaQaService {
  constructor(
    // #6403 Part 12c: the command, quest and tombstone reads and writes.
    private readonly qa: QuestMediaQaPort,
    private readonly cleanup: QuestMediaCleanupService,
  ) {}

  readiness() {
    return {
      contract_version: 'quest-media-v3',
      mutation_enabled: questMediaQaMutationEnabled(),
      required_routes: [
        'GET /point/admin-quest-media/readiness',
        'POST /point/create-quest',
        'PATCH /point/admin-quest/:id/campaign',
        'GET /point/admin-quest-media/qa-status/:requestKey',
        'POST /point/admin-quest-media/qa-cleanup',
      ],
      constraints: {
        role: 'superadmin',
        new_quest_files: 4,
        replacement_files: 4,
        cleanup_scope: 'exact marker + request key + nonce + attempt',
      },
    } as const;
  }

  async status(requestKey: string) {
    const command = await this.qa.commandByRequestKey(requestKey);
    if (!command) {
      return {
        request_key: requestKey,
        command: null,
        quest: null,
        cleanup: 0,
      };
    }
    const quest = await this.qa.questOfCommand(
      command.quest_id,
      command.request_key,
      command.attempt_token,
    );
    const cleanup = await this.qa.pendingCleanupOfRequest(command.request_key);
    return {
      request_key: requestKey,
      command: {
        status: command.status,
        quest_id: String(command.quest_id),
        attempt_token: command.attempt_token,
        committed_revision: command.committed_revision ?? null,
        qa_marker: command.qa_marker ?? null,
        planned_object_count: command.planned_assets?.length ?? 0,
      },
      quest: quest
        ? {
            id: String(quest._id),
            campaign_revision: quest.campaign_revision,
            refs: QA_ROLES.map((role) => quest[role]),
          }
        : null,
      pending_cleanup: cleanup,
    };
  }

  private async hasExactCleanupJournal(
    cleanupKey: string,
    command: QaCommand,
    assets: CommandOwnedStoredMediaAsset[],
  ): Promise<boolean> {
    const rows = (await this.qa.qaTombstones(
      cleanupKey,
      command.quest_id,
      command.committed_revision,
    )) as Array<{
      status?: string;
      asset?: Partial<CommandOwnedStoredMediaAsset>;
    }>;
    if (rows.length !== assets.length) return false;
    const rowsByKey = new Map(
      rows.map((row) => [row.asset?.object_key, row] as const),
    );
    return assets.every((asset) => {
      const row = rowsByKey.get(asset.object_key);
      return (
        Boolean(row) &&
        (row!.status === 'pending' || row!.status === 'deleted') &&
        row!.asset?.provider === asset.provider &&
        row!.asset?.ownership === asset.ownership &&
        row!.asset?.owner_key === asset.owner_key &&
        row!.asset?.owner_attempt_token === asset.owner_attempt_token &&
        row!.asset?.bucket === asset.bucket &&
        row!.asset?.url === asset.url &&
        row!.asset?.sha256 === asset.sha256
      );
    });
  }

  async cleanupAcceptance(input: QuestMediaQaCleanupDto) {
    assertQuestMediaQaMutationEnabled();
    const requestKey = requireTrimmedString(
      input.request_key,
      200,
      'request key',
    );
    const qaMarker = requireTrimmedString(input.qa_marker, 200, 'QA marker');
    const cleanupNonce = requireTrimmedString(
      input.cleanup_nonce,
      256,
      'cleanup nonce',
    );
    const questId = requireObjectId(input.quest_id, 'quest id');
    const command = (await this.qa.committedQaCommand(
      requestKey,
      questId,
      qaMarker,
    )) as QaCommand | null;
    if (!command) {
      throw new NotFoundException('Marker-owned quest media command not found');
    }
    if (!nonceMatches(cleanupNonce, command.qa_cleanup_nonce_hash ?? '')) {
      throw new UnauthorizedException('Quest media cleanup nonce is invalid');
    }

    const { assets, byRole } = exactQaAssets(command);
    const cleanupKey = `qa-cleanup:${requestKey}:${command.attempt_token}`;
    const qaQuest: QuestMediaQaQuest = {
      questId,
      qaMarker,
      requestKey,
      attemptToken: command.attempt_token,
      revision: command.committed_revision,
    };
    const quest = await this.qa.qaQuest(qaQuest);
    if (quest) {
      for (const role of QA_ROLES) {
        if (quest[role] !== byRole.get(role)!.url) {
          throw new ConflictException(
            `QA quest ${role} no longer matches intent`,
          );
        }
      }
      // Tombstone exact objects before removing the final live references. The
      // worker rechecks those references and cannot delete until the CAS below.
      await this.cleanup.journal({
        cleanupKey,
        questId,
        replacementRevision: command.committed_revision,
        reason: 'qa-acceptance',
        assets,
      });
      if ((await this.qa.deleteQaQuest(qaQuest)) === 'stale') {
        throw new ConflictException('QA quest cleanup fence was lost');
      }
    } else if (
      !command.qa_cleanup_objects_deleted_at &&
      !(await this.hasExactCleanupJournal(cleanupKey, command, assets))
    ) {
      throw new NotFoundException('Marker-owned QA quest not found');
    }

    if (!command.qa_cleanup_objects_deleted_at) {
      await this.cleanup.runForKey(cleanupKey);
      if (await this.cleanup.hasPending(cleanupKey)) {
        throw new ServiceUnavailableException(
          'QA quest was removed, but exact object cleanup is still pending.',
        );
      }
      const deletedObjects = await this.qa.deletedTombstoneCount(cleanupKey);
      if (deletedObjects !== QA_ROLES.length) {
        throw new ServiceUnavailableException(
          'QA object cleanup could not be proven complete.',
        );
      }
      const marked = await this.qa.markQaObjectsDeleted(
        {
          requestKey,
          questId,
          attemptToken: command.attempt_token,
          qaMarker,
          nonceHash: command.qa_cleanup_nonce_hash,
        },
        new Date(),
      );
      if (marked === 'lost') {
        throw new ServiceUnavailableException(
          'QA object cleanup completion could not be fenced.',
        );
      }
    }

    const pendingQuestCleanup = await this.qa.pendingTombstonesOfQuest(questId);
    if (pendingQuestCleanup !== 0) {
      throw new ServiceUnavailableException(
        'QA quest still has pending historical object cleanup.',
      );
    }
    const deletedTombstones = await this.qa.deleteTombstonesOfQuest(questId);
    const remainingTombstones = await this.qa.tombstonesOfQuest(questId);
    if (remainingTombstones !== 0) {
      throw new ServiceUnavailableException(
        'QA tombstone cleanup could not be proven',
      );
    }
    const intentScope = {
      questId,
      qaMarker,
      nonceHash: command.qa_cleanup_nonce_hash,
    };
    const deletedIntents = await this.qa.deleteQaCommands(intentScope);
    if ((deletedIntents ?? 0) < 1) {
      throw new ServiceUnavailableException(
        'QA intent cleanup could not be proven',
      );
    }
    const remainingIntents = await this.qa.qaCommandCount(intentScope);
    if (remainingIntents !== 0) {
      throw new ServiceUnavailableException(
        'QA historical intent cleanup could not be proven',
      );
    }
    return {
      quest_deleted: true,
      objects_deleted: QA_ROLES.length,
      intent_deleted: true,
      intents_deleted: deletedIntents,
      tombstones_deleted: deletedTombstones,
    };
  }
}
