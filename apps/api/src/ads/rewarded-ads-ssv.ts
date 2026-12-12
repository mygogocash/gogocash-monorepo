import { createVerify } from 'node:crypto';

export const ADMOB_SSV_KEYS_URL =
  'https://www.gstatic.com/admob/reward/verifier-keys.json';

const SIGNATURE_PARAM_NAME = 'signature=';
const KEY_ID_PARAM_NAME = 'key_id=';

export type RewardedAdsSsvErrorCode =
  | 'invalid_signature'
  | 'unknown_key'
  | 'missing_field'
  | 'ambiguous_field'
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

/**
 * The text a callback's signature verified: the query before `&signature=`
 * as it arrived (`raw`), or that text with its %XX escapes decoded as UTF-8
 * and each '+' left a plus (`decoded`). The decoded form is the one Google's
 * reference verifier checks (Tink's RewardedAdsVerifier reads
 * java.net.URI.getQuery()), so a callback carrying a value Google sends
 * percent-encoded is signed over its decoded text.
 */
export type RewardedSsvSignedForm = 'raw' | 'decoded';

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

/** True when `signature` is the key's ECDSA P-256 SHA-256 signature of `text`. */
function signatureCovers(
  pem: string,
  signature: Buffer,
  text: string,
): boolean {
  try {
    const verifier = createVerify('SHA256');
    verifier.update(text, 'utf8');
    verifier.end();
    return verifier.verify({ key: pem, dsaEncoding: 'der' }, signature);
  } catch {
    return false;
  }
}

/** `text` with its %XX escapes decoded as UTF-8 and '+' kept; null when one does not decode. */
function percentDecoded(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/**
 * The callback's fields as the text its signature verified reads them:
 * split on '&', then on each pair's first '=', each name and value
 * percent-decoded as UTF-8 with a '+' left a plus. A name or value that
 * does not decode, or that decodes to an '&' or an '=', is refused
 * (`ambiguous_field`), in either form: the text as sent and its decoded
 * form would split into different fields, so the fields read here could
 * differ from the ones the signature covered. Permit ids and member ids
 * never hold one. The first of a repeated name counts.
 */
function signedFields(content: string): Map<string, string> {
  const fields = new Map<string, string>();
  for (const pair of content.split('&')) {
    if (!pair) continue;
    const at = pair.indexOf('=');
    const name = decodedField(at === -1 ? pair : pair.slice(0, at));
    const value = decodedField(at === -1 ? '' : pair.slice(at + 1));
    if (!fields.has(name)) fields.set(name, value);
  }
  return fields;
}

function decodedField(text: string): string {
  const decoded = percentDecoded(text);
  if (decoded === null || decoded.includes('&') || decoded.includes('=')) {
    throw new RewardedAdsSsvError(
      'ambiguous_field',
      'SSV callback has a field that does not read one way.',
    );
  }
  return decoded;
}

function requiredField(fields: Map<string, string>, name: string): string {
  const value = fields.get(name);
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

/**
 * Verifies an AdMob SSV callback and reads its fields. The signature is
 * checked over the query before `&signature=` as it arrived; when that
 * fails and the text holds a %XX escape, over its decoded form, as Google's
 * reference verifier reads it (`RewardedSsvSignedForm`).
 * `onSignatureVerified` is told which form verified, before the fields are
 * read, so a refusal of the fields still shows it. A field that does not
 * read one way is refused in either form (`ambiguous_field`).
 */
export function verifyRewardedSsvCallback(input: {
  queryString: string;
  publicKeyPemForKeyId: (keyId: string) => string | null;
  onSignatureVerified?: (form: RewardedSsvSignedForm) => void;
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

  const signatureBytes = decodeAdMobSignature(signature);
  let form: RewardedSsvSignedForm | null = signatureCovers(
    pem,
    signatureBytes,
    content,
  )
    ? 'raw'
    : null;
  if (form === null && content.includes('%')) {
    const decoded = percentDecoded(content);
    if (decoded !== null && signatureCovers(pem, signatureBytes, decoded)) {
      form = 'decoded';
    }
  }
  if (form === null) {
    throw new RewardedAdsSsvError(
      'invalid_signature',
      'SSV callback signature is invalid.',
    );
  }
  input.onSignatureVerified?.(form);

  const fields = signedFields(content);
  if (!fields.get('custom_data') || !fields.get('user_id')) {
    // Signed by Google but carrying no permit: the AdMob console's Verify URL
    // check (its User ID and Custom data fields are optional) or an app that
    // sets no SSV options. Nothing can mint from it, and a retry cannot help.
    throw new RewardedAdsSsvError(
      'no_permit',
      'SSV callback carries no permit.',
    );
  }
  return {
    ad_network: fields.get('ad_network'),
    ad_unit: fields.get('ad_unit'),
    custom_data: requiredField(fields, 'custom_data'),
    reward_amount: fields.get('reward_amount'),
    reward_item: fields.get('reward_item'),
    timestamp: fields.get('timestamp'),
    transaction_id: requiredField(fields, 'transaction_id'),
    user_id: requiredField(fields, 'user_id'),
    key_id: keyId,
  };
}
