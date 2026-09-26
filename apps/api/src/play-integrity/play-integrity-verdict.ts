/**
 * Play Integrity verdict evaluation — pure, no I/O.
 *
 * Input is Google's decoded `tokenPayloadExternal`, treated as UNTRUSTED
 * shape: every field is optional, every enum may be a value Google adds
 * tomorrow (Console opt-ins take effect in production immediately, before any
 * deploy). Nothing unknown ever counts as a pass, and nothing unknown throws.
 */

export const PLAY_INTEGRITY_PACKAGE_NAME = 'co.gogocash.app';

/** Findings in the verdict itself that block in enforce and require. */
export const PLAY_INTEGRITY_VERDICT_REASONS = [
  'NONCE_MISMATCH',
  'PACKAGE_MISMATCH',
  'TIMESTAMP_OUT_OF_WINDOW',
  'APP_NOT_PLAY_RECOGNIZED',
  'CERT_MISMATCH',
  'APP_UNLICENSED',
  'DEVICE_INTEGRITY_MISSING',
  'TESTING_RESPONSE',
] as const;

/** Failures the guard finds before or instead of a verdict. */
export const PLAY_INTEGRITY_GUARD_REASONS = [
  'NONCE_INVALID',
  'NONCE_BINDING_MISMATCH',
  'NONCE_MALFORMED',
  'TOKEN_MALFORMED',
  'TOKEN_INVALID',
] as const;

/**
 * Why a check could not be completed. Recorded with outcome `outage`, never
 * `fail`: an outage on our side or Google's says nothing about the device.
 */
export const PLAY_INTEGRITY_OUTAGE_REASONS = [
  'DECODER_UNCONFIGURED',
  'DECODER_UNAVAILABLE',
  'NONCE_STORE_UNAVAILABLE',
] as const;

/** Recorded always; block only when listed in PLAY_INTEGRITY_BLOCK_SIGNALS. */
export const PLAY_INTEGRITY_RISK_SIGNALS = [
  'LICENSING_UNEVALUATED',
  'PLAY_PROTECT_HIGH_RISK',
  'PLAY_PROTECT_MEDIUM_RISK',
  'PLAY_PROTECT_OFF',
  'PLAY_PROTECT_NO_DATA',
  'PLAY_PROTECT_UNEVALUATED',
  'APP_ACCESS_CONTROLLING',
  'APP_ACCESS_CAPTURING',
  'APP_ACCESS_OVERLAYS',
  'DEVICE_ACTIVITY_HIGH',
  'DEVICE_ACTIVITY_ELEVATED',
  'STRONG_INTEGRITY_MISSING',
] as const;

/**
 * Risk signals that are recorded and never block, whatever the block list
 * says. Overlays have no remediation dialog, and most real phones lack strong
 * (hardware-backed, recently patched) integrity.
 */
export const PLAY_INTEGRITY_RECORD_ONLY_SIGNALS: ReadonlySet<string> = new Set([
  'APP_ACCESS_OVERLAYS',
  'STRONG_INTEGRITY_MISSING',
]);

/**
 * Google Play remediation dialogs, in selection priority. The client maps
 * each to its IntegrityDialogTypeCode.
 */
export const PLAY_INTEGRITY_REMEDIATIONS = [
  'GET_LICENSED',
  'GET_INTEGRITY',
  'CLOSE_ALL_ACCESS_RISK',
  'CLOSE_UNKNOWN_ACCESS_RISK',
  'GET_STRONG_INTEGRITY',
] as const;

export type PlayIntegrityVerdictReason =
  (typeof PLAY_INTEGRITY_VERDICT_REASONS)[number];
export type PlayIntegrityGuardReason =
  (typeof PLAY_INTEGRITY_GUARD_REASONS)[number];
export type PlayIntegrityOutageReason =
  (typeof PLAY_INTEGRITY_OUTAGE_REASONS)[number];
export type PlayIntegrityReason =
  | PlayIntegrityVerdictReason
  | PlayIntegrityGuardReason
  | PlayIntegrityOutageReason;
export type PlayIntegrityRiskSignal =
  (typeof PLAY_INTEGRITY_RISK_SIGNALS)[number];
export type PlayIntegrityRemediation =
  (typeof PLAY_INTEGRITY_REMEDIATIONS)[number];

export function isPlayIntegrityRiskSignal(
  value: unknown,
): value is PlayIntegrityRiskSignal {
  return (
    typeof value === 'string' &&
    (PLAY_INTEGRITY_RISK_SIGNALS as readonly string[]).includes(value)
  );
}

export function isPlayIntegrityRemediation(
  value: unknown,
): value is PlayIntegrityRemediation {
  return (
    typeof value === 'string' &&
    (PLAY_INTEGRITY_REMEDIATIONS as readonly string[]).includes(value)
  );
}

export type PlayIntegrityExpected = {
  packageName: string;
  nonce: string;
  challengeCreatedAt: Date;
  now: Date;
  certDigests: readonly string[];
};

export type PlayIntegrityRecordedSignals = {
  app_recognition?: string;
  app_version_code?: string;
  cert_match?: boolean;
  device_labels: string[];
  device_activity_level?: string;
  sdk_version?: number;
  licensing?: string;
  play_protect?: string;
  apps_detected: string[];
  location_spoofing: string[];
  is_testing_response?: boolean;
};

export type PlayIntegrityEvaluation = {
  reasons: PlayIntegrityVerdictReason[];
  riskSignals: PlayIntegrityRiskSignal[];
  remediations: Partial<
    Record<
      PlayIntegrityVerdictReason | PlayIntegrityRiskSignal,
      PlayIntegrityRemediation
    >
  >;
  signals: PlayIntegrityRecordedSignals;
};

/** Allowed clock skew between Google's timestamp and ours. */
const TIMESTAMP_SKEW_MS = 60_000;
/** Matches the challenge lifetime: a token older than its nonce is stale. */
const TIMESTAMP_MAX_AGE_MS = 5 * 60_000 + TIMESTAMP_SKEW_MS;
/** Unknown values are recorded verbatim but bounded. */
const MAX_RECORDED_STRING = 64;
const MAX_RECORDED_ITEMS = 16;

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;
}

function boundedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0
    ? value.slice(0, MAX_RECORDED_STRING)
    : undefined;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

function boundedList(value: unknown): string[] {
  return stringList(value)
    .slice(0, MAX_RECORDED_ITEMS)
    .map((item) => item.slice(0, MAX_RECORDED_STRING));
}

function stripPadding(value: string): string {
  return value.trim().replace(/=+$/, '');
}

/** base64 and base64url spell the same digest two ways; compare one form. */
function normalizeDigest(value: string): string {
  return stripPadding(value).replace(/\+/g, '-').replace(/\//g, '_');
}

/**
 * `timestampMillis` is an int64, which Google serializes as a JSON STRING.
 *
 * The classic-request docs describe it as milliseconds but show a 10-digit
 * sample ("1617893780"), which is seconds. Anything below 1e12 (Sep 2001 in
 * ms) cannot be a real millisecond timestamp, so it is read as seconds.
 */
function timestampMillis(value: unknown): number | undefined {
  let parsed: number;
  if (typeof value === 'string' && /^\d{1,16}$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0
  ) {
    parsed = value;
  } else {
    return undefined;
  }
  return parsed < 1e12 ? parsed * 1000 : parsed;
}

function accessRemediation(entries: string[]): PlayIntegrityRemediation {
  return entries.every((entry) => entry.startsWith('UNKNOWN_'))
    ? 'CLOSE_UNKNOWN_ACCESS_RISK'
    : 'CLOSE_ALL_ACCESS_RISK';
}

/**
 * Evaluate a decoded verdict against what this challenge expected.
 *
 * Hard reasons come back in PLAY_INTEGRITY_VERDICT_REASONS order and risk
 * signals in PLAY_INTEGRITY_RISK_SIGNALS order, so records are comparable.
 * The recorded `signals` are coarse labels only — never the nonce, the
 * certificate digests, or anything that could identify a device (Play
 * Integrity terms §3 forbid fingerprinting or tracking users or devices).
 */
export function evaluatePlayIntegrityVerdict(
  payload: unknown,
  expected: PlayIntegrityExpected,
): PlayIntegrityEvaluation {
  const root = asRecord(payload) ?? {};
  const requestDetails = asRecord(root.requestDetails) ?? {};
  const appIntegrity = asRecord(root.appIntegrity);
  const deviceIntegrity = asRecord(root.deviceIntegrity) ?? {};
  const accountDetails = asRecord(root.accountDetails) ?? {};
  const environmentDetails = asRecord(root.environmentDetails);
  const testingDetails = asRecord(root.testingDetails) ?? {};

  const reasons = new Set<PlayIntegrityVerdictReason>();
  const riskSignals = new Set<PlayIntegrityRiskSignal>();
  const remediations: PlayIntegrityEvaluation['remediations'] = {};

  // Nonce — the binding to our single-use challenge.
  const expectedNonce = stripPadding(expected.nonce ?? '');
  const verdictNonce =
    typeof requestDetails.nonce === 'string'
      ? stripPadding(requestDetails.nonce)
      : '';
  if (!expectedNonce || verdictNonce !== expectedNonce) {
    reasons.add('NONCE_MISMATCH');
  }

  // Package — appIntegrity only. requestPackageName is what the calling app
  // claimed and Google says it can be spoofed, so it decides nothing.
  const recognition = appIntegrity?.appRecognitionVerdict;
  const playRecognized = recognition === 'PLAY_RECOGNIZED';
  if (typeof appIntegrity?.packageName === 'string') {
    if (appIntegrity.packageName !== expected.packageName) {
      reasons.add('PACKAGE_MISMATCH');
    }
  } else if (playRecognized) {
    reasons.add('PACKAGE_MISMATCH');
  }

  // Freshness.
  const now = expected.now.getTime();
  const issuedAt = expected.challengeCreatedAt.getTime();
  const stamp = timestampMillis(requestDetails.timestampMillis);
  if (
    stamp === undefined ||
    stamp < issuedAt - TIMESTAMP_SKEW_MS ||
    stamp > now + TIMESTAMP_SKEW_MS ||
    stamp < now - TIMESTAMP_MAX_AGE_MS
  ) {
    reasons.add('TIMESTAMP_OUT_OF_WINDOW');
  }

  // App recognition.
  if (!playRecognized) {
    reasons.add('APP_NOT_PLAY_RECOGNIZED');
    if (recognition === 'UNRECOGNIZED_VERSION') {
      remediations.APP_NOT_PLAY_RECOGNIZED = 'GET_LICENSED';
    }
  }

  // Signing certificate — only when Google evaluated the app. With UNEVALUATED
  // the digests are absent and APP_NOT_PLAY_RECOGNIZED already covers it.
  let certMatch: boolean | undefined;
  if (appIntegrity) {
    const digests = stringList(appIntegrity.certificateSha256Digest);
    const trusted = new Set(
      expected.certDigests
        .map(normalizeDigest)
        .filter((digest) => digest.length > 0),
    );
    if (digests.length > 0) {
      certMatch = digests.some((digest) =>
        trusted.has(normalizeDigest(digest)),
      );
      if (!certMatch) reasons.add('CERT_MISMATCH');
    } else if (playRecognized) {
      reasons.add('CERT_MISMATCH');
    }
  }

  // Licensing.
  const licensing = accountDetails.appLicensingVerdict;
  if (licensing === 'UNLICENSED') {
    reasons.add('APP_UNLICENSED');
    remediations.APP_UNLICENSED = 'GET_LICENSED';
  } else if (licensing !== 'LICENSED') {
    riskSignals.add('LICENSING_UNEVALUATED');
  }

  // Device integrity. MEETS_VIRTUAL_INTEGRITY (an emulator running Play
  // services) never counts, and MEETS_BASIC_INTEGRITY alone is not enough.
  const deviceLabels = stringList(deviceIntegrity.deviceRecognitionVerdict);
  if (!deviceLabels.includes('MEETS_DEVICE_INTEGRITY')) {
    reasons.add('DEVICE_INTEGRITY_MISSING');
    remediations.DEVICE_INTEGRITY_MISSING = 'GET_INTEGRITY';
  }

  // Play Console test responses carry fixed verdicts for tester accounts.
  const isTestingResponse =
    typeof testingDetails.isTestingResponse === 'boolean'
      ? testingDetails.isTestingResponse
      : undefined;
  if (isTestingResponse === true) reasons.add('TESTING_RESPONSE');

  // Opt-in environment signals. Absent means "not evaluated", never a pass or
  // a failure: sideloaded and unlicensed installs never receive them.
  const playProtect = environmentDetails?.playProtectVerdict;
  if (playProtect !== undefined && playProtect !== null) {
    switch (playProtect) {
      case 'NO_ISSUES':
        break;
      case 'HIGH_RISK':
        riskSignals.add('PLAY_PROTECT_HIGH_RISK');
        remediations.PLAY_PROTECT_HIGH_RISK = 'GET_STRONG_INTEGRITY';
        break;
      case 'MEDIUM_RISK':
        riskSignals.add('PLAY_PROTECT_MEDIUM_RISK');
        remediations.PLAY_PROTECT_MEDIUM_RISK = 'GET_STRONG_INTEGRITY';
        break;
      case 'POSSIBLE_RISK':
        // Google: "Play Protect is turned off".
        riskSignals.add('PLAY_PROTECT_OFF');
        remediations.PLAY_PROTECT_OFF = 'GET_STRONG_INTEGRITY';
        break;
      case 'NO_DATA':
        riskSignals.add('PLAY_PROTECT_NO_DATA');
        break;
      default:
        riskSignals.add('PLAY_PROTECT_UNEVALUATED');
    }
  }

  const appsDetected = stringList(
    asRecord(environmentDetails?.appAccessRiskVerdict)?.appsDetected,
  );
  const controlling = appsDetected.filter((app) =>
    app.endsWith('_CONTROLLING'),
  );
  const capturing = appsDetected.filter((app) => app.endsWith('_CAPTURING'));
  if (controlling.length > 0) {
    riskSignals.add('APP_ACCESS_CONTROLLING');
    remediations.APP_ACCESS_CONTROLLING = accessRemediation(controlling);
  }
  if (capturing.length > 0) {
    riskSignals.add('APP_ACCESS_CAPTURING');
    remediations.APP_ACCESS_CAPTURING = accessRemediation(capturing);
  }
  if (appsDetected.some((app) => app.endsWith('_OVERLAYS'))) {
    riskSignals.add('APP_ACCESS_OVERLAYS');
  }

  const activityLevel = asRecord(
    deviceIntegrity.recentDeviceActivity,
  )?.deviceActivityLevel;
  if (activityLevel === 'LEVEL_4') riskSignals.add('DEVICE_ACTIVITY_HIGH');
  if (activityLevel === 'LEVEL_3') riskSignals.add('DEVICE_ACTIVITY_ELEVATED');

  if (!deviceLabels.includes('MEETS_STRONG_INTEGRITY')) {
    riskSignals.add('STRONG_INTEGRITY_MISSING');
  }

  const versionCode = appIntegrity?.versionCode;
  const sdkVersion = asRecord(deviceIntegrity.deviceAttributes)?.sdkVersion;

  return {
    reasons: PLAY_INTEGRITY_VERDICT_REASONS.filter((reason) =>
      reasons.has(reason),
    ),
    riskSignals: PLAY_INTEGRITY_RISK_SIGNALS.filter((signal) =>
      riskSignals.has(signal),
    ),
    remediations,
    signals: {
      app_recognition: boundedString(recognition),
      app_version_code:
        typeof versionCode === 'string' && /^\d{1,19}$/.test(versionCode)
          ? versionCode
          : typeof versionCode === 'number' && Number.isInteger(versionCode)
            ? String(versionCode)
            : undefined,
      cert_match: certMatch,
      device_labels: boundedList(deviceLabels),
      device_activity_level: boundedString(activityLevel),
      sdk_version:
        typeof sdkVersion === 'number' &&
        Number.isInteger(sdkVersion) &&
        sdkVersion > 0 &&
        sdkVersion < 1000
          ? sdkVersion
          : undefined,
      licensing: boundedString(licensing),
      play_protect: boundedString(playProtect),
      apps_detected: boundedList(appsDetected),
      location_spoofing: boundedList(
        environmentDetails?.locationSpoofingRiskVerdict,
      ),
      is_testing_response: isTestingResponse,
    },
  };
}

const REMEDIATION_PRIORITY = new Map<PlayIntegrityRemediation, number>(
  PLAY_INTEGRITY_REMEDIATIONS.map((remediation, index) => [remediation, index]),
);

function bestRemediation(
  candidates: Array<PlayIntegrityRemediation | undefined>,
): PlayIntegrityRemediation | undefined {
  let best: PlayIntegrityRemediation | undefined;
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (
      best === undefined ||
      REMEDIATION_PRIORITY.get(candidate)! < REMEDIATION_PRIORITY.get(best)!
    ) {
      best = candidate;
    }
  }
  return best;
}

/**
 * The single remediation dialog a 403 may name: the best one among the hard
 * reasons, else the best one among the risk signals that actually blocked.
 * Priority: GET_LICENSED > GET_INTEGRITY > CLOSE_ALL_ACCESS_RISK >
 * CLOSE_UNKNOWN_ACCESS_RISK > GET_STRONG_INTEGRITY (CLOSE_ALL fixes everything
 * CLOSE_UNKNOWN does, so it wins when both are needed).
 */
export function selectPlayIntegrityRemediation(
  evaluation: Pick<
    PlayIntegrityEvaluation,
    'reasons' | 'riskSignals' | 'remediations'
  >,
  blocking: ReadonlySet<PlayIntegrityRiskSignal>,
): PlayIntegrityRemediation | undefined {
  const fromReasons = bestRemediation(
    evaluation.reasons.map((reason) => evaluation.remediations[reason]),
  );
  if (fromReasons) return fromReasons;
  return bestRemediation(
    evaluation.riskSignals
      .filter((signal) => blocking.has(signal))
      .map((signal) => evaluation.remediations[signal]),
  );
}
