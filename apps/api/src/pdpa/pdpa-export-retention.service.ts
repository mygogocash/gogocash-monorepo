import { Injectable, Logger } from '@nestjs/common';
import { R2ObjectStorageService } from 'src/media/r2-object-storage.service';
import {
  PDPA_EXPORT_OBJECT_PREFIX,
  SIGNED_URL_TTL_SECONDS,
} from './pdpa-export.service';

/**
 * #2227 — the PDPA export mechanism was creating permanent copies of the most
 * sensitive bundle we hold. The signed link expires after 24 hours; the R2
 * object never did. Every oversized export a member ever requested sat in the
 * bucket indefinitely — a complete identity dossier (national ID, passport,
 * address, 21 collections) that even account erasure did not touch.
 *
 * Two teeth, both here so they share the key contract:
 *
 * - `sweepExpiredExports` — a daily pass deleting every export object whose
 *   signed link has expired. The upload key embeds its own creation time
 *   (`pdpa-exports/<userId>/<epochMs>-gogocash-data-export.zip`), so the sweep
 *   needs no schema, no new column and no R2 metadata read: the key alone
 *   answers "is the link dead". Objects under the prefix whose key does not
 *   parse are NEVER deleted — they are counted and logged, because the only
 *   writer produces exactly this shape and an unknown shape means a human
 *   should look, not that a machine should erase evidence.
 *
 * - `purgeExportsForUser` — called from the account-deletion purge so erasure
 *   removes a member's export objects immediately rather than waiting out the
 *   TTL. Age is irrelevant on this path: the person asked to be gone.
 *
 * An R2 lifecycle rule on the `pdpa-exports/` prefix would be a cheaper
 * steady-state (it cannot silently stop running), but it lives outside the
 * repo where nothing can test or code-review it. This sweep is the in-repo
 * guarantee; adding the lifecycle rule on top is belt-and-braces, not a
 * replacement.
 */

/**
 * Margin past the signed-URL TTL before the sweep may delete. A link minted
 * moments before an on-the-hour sweep would otherwise be severed while its
 * final seconds are still valid.
 */
const SWEEP_GRACE_SECONDS = 60 * 60;

export type ParsedExportKey = {
  userId: string;
  uploadedAtMs: number;
};

/**
 * Parses `pdpa-exports/<24-hex userId>/<epochMs>-…` into its owner and upload
 * time. Returns null for anything else — including keys under the prefix that
 * a different writer produced.
 */
export function parsePdpaExportObjectKey(key: string): ParsedExportKey | null {
  const match = /^pdpa-exports\/([0-9a-f]{24})\/(\d{13})-/.exec(key);
  if (!match) return null;
  const uploadedAtMs = Number(match[2]);
  if (!Number.isSafeInteger(uploadedAtMs) || uploadedAtMs <= 0) return null;
  return { userId: match[1], uploadedAtMs };
}

export type PdpaExportSweepResult = {
  scanned: number;
  deleted: number;
  kept: number;
  unparseable: number;
};

@Injectable()
export class PdpaExportRetentionService {
  private readonly logger = new Logger(PdpaExportRetentionService.name);

  constructor(private readonly r2: R2ObjectStorageService) {}

  /** Deletes every export object whose signed link expired before `now`. */
  async sweepExpiredExports(
    now: Date = new Date(),
  ): Promise<PdpaExportSweepResult> {
    const bucket = this.r2.getBucketName();
    const keys = await this.r2.listObjectKeysStrict(
      bucket,
      PDPA_EXPORT_OBJECT_PREFIX,
    );
    const cutoffMs =
      now.getTime() - (SIGNED_URL_TTL_SECONDS + SWEEP_GRACE_SECONDS) * 1000;

    const result: PdpaExportSweepResult = {
      scanned: keys.length,
      deleted: 0,
      kept: 0,
      unparseable: 0,
    };
    const keysToDelete: string[] = [];
    for (const key of keys) {
      const parsed = parsePdpaExportObjectKey(key);
      if (!parsed) {
        result.unparseable += 1;
        this.logger.warn(
          `Unparseable object under ${PDPA_EXPORT_OBJECT_PREFIX} left in place: ${key}`,
        );
        continue;
      }
      if (parsed.uploadedAtMs > cutoffMs) {
        result.kept += 1;
        continue;
      }
      keysToDelete.push(key);
    }
    await this.deleteKeysInBatches(bucket, keysToDelete);
    result.deleted = keysToDelete.length;
    if (result.deleted > 0 || result.unparseable > 0) {
      this.logger.log(
        `PDPA export sweep: scanned=${result.scanned} deleted=${result.deleted} kept=${result.kept} unparseable=${result.unparseable}`,
      );
    }
    return result;
  }

  /**
   * Deletes every export object a member owns, regardless of age. Part of the
   * account-deletion purge: erasure must not leave a dossier waiting out a TTL.
   */
  async purgeExportsForUser(userId: { toHexString(): string }): Promise<number>;
  async purgeExportsForUser(userId: string): Promise<number>;
  async purgeExportsForUser(
    userId: string | { toHexString(): string },
  ): Promise<number> {
    const hex = typeof userId === 'string' ? userId : userId.toHexString();
    if (!/^[0-9a-f]{24}$/.test(hex)) {
      // A malformed id must not widen into a broader prefix delete.
      throw new Error(`Invalid user id for PDPA export purge: ${hex}`);
    }
    const bucket = this.r2.getBucketName();
    const keys = await this.r2.listObjectKeysStrict(
      bucket,
      `${PDPA_EXPORT_OBJECT_PREFIX}${hex}/`,
    );
    await this.deleteKeysInBatches(bucket, keys);
    return keys.length;
  }

  private async deleteKeysInBatches(
    bucket: string,
    keys: readonly string[],
  ): Promise<void> {
    const batchSize = 10;
    for (let i = 0; i < keys.length; i += batchSize) {
      await Promise.all(
        keys
          .slice(i, i + batchSize)
          .map((key) => this.r2.deleteObjectStrict(bucket, key)),
      );
    }
  }
}
