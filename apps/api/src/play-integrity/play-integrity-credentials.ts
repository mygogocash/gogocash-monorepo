/**
 * The service-account key the API decodes Play Integrity tokens with, passed
 * as the key JSON itself in PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON (single line —
 * Railway cannot mount a key file). Set it on gogocash-api only.
 *
 * Deliberately NOT FIREBASE_SERVICE_ACCOUNT_JSON: that key is worker-only and
 * carries Firebase Authentication Admin. This one needs nothing but the
 * playintegrity scope in the Cloud project linked in Play Console.
 *
 * The value is never echoed. Every failure is reported as a fixed problem code:
 * not the value, not a field from it, not the JSON parser's message (which
 * quotes the offending input).
 */
export type PlayIntegrityCredentialProblem =
  | 'unset'
  | 'invalid_json'
  | 'not_service_account'
  | 'missing_fields'
  | 'project_mismatch';

export type PlayIntegrityCredentialResult =
  | { ok: true; credentials: Record<string, unknown> }
  | { ok: false; problem: PlayIntegrityCredentialProblem };

function nonBlankString(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function readPlayIntegrityServiceAccount(
  env: NodeJS.ProcessEnv = process.env,
): PlayIntegrityCredentialResult {
  const raw = env.PLAY_INTEGRITY_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return { ok: false, problem: 'unset' };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, problem: 'invalid_json' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, problem: 'invalid_json' };
  }
  const key = parsed as Record<string, unknown>;
  if (key.type !== 'service_account') {
    return { ok: false, problem: 'not_service_account' };
  }
  if (!nonBlankString(key.client_email) || !nonBlankString(key.private_key)) {
    return { ok: false, problem: 'missing_fields' };
  }

  // A key from another project authenticates, then gets refused by Google for
  // every token — an outage that looks like a Google problem. Catch it here.
  const expectedProject = env.PLAY_INTEGRITY_GCP_PROJECT_ID?.trim();
  if (expectedProject && key.project_id !== expectedProject) {
    return { ok: false, problem: 'project_mismatch' };
  }

  return { ok: true, credentials: key };
}
