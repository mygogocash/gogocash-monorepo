import { HttpException, HttpStatus } from '@nestjs/common';

export const TRACKING_LIVENESS_ERROR = {
  NOT_INVOLVE_OFFER: {
    status: HttpStatus.CONFLICT,
    code: 'NOT_INVOLVE_OFFER',
    message:
      'This brand is not on a partner network with hop probes (Involve, AccessTrade, Optimise, or Impact).',
  },
  TRACKING_LINK_UNSAFE: {
    status: HttpStatus.BAD_REQUEST,
    code: 'TRACKING_LINK_UNSAFE',
    message: 'Tracking URL is missing or not a safe http(s) link.',
  },
  TRACKING_LIVENESS_PROBES_DISABLED: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    code: 'TRACKING_LIVENESS_PROBES_DISABLED',
    message:
      'Tracking hop probes are paused. Relink and catalog sync still work.',
  },
  RELINK_NO_CANDIDATE: {
    status: HttpStatus.CONFLICT,
    code: 'RELINK_NO_CANDIDATE',
    message:
      'No unique Involve replacement (same name and shop host, or unique host).',
  },
  RELINK_AMBIGUOUS: {
    status: HttpStatus.CONFLICT,
    code: 'RELINK_AMBIGUOUS',
    message: 'Several Involve campaigns match this shop; relink refused.',
  },
  UNHIDE_HOP_NOT_MERCHANT: {
    status: HttpStatus.CONFLICT,
    code: 'UNHIDE_HOP_NOT_MERCHANT',
    message:
      'Unhide requires a live merchant hop in this request, or a superadmin override.',
  },
  UNHIDE_NOT_IN_FEED: {
    status: HttpStatus.CONFLICT,
    code: 'UNHIDE_NOT_IN_FEED',
    message:
      'This campaign is not in the current Involve feed. Relink if a unique replacement exists. A superadmin override will keep serving it and survives the next catalog sync (missing-from-feed hide skips skip_auto_hide).',
  },
  OVERRIDE_REASON_REQUIRED: {
    status: HttpStatus.BAD_REQUEST,
    code: 'OVERRIDE_REASON_REQUIRED',
    message: 'Override reason must be at least 20 characters.',
  },
  JOB_IN_PROGRESS: {
    status: HttpStatus.CONFLICT,
    code: 'JOB_IN_PROGRESS',
    message: 'A catalog tracking job is already running.',
  },
  JOB_NOT_FOUND: {
    status: HttpStatus.NOT_FOUND,
    code: 'JOB_NOT_FOUND',
    message: 'That tracking job was not found.',
  },
  TRACKING_LIVENESS_INDEX_NOT_READY: {
    status: HttpStatus.SERVICE_UNAVAILABLE,
    code: 'TRACKING_LIVENESS_INDEX_NOT_READY',
    message:
      'Tracking jobs are temporarily unavailable (in-flight unique index not ready).',
  },
} as const;

export function throwTrackingLivenessError(
  key: keyof typeof TRACKING_LIVENESS_ERROR,
  extra?: Record<string, unknown>,
): never {
  const spec = TRACKING_LIVENESS_ERROR[key];
  throw new HttpException(
    { message: spec.message, code: spec.code, ...extra },
    spec.status,
  );
}

/** Raised by the port adapter when the in-flight unique index refuses a second job. */
export class TrackingLivenessInflightJobError extends Error {
  constructor(cause?: unknown) {
    super('TRACKING_LIVENESS_JOB_IN_FLIGHT');
    this.name = 'TrackingLivenessInflightJobError';
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export function isDuplicateKeyError(err: unknown): boolean {
  return (
    !!err &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: number }).code === 11000
  );
}
