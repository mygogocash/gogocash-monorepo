import {
  PLAY_INTEGRITY_CHALLENGE_COLLECTION,
  PLAY_INTEGRITY_CHALLENGE_TTL_MS,
  PlayIntegrityChallengeSchema,
} from './play-integrity-challenge.schema';
import {
  PLAY_INTEGRITY_VERDICT_COLLECTION,
  PLAY_INTEGRITY_VERDICT_RETENTION_MS,
  PlayIntegrityVerdictSchema,
} from './play-integrity-verdict.schema';

type IndexRow = [Record<string, unknown>, Record<string, unknown>];

function indexesByName(schema: { indexes(): unknown[] }) {
  return Object.fromEntries(
    (schema.indexes() as IndexRow[]).map(([fields, options]) => [
      (options.name as string) ?? JSON.stringify(fields),
      { fields, options },
    ]),
  );
}

/** Field names that would mean a token, nonce or device identifier leaked in. */
const FORBIDDEN_FIELD =
  /token|^nonce$|nonce_raw|digest|certificate|device_id|recall|payload|raw/i;

function allPaths(schema: {
  paths: Record<string, unknown>;
  path(name: string): { schema?: { paths: Record<string, unknown> } };
}): string[] {
  return Object.keys(schema.paths).flatMap((path) => {
    const nested = schema.path(path)?.schema;
    return nested
      ? Object.keys(nested.paths).map((inner) => `${path}.${inner}`)
      : [path];
  });
}

describe('PlayIntegrityChallengeSchema', () => {
  it('lives in its own new collection with a 5-minute validity', () => {
    expect(PLAY_INTEGRITY_CHALLENGE_COLLECTION).toBe(
      'play_integrity_challenges',
    );
    expect(PLAY_INTEGRITY_CHALLENGE_TTL_MS).toBe(5 * 60_000);
  });

  it('keeps autoIndex ON so the unique and TTL indexes exist before the first challenge', () => {
    expect(PlayIntegrityChallengeSchema.get('autoIndex')).not.toBe(false);
  });

  it('declares a unique nonce hash, a TTL on expires_at, and a user index for erasure', () => {
    const byName = indexesByName(PlayIntegrityChallengeSchema);
    expect(byName.uniq_play_integrity_challenge_nonce_hash.fields).toEqual({
      nonce_hash: 1,
    });
    expect(byName.uniq_play_integrity_challenge_nonce_hash.options.unique).toBe(
      true,
    );
    expect(byName.ttl_play_integrity_challenge_expires_at.fields).toEqual({
      expires_at: 1,
    });
    expect(
      byName.ttl_play_integrity_challenge_expires_at.options.expireAfterSeconds,
    ).toBe(0);
    expect(byName.play_integrity_challenge_user.fields).toEqual({ user_id: 1 });
  });

  it('stores the nonce hash only — never the nonce', () => {
    const paths = allPaths(PlayIntegrityChallengeSchema as never);
    expect(paths).toEqual(
      expect.arrayContaining([
        'nonce_hash',
        'user_id',
        'action',
        'idempotency_key',
        'status',
        'expires_at',
        'consumed_at',
        'createdAt',
        'updatedAt',
      ]),
    );
    expect(paths.filter((path) => path !== 'nonce_hash')).not.toEqual(
      expect.arrayContaining([expect.stringMatching(FORBIDDEN_FIELD)]),
    );
  });

  it('restricts status to issued|consumed and action to the known list', () => {
    expect(
      (
        PlayIntegrityChallengeSchema.path('status') as unknown as {
          enumValues: string[];
        }
      ).enumValues,
    ).toEqual(['issued', 'consumed']);
    expect(
      (
        PlayIntegrityChallengeSchema.path('action') as unknown as {
          enumValues: string[];
        }
      ).enumValues,
    ).toContain('withdraw.bank_transfer');
  });
});

describe('PlayIntegrityVerdictSchema', () => {
  it('lives in its own new collection with a 90-day retention', () => {
    expect(PLAY_INTEGRITY_VERDICT_COLLECTION).toBe('play_integrity_verdicts');
    expect(PLAY_INTEGRITY_VERDICT_RETENTION_MS).toBe(90 * 24 * 60 * 60 * 1000);
  });

  it('keeps autoIndex ON and declares the TTL and per-user timeline indexes', () => {
    expect(PlayIntegrityVerdictSchema.get('autoIndex')).not.toBe(false);
    const byName = indexesByName(PlayIntegrityVerdictSchema);
    expect(byName.ttl_play_integrity_verdict_expires_at.fields).toEqual({
      expires_at: 1,
    });
    expect(
      byName.ttl_play_integrity_verdict_expires_at.options.expireAfterSeconds,
    ).toBe(0);
    expect(byName.play_integrity_verdict_user_created.fields).toEqual({
      user_id: 1,
      createdAt: -1,
    });
  });

  it('records labels and outcomes only — no token, nonce, digest or device identifier', () => {
    const paths = allPaths(PlayIntegrityVerdictSchema as never);
    expect(paths).toEqual(
      expect.arrayContaining([
        'user_id',
        'action',
        'idempotency_key',
        'mode',
        'outcome',
        'blocked',
        'reasons',
        'risk_signals',
        'remediation',
        'client_error_code',
        'decode_ms',
        'expires_at',
        'signals.app_recognition',
        'signals.app_version_code',
        'signals.cert_match',
        'signals.device_labels',
        'signals.device_activity_level',
        'signals.sdk_version',
        'signals.licensing',
        'signals.play_protect',
        'signals.apps_detected',
        'signals.location_spoofing',
        'signals.is_testing_response',
      ]),
    );
    expect(paths).not.toEqual(
      expect.arrayContaining([expect.stringMatching(FORBIDDEN_FIELD)]),
    );
  });

  it('restricts outcome and mode to their closed sets', () => {
    expect(
      (
        PlayIntegrityVerdictSchema.path('outcome') as unknown as {
          enumValues: string[];
        }
      ).enumValues,
    ).toEqual(['pass', 'fail', 'missing', 'outage']);
    expect(
      (
        PlayIntegrityVerdictSchema.path('mode') as unknown as {
          enumValues: string[];
        }
      ).enumValues,
    ).toEqual(['shadow', 'enforce', 'require']);
  });
});
