import { createVerify } from 'node:crypto';

export const ADMOB_SSV_KEYS_URL =
  'https://www.gstatic.com/admob/reward/verifier-keys.json';

const SIGNATURE_PARAM_NAME = 'signature=';
const KEY_ID_PARAM_NAME = 'key_id=';

export type RewardedAdsSsvErrorCode =
  | 'invalid_signature'
  | 'unknown_key'
  | 'missing_field'
  | 'mismatch'
  | 'foreign_ad_unit'
  | 'no_permit';

export class RewardedAdsSsvError extends Error {
  readonly code: RewardedAdsSsvErrorCode;
  constructor(code: RewardedAdsSsvErrorCode, message: string) {
    super(message);
    this.name = 'RewardedAdsSsvError';
    this.code = code;
  }
}

export type VerifiedRewardedSsv = {
  ad_network?: string;
  ad_unit?: string;
  custom_data: string;
  reward_amount?: string;
  reward_item?: string;
  timestamp?: string;
  transaction_id: string;
  user_id: string;
  key_id: string;
};

export function extractSsvQueryString(req: {
  originalUrl?: string;
  url?: string;
  rawBody?: Buffer;
  body?: unknown;
  query?: unknown;
}): string {
  const url = req.originalUrl || req.url || '';
  const qIndex = url.indexOf('?');
  if (qIndex >= 0) return url.slice(qIndex + 1);
  if (Buffer.isBuffer(req.rawBody) && req.rawBody.length > 0) {
    return req.rawBody.toString('utf8');
  }
  if (typeof req.body === 'string' && req.body.length > 0) return req.body;
  return '';
}

function decodeAdMobSignature(value: string): Buffer {
  return Buffer.from(value, 'base64url');
}

function requiredParam(params: URLSearchParams, name: string): string {
  const value = params.get(name);
  if (!value) {
    throw new RewardedAdsSsvError(
      'missing_field',
      `SSV callback is missing ${name}.`,
    );
  }
  return value;
}

export function parseAdMobVerifierKeys(body: unknown): Map<string, string> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return new Map();
  }
  const rawKeys = (body as { keys?: unknown }).keys;
  if (!Array.isArray(rawKeys)) return new Map();
  const keys = new Map<string, string>();
  for (const entry of rawKeys) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const keyId = (entry as { keyId?: unknown }).keyId;
    const pem = (entry as { pem?: unknown }).pem;
    if (
      keyId == null ||
      typeof pem !== 'string' ||
      !pem.includes('PUBLIC KEY')
    ) {
      continue;
    }
    keys.set(String(keyId), pem);
  }
  return keys;
}

export function verifyRewardedSsvCallback(input: {
  queryString: string;
  publicKeyPemForKeyId: (keyId: string) => string | null;
}): VerifiedRewardedSsv {
  const queryString = input.queryString;
  if (!queryString) {
    throw new RewardedAdsSsvError(
      'missing_field',
      'SSV callback query is missing.',
    );
  }
  const signatureIndex = queryString.indexOf(SIGNATURE_PARAM_NAME);
  if (signatureIndex < 1) {
    throw new RewardedAdsSsvError(
      'missing_field',
      'SSV callback is missing a signature.',
    );
  }
  const content = queryString.slice(0, signatureIndex - 1);
  const signatureAndKey = queryString.slice(signatureIndex);
  const keyIdIndex = signatureAndKey.indexOf(KEY_ID_PARAM_NAME);
  if (keyIdIndex < 1) {
    throw new RewardedAdsSsvError(
      'missing_field',
      'SSV callback is missing key_id.',
    );
  }
  const signature = signatureAndKey.slice(
    SIGNATURE_PARAM_NAME.length,
    keyIdIndex - 1,
  );
  const keyId = signatureAndKey.slice(keyIdIndex + KEY_ID_PARAM_NAME.length);
  if (!signature || !keyId) {
    throw new RewardedAdsSsvError(
      'invalid_signature',
      'SSV callback signature is malformed.',
    );
  }

  const pem = input.publicKeyPemForKeyId(keyId);
  if (!pem) {
    throw new RewardedAdsSsvError(
      'unknown_key',
      `SSV callback key_id ${keyId} is not a trusted AdMob key.`,
    );
  }

  let valid = false;
  try {
    const signatureBytes = decodeAdMobSignature(signature);
    const verifier = createVerify('SHA256');
    verifier.update(content, 'utf8');
    verifier.end();
    valid = verifier.verify({ key: pem, dsaEncoding: 'der' }, signatureBytes);
  } catch {
    throw new RewardedAdsSsvError(
      'invalid_signature',
      'SSV callback signature is invalid.',
    );
  }
  if (!valid) {
    throw new RewardedAdsSsvError(
      'invalid_signature',
      'SSV callback signature is invalid.',
    );
  }

  const params = new URLSearchParams(content);
  if (!params.get('custom_data') || !params.get('user_id')) {
    // Signed by Google but carrying no permit: the AdMob console's Verify URL
    // check (its User ID and Custom data fields are optional) or an app that
    // sets no SSV options. Nothing can mint from it, and a retry cannot help.
    throw new RewardedAdsSsvError(
      'no_permit',
      'SSV callback carries no permit.',
    );
  }
  return {
    ad_network: params.get('ad_network') ?? undefined,
    ad_unit: params.get('ad_unit') ?? undefined,
    custom_data: requiredParam(params, 'custom_data'),
    reward_amount: params.get('reward_amount') ?? undefined,
    reward_item: params.get('reward_item') ?? undefined,
    timestamp: params.get('timestamp') ?? undefined,
    transaction_id: requiredParam(params, 'transaction_id'),
    user_id: requiredParam(params, 'user_id'),
    key_id: keyId,
  };
}
