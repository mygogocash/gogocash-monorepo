import {
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { createHash, randomUUID } from 'node:crypto';
import { ClientSession, Connection, Model, Types } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { TransactionPort } from 'src/data-access/transaction.port';
import { MediaFolder } from 'src/media/media-folders.config';
import {
  CommandOwnedStoredMediaAsset,
  PreparedCommandOwnedUpload,
  StoredMediaService,
} from 'src/media/stored-media.service';

import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import {
  PolicyMediaWritePort,
  type PolicyMediaWriteCommandRow,
} from './policy-media-write.port';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandDocument,
} from './schemas/policy-media-write-command.schema';

const WRITE_LEASE_MS = 2 * 60_000;
const COMPENSATION_LEASE_MS = 60_000;
const UPLOAD_TIMEOUT_MS = 30_000;

export type PolicyMediaWriteUpload = {
  role: string;
  file: Express.Multer.File;
  folder: MediaFolder;
  /** Human-readable R2 grouping, e.g. `tiktok-shop/<offer-id>/logo`. */
  keyPath?: string;
};

export type PolicyMediaWriteAssets = Record<
  string,
  CommandOwnedStoredMediaAsset
>;

export type PolicyMediaWriteInput<T> = {
  requestKey: string;
  payloadHash: string;
  ownerType: 'brand' | 'category' | 'offer';
  ownerId: Types.ObjectId;
  operation:
    | 'brand-create'
    | 'brand-update'
    | 'offer-create'
    | 'offer-update'
    | 'category-update';
  uploads: PolicyMediaWriteUpload[];
  commit: (
    assets: PolicyMediaWriteAssets,
    session: ClientSession,
  ) => Promise<T>;
  /** Must perform an authoritative primary read of the owner. */
  readCommittedOwner: () => Promise<T | null>;
};

type Planned = {
  role: string;
  folder: MediaFolder;
  prepared: PreparedCommandOwnedUpload;
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The registry's own 409 for a media URL that another write registered, as
 * its caller-session register answers it. Its token method leaves the
 * duplicate to the run's caller, so the journal answers it with the same
 * status, code and message (#6462 Part 6).
 */
function mediaUrlRegisteredElsewhere(): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code: 'POLICY_MEDIA_ASSET_REGISTRY_CONFLICT',
    message:
      'The media URL is already registered with another identity or lifecycle state.',
  });
}

function validateIdentity(input: PolicyMediaWriteInput<unknown>) {
  if (!/^[A-Za-z0-9][A-Za-z0-9:._/-]{7,255}$/.test(input.requestKey)) {
    throw new ConflictException('Invalid media write request key');
  }
  if (!/^[a-f0-9]{64}$/.test(input.payloadHash)) {
    throw new ConflictException('Invalid media write payload hash');
  }
  const roles = new Set<string>();
  for (const upload of input.uploads) {
    if (!/^[a-z][a-z0-9_-]{0,31}$/.test(upload.role)) {
      throw new ConflictException('Invalid media write asset role');
    }
    if (roles.has(upload.role)) {
      throw new ConflictException('Duplicate media write asset role');
    }
    roles.add(upload.role);
  }
}

/** Stable hash helper for callers that need an idempotent media command. */
export function policyMediaWritePayloadHash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

/**
 * Durable pre-Put orchestrator shared by Offer/Admin category media writers.
 * It never infers an upload outcome from the thrown error: after a transaction
 * exception it rereads the command and owner from primary before compensation.
 *
 * The replay, stale and owned reads, the journal and both compensation claims
 * go through `PolicyMediaWritePort` (#6462 Part 6). The upload confirm, the
 * committing mark and the commit still use the model and the connection until
 * #6462 Part 7 moves them.
 */
@Injectable()
export class PolicyMediaWriteService {
  private readonly logger = new Logger(PolicyMediaWriteService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(PolicyMediaWriteCommand.name)
    private readonly commandModel: Model<PolicyMediaWriteCommandDocument>,
    private readonly media: StoredMediaService,
    private readonly registry: PolicyMediaAssetRegistryService,
    private readonly cleanup: PolicyMediaCleanupService,
    private readonly integrityFence: PolicyIntegrityFenceService,
    private readonly commands: PolicyMediaWritePort,
    private readonly transactions: TransactionPort,
  ) {}

  async execute<T>(input: PolicyMediaWriteInput<T>): Promise<T> {
    validateIdentity(input);
    await this.integrityFence.assertReady();
    if (
      input.uploads.length === 0 &&
      input.operation !== 'offer-create' &&
      input.operation !== 'brand-create'
    ) {
      throw new ConflictException(
        'A durable media write requires at least one upload',
      );
    }

    const replay = await this.commands.commandFor(input.requestKey);
    if (replay) {
      // Coded (FEATURE_ERROR_CODES) so the admin error kit (#5710) reads an
      // earlier try of its own, not someone else's change, and keeps the
      // request key while the same request is still running.
      if (replay.payload_hash !== input.payloadHash) {
        throw new ConflictException({
          code: 'REQUEST_KEY_REUSED',
          message: 'request_key was already used for another media payload',
        });
      }
      if (replay.status === 'committed') {
        const owner = await input.readCommittedOwner();
        if (owner) return owner;
        // The write committed: the kit keeps the key, so a retry never saves
        // it a second time (#5710 round 2).
        throw new ConflictException({
          code: 'REQUEST_ALREADY_SAVED',
          message:
            'This media write was already saved, but its record could not be read back. Reload to see it.',
        });
      }
      throw new ConflictException({
        code: 'IN_FLIGHT',
        message:
          'This media write is still running. Refresh in a moment to see the result.',
      });
    }

    const attemptToken = randomUUID();
    const planned = await this.prepare(input, attemptToken);
    await this.journalBeforePut(input, attemptToken, planned);

    try {
      for (const item of planned) {
        await this.media.putCommandOwned(item.prepared, UPLOAD_TIMEOUT_MS);
        const confirmed = await this.integrityFence.withIntegrityMutation(
          (session) =>
            this.commandModel
              .findOneAndUpdate(
                {
                  request_key: input.requestKey,
                  payload_hash: input.payloadHash,
                  attempt_token: attemptToken,
                  status: 'uploading',
                  planned_assets: {
                    $elemMatch: {
                      role: item.role,
                      upload_state: 'planned',
                      'asset.object_key': item.prepared.asset.object_key,
                    },
                  },
                },
                {
                  $set: {
                    'planned_assets.$[planned].upload_state': 'confirmed',
                    lease_expires_at: new Date(Date.now() + WRITE_LEASE_MS),
                  },
                },
                {
                  arrayFilters: [
                    {
                      'planned.role': item.role,
                      'planned.asset.object_key':
                        item.prepared.asset.object_key,
                    },
                  ],
                  returnDocument: 'after',
                  session,
                },
              )
              .lean(),
        );
        if (!confirmed) {
          throw new ConflictException(
            'Media write ownership was lost after upload',
          );
        }
      }

      const committing = await this.integrityFence.withIntegrityMutation(
        (session) =>
          this.commandModel
            .findOneAndUpdate(
              {
                request_key: input.requestKey,
                payload_hash: input.payloadHash,
                attempt_token: attemptToken,
                status: 'uploading',
                planned_assets: {
                  $not: {
                    $elemMatch: { upload_state: { $ne: 'confirmed' } },
                  },
                },
              },
              {
                $set: {
                  status: 'committing',
                  lease_expires_at: new Date(Date.now() + WRITE_LEASE_MS),
                },
              },
              { returnDocument: 'after', session },
            )
            .lean(),
      );
      if (!committing) {
        throw new ConflictException('Media write was not fully uploaded');
      }

      return await this.commit(input, attemptToken, planned);
    } catch (error) {
      return this.resolveFailure(input, attemptToken, error);
    }
  }

  /** Recover a process crash after the durable journal but before owner commit. */
  async recoverExpiredCommands(limit = 25): Promise<number> {
    const now = new Date();
    const rows = await this.commands.expiredCommands(
      now,
      Math.min(Math.max(limit, 1), 100),
    );
    let recovered = 0;
    for (const row of rows) {
      if (!row.attempt_token) continue;
      const compensationToken = randomUUID();
      const claimed = await this.integrityFence.withIntegrityMutationWithTx(
        (tx) =>
          this.commands.claimExpired(
            row,
            now,
            {
              compensation_token: compensationToken,
              lease_expires_at: new Date(Date.now() + COMPENSATION_LEASE_MS),
              last_error:
                'Expired durable media write requires fenced compensation',
            },
            tx,
          ),
      );
      if (!claimed) continue;
      recovered += 1;
      await this.cleanup.compensateMediaWriteCommand(
        row.request_key,
        compensationToken,
      );
    }
    return recovered;
  }

  @Cron('45 */10 * * * *')
  async recoverExpiredCommandsOnSchedule() {
    if (!isLegacyCronEnabled()) return;
    try {
      const recovered = await this.recoverExpiredCommands();
      if (recovered > 0) {
        this.logger.log(
          `Recovered ${recovered} expired durable media write(s)`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Durable media write recovery failed: ${errorMessage(error)}`,
      );
    }
  }

  private async prepare<T>(
    input: PolicyMediaWriteInput<T>,
    attemptToken: string,
  ): Promise<Planned[]> {
    const planned: Planned[] = [];
    for (const upload of input.uploads) {
      const ownerKey = `${input.requestKey}:${upload.role}`;
      const prepared = await this.media.prepareCommandOwned(
        upload.file,
        upload.folder,
        ownerKey,
        attemptToken,
        upload.keyPath,
      );
      if (
        prepared.asset.owner_key !== ownerKey ||
        prepared.asset.owner_attempt_token !== attemptToken
      ) {
        throw new ConflictException(
          'Prepared media does not match its durable owner',
        );
      }
      planned.push({ role: upload.role, folder: upload.folder, prepared });
    }
    return planned;
  }

  /**
   * The command and its registry rows, in one transaction before the first
   * Put. A duplicate key ends the run (`DuplicateKeyError`), and the caller
   * keeps the answer it had before #6462 Part 6: a media URL registered to
   * another write is the registry's 409, and a request key another try
   * journaled first is the store's own error. `registering` tells the two
   * apart; it is set before the registry rows and never by catching inside
   * the run, which must not catch a database error.
   */
  private async journalBeforePut<T>(
    input: PolicyMediaWriteInput<T>,
    attemptToken: string,
    planned: Planned[],
  ) {
    let registering = false;
    try {
      await this.transactions.run(async (tx) => {
        registering = false;
        await this.integrityFence.fenceReady(tx);
        await this.commands.journalUploading(
          {
            request_key: input.requestKey,
            payload_hash: input.payloadHash,
            owner_type: input.ownerType,
            owner_id: input.ownerId,
            operation: input.operation,
            attempt_token: attemptToken,
            lease_expires_at: new Date(Date.now() + WRITE_LEASE_MS),
            planned_assets: planned.map((item) => ({
              role: item.role,
              folder: item.folder,
              asset: item.prepared.asset,
            })),
          },
          tx,
        );
        registering = true;
        for (const item of planned) {
          await this.registry.registerCommandOwned(item.prepared.asset, tx);
        }
      });
    } catch (error) {
      if (!(error instanceof DuplicateKeyError)) throw error;
      if (registering) throw mediaUrlRegisteredElsewhere();
      throw error.cause ?? error;
    }
  }

  private async commit<T>(
    input: PolicyMediaWriteInput<T>,
    attemptToken: string,
    planned: Planned[],
  ) {
    const assets = Object.fromEntries(
      planned.map((item) => [item.role, item.prepared.asset]),
    );
    const session = await this.connection.startSession();
    let result: T | undefined;
    try {
      await session.withTransaction(async () => {
        result = undefined;
        await this.integrityFence.fenceReady(session);
        const owned = await this.commandModel
          .findOne({
            request_key: input.requestKey,
            payload_hash: input.payloadHash,
            attempt_token: attemptToken,
            status: 'committing',
          })
          .session(session)
          .lean();
        if (!owned) {
          throw new ConflictException('Media write attempt is no longer owned');
        }
        for (const item of planned) {
          await this.registry.touchAttachInSession(
            item.prepared.asset.url,
            session,
          );
        }
        result = await input.commit(assets, session);
        const committed = await this.commandModel
          .findOneAndUpdate(
            {
              request_key: input.requestKey,
              payload_hash: input.payloadHash,
              attempt_token: attemptToken,
              status: 'committing',
            },
            {
              $set: {
                status: 'committed',
                response: { owner_id: String(input.ownerId) },
              },
              $unset: { lease_expires_at: 1, last_error: 1 },
            },
            { returnDocument: 'after', session },
          )
          .lean();
        if (!committed) {
          throw new ConflictException('Media write was lost before commit');
        }
      });
    } finally {
      await session.endSession();
    }
    if (result === undefined) {
      throw new InternalServerErrorException(
        'Media write committed without an owner result',
      );
    }
    return result;
  }

  private async resolveFailure<T>(
    input: PolicyMediaWriteInput<T>,
    attemptToken: string,
    failure: unknown,
  ): Promise<T> {
    let command: PolicyMediaWriteCommandRow | null;
    try {
      command = await this.commands.attemptCommand(
        input.requestKey,
        input.payloadHash,
        attemptToken,
      );
    } catch (readError) {
      throw new InternalServerErrorException(
        `Media write outcome is uncertain; cleanup was refused: ${errorMessage(readError)}`,
      );
    }

    if (!command) {
      throw new InternalServerErrorException(
        'Media write outcome is uncertain because its durable command is missing; cleanup was refused',
      );
    }

    if (command.status === 'committed') {
      let owner: T | null;
      try {
        owner = await input.readCommittedOwner();
      } catch (readError) {
        throw new InternalServerErrorException(
          `Committed media owner could not be confirmed; cleanup was refused: ${errorMessage(readError)}`,
        );
      }
      if (owner) return owner;
      throw new InternalServerErrorException(
        'Committed media owner is missing; cleanup was refused',
      );
    }

    const compensationToken = randomUUID();
    const compensating = await this.integrityFence.withIntegrityMutationWithTx(
      (tx) =>
        this.commands.claimFailedAttempt(
          input.requestKey,
          input.payloadHash,
          attemptToken,
          {
            compensation_token: compensationToken,
            lease_expires_at: new Date(Date.now() + WRITE_LEASE_MS),
            last_error: errorMessage(failure),
          },
          tx,
        ),
    );
    if (compensating) {
      const cleaned = await this.cleanup.compensateMediaWriteCommand(
        input.requestKey,
        compensationToken,
      );
      if (!cleaned) {
        throw new InternalServerErrorException(
          'Media write failed and durable cleanup remains pending',
        );
      }
    }
    throw failure;
  }
}
