import {
  CanActivate,
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import {
  PLAY_INTEGRITY_ACTION_KEY,
  type PlayIntegrityActionMetadata,
} from './play-integrity-action.decorator';
import {
  isPlayIntegrityAction,
  type PlayIntegrityActionName,
} from './play-integrity-actions';
import { PlayIntegrityChallengeService } from './play-integrity-challenge.service';
import { PlayIntegrityDecoder } from './play-integrity-decoder';
import {
  playIntegrityFailedException,
  playIntegrityRequiredException,
  playIntegrityUnavailableException,
} from './play-integrity-errors';
import {
  playIntegrityBlockSignals,
  playIntegrityCertDigests,
  resolvePlayIntegrityMode,
  type PlayIntegrityMode,
} from './play-integrity-mode';
import {
  PLAY_INTEGRITY_PACKAGE_NAME,
  evaluatePlayIntegrityVerdict,
  selectPlayIntegrityRemediation,
  type PlayIntegrityReason,
  type PlayIntegrityRecordedSignals,
  type PlayIntegrityRemediation,
  type PlayIntegrityRiskSignal,
} from './play-integrity-verdict';
import { PlayIntegrityVerdictRecorder } from './play-integrity-verdict-recorder';
import type { PlayIntegrityVerdictOutcome } from './schemas/play-integrity-verdict.schema';

/** Node's default limit for ALL request headers combined is 16 KiB. */
const MAX_TOKEN_LENGTH = 16_384;
/** Our nonces are 43 unpadded base64url chars; allow one `=` of padding. */
const NONCE_SHAPE = /^[A-Za-z0-9_-]{43}={0,1}$/;
/** IntegrityErrorCode values are small negative integers (and 0). */
const CLIENT_ERROR_SHAPE = /^-?\d{1,4}$/;

type RequestHeaders = Record<string, unknown>;

type CheckResult = {
  outcome: PlayIntegrityVerdictOutcome;
  reasons: PlayIntegrityReason[];
  riskSignals: PlayIntegrityRiskSignal[];
  remediation?: PlayIntegrityRemediation;
  decodeMs?: number;
  signals?: PlayIntegrityRecordedSignals;
};

/** Express lowercases header names; take the first value of a repeated one. */
function readHeader(headers: RequestHeaders, name: string): string | undefined {
  const raw = headers[name];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string') return undefined;
  const trimmed = first.trim();
  return trimmed ? trimmed : undefined;
}

/** The app's own error code. Attacker-controlled: recorded, never trusted. */
function readClientErrorCode(headers: RequestHeaders): number | undefined {
  const raw = readHeader(headers, 'x-play-integrity-error');
  if (!raw || !CLIENT_ERROR_SHAPE.test(raw)) return undefined;
  const value = Number(raw);
  return value >= -1000 && value <= 0 ? value : undefined;
}

/**
 * Play Integrity check for one money route. Attach it LAST in `@UseGuards`,
 * after FirebaseAuthGuard and TermsAcceptanceGuard (and RateLimitGuard where
 * present), and name the action with `@PlayIntegrityAction(...)`.
 *
 * Ordering is load-bearing: the nonce is consumed here, so it may only be
 * consumed once the caller is authenticated. The app retries a 401 with the
 * same headers after refreshing its session; had the nonce been spent on the
 * refused attempt, the retry could never pass.
 *
 * Flow when PLAY_INTEGRITY_MODE is not off:
 *   1. no token and no nonce         → outcome `missing`
 *   2. malformed token or nonce      → `fail`, no store read, no Google call
 *   3. consume the nonce atomically  → refused: `fail`, no Google call — a
 *      flood of junk tokens can never spend the shared decode quota
 *   4. decode on Google's servers    → 400: `fail`; anything else: `outage`
 *   5. evaluate the verdict (pure)   → `pass` or `fail`
 *   6. record (never blocks), then decide per mode (see play-integrity-mode).
 *
 * Never logged or stored: the token, the nonce, the raw verdict, the
 * certificate digests.
 */
@Injectable()
export class PlayIntegrityGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly challenges: PlayIntegrityChallengeService,
    private readonly decoder: PlayIntegrityDecoder,
    private readonly recorder: PlayIntegrityVerdictRecorder,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Checked before the mode on purpose: a route that lost its action would
    // otherwise stay silent until the day someone turned verification on.
    const metadata = this.reflector.getAllAndOverride<
      PlayIntegrityActionMetadata | undefined
    >(PLAY_INTEGRITY_ACTION_KEY, [context.getHandler(), context.getClass()]);
    if (!metadata || !isPlayIntegrityAction(metadata.action)) {
      throw new InternalServerErrorException(
        'Device verification is not set up for this action.',
      );
    }

    const mode = resolvePlayIntegrityMode();
    if (mode === 'off') return true;

    const request = context
      .switchToHttp()
      .getRequest<{ headers?: RequestHeaders; user?: { sub?: unknown } }>();
    const userId =
      typeof request.user?.sub === 'string' ? request.user.sub.trim() : '';
    if (!userId) {
      // Unreachable behind FirebaseAuthGuard. Shadow still never blocks.
      if (mode === 'shadow') return true;
      throw new UnauthorizedException(
        'Your session has expired. Please sign in again.',
      );
    }

    const headers = request.headers ?? {};
    const idempotencyKey = readHeader(headers, 'idempotency-key');
    const result = await this.check(
      headers,
      userId,
      metadata.action,
      idempotencyKey,
    );

    const refusal = this.refusal(mode, result, metadata.tokenOptional);
    this.recordQuietly({
      userId,
      action: metadata.action,
      idempotencyKey,
      mode,
      outcome: result.outcome,
      blocked: refusal !== undefined,
      reasons: result.reasons,
      riskSignals: result.riskSignals,
      remediation: result.remediation,
      clientErrorCode: readClientErrorCode(headers),
      decodeMs: result.decodeMs,
      signals: result.signals,
    });
    if (refusal) throw refusal;
    return true;
  }

  private async check(
    headers: RequestHeaders,
    userId: string,
    action: PlayIntegrityActionName,
    idempotencyKey: string | undefined,
  ): Promise<CheckResult> {
    const token = readHeader(headers, 'x-play-integrity-token');
    const nonce = readHeader(headers, 'x-play-integrity-nonce');
    if (!token && !nonce) {
      return { outcome: 'missing', reasons: [], riskSignals: [] };
    }

    const malformed: PlayIntegrityReason[] = [];
    if (!token || token.length > MAX_TOKEN_LENGTH) {
      malformed.push('TOKEN_MALFORMED');
    }
    if (!nonce || !NONCE_SHAPE.test(nonce)) malformed.push('NONCE_MALFORMED');
    if (malformed.length > 0) {
      return { outcome: 'fail', reasons: malformed, riskSignals: [] };
    }

    let consumed: Awaited<ReturnType<PlayIntegrityChallengeService['consume']>>;
    try {
      consumed = await this.challenges.consume({
        nonce,
        userId,
        action,
        idempotencyKey,
      });
    } catch {
      return {
        outcome: 'outage',
        reasons: ['NONCE_STORE_UNAVAILABLE'],
        riskSignals: [],
      };
    }
    if (consumed.ok === false) {
      return { outcome: 'fail', reasons: [consumed.reason], riskSignals: [] };
    }

    const decoded = await this.decoder.decode(token);
    if (decoded.ok === false) {
      if (decoded.failure === 'token_invalid') {
        return {
          outcome: 'fail',
          reasons: ['TOKEN_INVALID'],
          riskSignals: [],
          decodeMs: decoded.decodeMs,
        };
      }
      return {
        outcome: 'outage',
        reasons: [
          decoded.failure === 'unconfigured'
            ? 'DECODER_UNCONFIGURED'
            : 'DECODER_UNAVAILABLE',
        ],
        riskSignals: [],
        decodeMs: decoded.decodeMs,
      };
    }

    const evaluation = evaluatePlayIntegrityVerdict(decoded.payload, {
      packageName: PLAY_INTEGRITY_PACKAGE_NAME,
      nonce,
      challengeCreatedAt: consumed.challengeCreatedAt,
      now: new Date(),
      certDigests: playIntegrityCertDigests(),
    });
    const blocking = playIntegrityBlockSignals().signals;
    const failed =
      evaluation.reasons.length > 0 ||
      evaluation.riskSignals.some((signal) => blocking.has(signal));
    return {
      outcome: failed ? 'fail' : 'pass',
      reasons: evaluation.reasons,
      riskSignals: evaluation.riskSignals,
      remediation: failed
        ? selectPlayIntegrityRemediation(evaluation, blocking)
        : undefined,
      decodeMs: decoded.decodeMs,
      signals: evaluation.signals,
    };
  }

  /** The exception this mode raises for this result, if any. */
  private refusal(
    mode: Exclude<PlayIntegrityMode, 'off'>,
    result: CheckResult,
    tokenOptional: boolean,
  ) {
    if (mode === 'shadow') return undefined;
    switch (result.outcome) {
      case 'fail':
        return playIntegrityFailedException(result.remediation);
      case 'missing':
        return mode === 'require' && !tokenOptional
          ? playIntegrityRequiredException()
          : undefined;
      case 'outage':
        return mode === 'require'
          ? playIntegrityUnavailableException()
          : undefined;
      default:
        return undefined;
    }
  }

  /** Fire and forget: a verdict row must never delay or decide a withdrawal. */
  private recordQuietly(
    entry: Parameters<PlayIntegrityVerdictRecorder['record']>[0],
  ): void {
    try {
      void Promise.resolve(this.recorder.record(entry)).catch(() => undefined);
    } catch {
      // The recorder already resolves on every failure; this is belt and braces.
    }
  }
}
