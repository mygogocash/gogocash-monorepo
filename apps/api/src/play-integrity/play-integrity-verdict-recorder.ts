import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { PlayIntegrityActionName } from './play-integrity-actions';
import type {
  PlayIntegrityRecordedSignals,
  PlayIntegrityRemediation,
} from './play-integrity-verdict';
import {
  PLAY_INTEGRITY_VERDICT_RETENTION_MS,
  PlayIntegrityVerdict,
  type PlayIntegrityVerdictDocument,
  type PlayIntegrityVerdictMode,
  type PlayIntegrityVerdictOutcome,
} from './schemas/play-integrity-verdict.schema';

export type PlayIntegrityVerdictEntry = {
  userId: string;
  action: PlayIntegrityActionName;
  idempotencyKey?: string;
  mode: PlayIntegrityVerdictMode;
  outcome: PlayIntegrityVerdictOutcome;
  blocked: boolean;
  reasons: string[];
  riskSignals: string[];
  remediation?: PlayIntegrityRemediation;
  clientErrorCode?: number;
  decodeMs?: number;
  signals?: PlayIntegrityRecordedSignals;
  now?: Date;
};

/** The same charset and bound the withdraw service enforces on the header. */
const STORABLE_IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * PDPA: logs carry a masked tail, never the member id — the same shape the
 * ops-alert digests use. Enough to match a row, useless to anyone else.
 */
function maskedUserRef(userId: string): string {
  const id = userId.trim();
  return id.length > 6 ? `...${id.slice(-6)}` : id || '—';
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}

/**
 * Writes the log line and the verdict row for one guarded request.
 *
 * Recording must never decide a request: it resolves in every case, and a
 * failed write is logged by error class only (a Mongo error message can quote
 * the document it refused).
 */
@Injectable()
export class PlayIntegrityVerdictRecorder {
  private readonly logger = new Logger(PlayIntegrityVerdictRecorder.name);

  constructor(
    @InjectModel(PlayIntegrityVerdict.name)
    private readonly verdictModel: Model<PlayIntegrityVerdictDocument>,
  ) {}

  async record(entry: PlayIntegrityVerdictEntry): Promise<void> {
    try {
      this.logger.log({
        event: 'play_integrity_verdict',
        action: entry.action,
        mode: entry.mode,
        outcome: entry.outcome,
        blocked: entry.blocked,
        reasons: entry.reasons,
        risk_signals: entry.riskSignals,
        user_ref: maskedUserRef(entry.userId),
      });
      if (!Types.ObjectId.isValid(entry.userId)) return;

      const now = entry.now ?? new Date();
      const idempotencyKey = entry.idempotencyKey?.trim();
      await this.verdictModel.create({
        user_id: new Types.ObjectId(entry.userId),
        action: entry.action,
        ...(idempotencyKey && STORABLE_IDEMPOTENCY_KEY.test(idempotencyKey)
          ? { idempotency_key: idempotencyKey }
          : {}),
        mode: entry.mode,
        outcome: entry.outcome,
        blocked: entry.blocked,
        reasons: entry.reasons,
        risk_signals: entry.riskSignals,
        ...(entry.remediation ? { remediation: entry.remediation } : {}),
        ...(entry.clientErrorCode !== undefined
          ? { client_error_code: entry.clientErrorCode }
          : {}),
        ...(entry.decodeMs !== undefined ? { decode_ms: entry.decodeMs } : {}),
        signals: entry.signals ?? {
          device_labels: [],
          apps_detected: [],
          location_spoofing: [],
        },
        expires_at: new Date(
          now.getTime() + PLAY_INTEGRITY_VERDICT_RETENTION_MS,
        ),
      });
    } catch (error) {
      this.logger.warn(
        `play-integrity verdict not recorded: ${errorName(error)}`,
      );
    }
  }
}
