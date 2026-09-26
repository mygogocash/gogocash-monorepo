import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  PlayIntegrityChallenge,
  type PlayIntegrityChallengeDocument,
} from './schemas/play-integrity-challenge.schema';
import {
  PlayIntegrityVerdict,
  type PlayIntegrityVerdictDocument,
} from './schemas/play-integrity-verdict.schema';

export type PlayIntegrityMemberExport = {
  playIntegrityChallenges: Record<string, unknown>[];
  playIntegrityVerdicts: Record<string, unknown>[];
};

type Row = Record<string, unknown>;

/** Drops undefined keys so an absent optional field is absent, not `null`-ish. */
function defined(record: Row): Row {
  return Object.fromEntries(
    Object.entries(record).filter(([, value]) => value !== undefined),
  );
}

function asRow(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : {};
}

/**
 * The member's own Play Integrity records, for the two PDPA duties that are
 * hand-maintained lists elsewhere: the export (PdpaGatherService) and the
 * erasure (UserService.purgeDueAccountDeletions). Both collections are keyed
 * by `user_id` and neither is covered by any automatic sweep, so leaving one
 * out would go unnoticed.
 *
 * Export is allowlisted field by field, like every other PDPA section: a
 * column added to either collection later cannot ride along by default. The
 * challenge's `nonce_hash` is a single-use security fence, not data about the
 * member, and is never exported.
 */
@Injectable()
export class PlayIntegrityMemberDataService {
  constructor(
    @InjectModel(PlayIntegrityChallenge.name)
    private readonly challengeModel: Model<PlayIntegrityChallengeDocument>,
    @InjectModel(PlayIntegrityVerdict.name)
    private readonly verdictModel: Model<PlayIntegrityVerdictDocument>,
  ) {}

  async gatherForUser(userId: string): Promise<PlayIntegrityMemberExport> {
    if (!Types.ObjectId.isValid(userId)) {
      return { playIntegrityChallenges: [], playIntegrityVerdicts: [] };
    }
    const oid = new Types.ObjectId(userId);
    const [challenges, verdicts] = await Promise.all([
      this.challengeModel.find({ user_id: oid }).lean(),
      this.verdictModel.find({ user_id: oid }).lean(),
    ]);
    return {
      playIntegrityChallenges: (challenges as unknown as Row[]).map((row) =>
        this.pickChallenge(row),
      ),
      playIntegrityVerdicts: (verdicts as unknown as Row[]).map((row) =>
        this.pickVerdict(row),
      ),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive.
   */
  async purgeForUser(
    userId: Types.ObjectId,
  ): Promise<{ challenges: number; verdicts: number }> {
    const [challenges, verdicts] = await Promise.all([
      this.challengeModel.deleteMany({ user_id: userId }),
      this.verdictModel.deleteMany({ user_id: userId }),
    ]);
    return {
      challenges: challenges.deletedCount ?? 0,
      verdicts: verdicts.deletedCount ?? 0,
    };
  }

  private pickChallenge(row: Row): Row {
    return defined({
      action: row.action,
      status: row.status,
      createdAt: row.createdAt,
      expiresAt: row.expires_at,
      consumedAt: row.consumed_at,
    });
  }

  private pickVerdict(row: Row): Row {
    const signals = asRow(row.signals);
    return defined({
      action: row.action,
      idempotencyKey: row.idempotency_key,
      mode: row.mode,
      outcome: row.outcome,
      blocked: row.blocked,
      reasons: row.reasons,
      riskSignals: row.risk_signals,
      remediation: row.remediation,
      clientErrorCode: row.client_error_code,
      decodeMs: row.decode_ms,
      signals: defined({
        appRecognition: signals.app_recognition,
        appVersionCode: signals.app_version_code,
        certMatch: signals.cert_match,
        deviceLabels: signals.device_labels,
        deviceActivityLevel: signals.device_activity_level,
        sdkVersion: signals.sdk_version,
        licensing: signals.licensing,
        playProtect: signals.play_protect,
        appsDetected: signals.apps_detected,
        locationSpoofing: signals.location_spoofing,
        isTestingResponse: signals.is_testing_response,
      }),
      createdAt: row.createdAt,
      expiresAt: row.expires_at,
    });
  }
}
