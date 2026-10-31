import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import type { Connection } from 'mongoose';

import { isLegacyCronEnabled } from 'src/common/legacy-cron-gate';
import { OpsAlertService } from 'src/ops-alert/ops-alert.service';
import { bangkokDayKey } from 'src/utils/bangkok-day';
import {
  createPartnerArchiveStore,
  isPartnerArchiveUploadEnabled,
  resolvePartnerArchiveConfig,
  type PartnerArchiveConfig,
  type PartnerArchiveStore,
} from './partner-archive-storage';
import {
  archiveSha256,
  partnerArchiveObjectKey,
  previousArchiveMonth,
  readPartnerRereadArchiveMonth,
  serializeArchiveRows,
  verifyArchiveText,
  type ArchiveReadDb,
} from './partner-reread-archive';

const PARTNER_ARCHIVE_STORE_FACTORY = Symbol('PARTNER_ARCHIVE_STORE_FACTORY');

type PartnerArchiveStoreFactory = (
  config: PartnerArchiveConfig,
) => PartnerArchiveStore;

type PartnerArchiveFailureReason =
  | 'not_configured'
  | 'too_many_rows'
  | 'built_file_invalid'
  | 'upload_failed'
  | 'restore_check_failed'
  | 'stored_file_invalid'
  | 'storage_or_database_error';

export type PartnerArchiveOutcome =
  | { kind: 'disabled' }
  | { kind: 'present'; month: string }
  | {
      kind: 'uploaded';
      month: string;
      counts: { conversion: number; tracking_tap: number; claim: number };
    }
  | { kind: 'failed'; month: string; reason: PartnerArchiveFailureReason };

const UPLOAD_ATTEMPTS = 3;
const RETRY_WAIT_MS = [30_000, 120_000] as const;

class PartnerArchiveFailure extends Error {
  constructor(readonly reason: PartnerArchiveFailureReason) {
    super(reason);
    this.name = 'PartnerArchiveFailure';
  }
}

/**
 * #3110 slice 2: stores last month's orders archive in the private archive
 * bucket once, and checks each day, while it is still the previous month,
 * that it reads back. Off unless PARTNER_ARCHIVE_UPLOAD_ENABLED is exactly
 * `1` on the cron owner. A month already stored is never overwritten. Logs
 * carry the month, counts and a closed reason only; a failure emails super
 * admins at most once a day.
 */
@Injectable()
export class PartnerArchiveUploadService {
  private readonly logger = new Logger(PartnerArchiveUploadService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @Optional() private readonly opsAlerts?: OpsAlertService,
    @Optional()
    @Inject(PARTNER_ARCHIVE_STORE_FACTORY)
    private readonly storeFactory: PartnerArchiveStoreFactory = createPartnerArchiveStore,
  ) {}

  @Cron('0 15 5 * * *', { timeZone: 'Asia/Bangkok' })
  async handleMonthlyArchive(): Promise<void> {
    if (!isLegacyCronEnabled()) return;
    await this.archivePreviousMonth(new Date());
  }

  async archivePreviousMonth(
    now: Date,
    env: NodeJS.ProcessEnv = process.env,
  ): Promise<PartnerArchiveOutcome> {
    if (!isPartnerArchiveUploadEnabled(env)) return { kind: 'disabled' };
    const month = previousArchiveMonth(now);
    const resolved = resolvePartnerArchiveConfig(env);
    if (resolved.ok === false) {
      this.logger.warn(
        `partner_archive_skipped month=${month} reason=${resolved.reason} names=${resolved.names.join(',')}`,
      );
      await this.alert(month, 'not_configured', now);
      return { kind: 'failed', month, reason: 'not_configured' };
    }
    const store = this.storeFactory(resolved.config);
    const key = partnerArchiveObjectKey(month);
    try {
      if (await store.exists(key)) {
        await this.checkStored(store, key, month);
        return { kind: 'present', month };
      }
      const db = this.connection.db;
      if (!db) throw new PartnerArchiveFailure('storage_or_database_error');
      const read = await readPartnerRereadArchiveMonth(
        db as unknown as ArchiveReadDb,
        month,
      );
      if (read.tooMany.length > 0) {
        throw new PartnerArchiveFailure('too_many_rows');
      }
      const body = serializeArchiveRows(read.rows);
      const built = verifyArchiveText(body, month);
      if (!built.ok) throw new PartnerArchiveFailure('built_file_invalid');
      const sha256 = archiveSha256(body);
      const outcome = await this.putWithRetry(store, key, body, sha256);
      if (outcome === 'already_stored') {
        // Another run stored this month first: check that copy, never write over it.
        await this.checkStored(store, key, month);
        return { kind: 'present', month };
      }
      const restoredBody = await store.getText(key);
      const restored = verifyArchiveText(restoredBody, month);
      if (
        !restored.ok ||
        archiveSha256(restoredBody) !== sha256 ||
        JSON.stringify(restored.counts) !== JSON.stringify(built.counts)
      ) {
        throw new PartnerArchiveFailure('restore_check_failed');
      }
      this.logger.log(
        `partner_archive_uploaded month=${month} conversions=${built.counts.conversion} taps=${built.counts.tracking_tap} claims=${built.counts.claim}`,
      );
      return { kind: 'uploaded', month, counts: built.counts };
    } catch (error) {
      const reason =
        error instanceof PartnerArchiveFailure
          ? error.reason
          : 'storage_or_database_error';
      this.logger.error(
        `partner_archive_failed month=${month} reason=${reason}`,
      );
      await this.alert(month, reason, now);
      return { kind: 'failed', month, reason };
    }
  }

  /** Waits between upload attempts; a method so tests can skip the wait. */
  async waitBeforeRetry(ms: number): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Up to UPLOAD_ATTEMPTS writes; a key already taken (412) is not retried. */
  private async putWithRetry(
    store: PartnerArchiveStore,
    key: string,
    body: string,
    sha256: string,
  ): Promise<'written' | 'already_stored'> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await store.put(key, body, sha256);
      } catch {
        if (attempt >= UPLOAD_ATTEMPTS) {
          throw new PartnerArchiveFailure('upload_failed');
        }
        this.logger.warn(`partner_archive_upload_retry attempt=${attempt}`);
        await this.waitBeforeRetry(RETRY_WAIT_MS[attempt - 1]);
      }
    }
  }

  /**
   * Checks a stored month: its format, and the SHA-256 it was uploaded with
   * (#3110 review). A copy made by hand has no recorded SHA-256: it is logged
   * as unverified, not failed, so a manual copy does not alert every morning.
   */
  private async checkStored(
    store: PartnerArchiveStore,
    key: string,
    month: string,
  ): Promise<void> {
    const stored = await store.getStored(key);
    if (!verifyArchiveText(stored.text, month).ok) {
      throw new PartnerArchiveFailure('stored_file_invalid');
    }
    if (stored.sha256 === undefined) {
      this.logger.log(`partner_archive_present_unverified month=${month}`);
      return;
    }
    if (archiveSha256(stored.text) !== stored.sha256) {
      throw new PartnerArchiveFailure('stored_file_invalid');
    }
    this.logger.log(`partner_archive_present month=${month}`);
  }

  private async alert(
    month: string,
    reason: PartnerArchiveFailureReason,
    now: Date,
  ): Promise<void> {
    if (!this.opsAlerts) return;
    try {
      await this.opsAlerts.dispatch({
        event: 'ops.archive.partner_orders_failed',
        occurrenceId: `partner-archive:${month}:${bangkokDayKey(now)}`,
        vars: { cohort: month, reason, occurredAt: now.toISOString() },
      });
    } catch (error) {
      this.logger.warn(
        `partner_archive_alert_failed month=${month} error=${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }
}
