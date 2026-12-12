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
  | 'undecodable_field'
  | 'repeated_field'
  | 'mismatch'
  | 'foreign_ad_unit'
  | 'no_permit';

/** The parameters Google documents before `signature=`. */
const DOCUMENTED_FIELDS: ReadonlySet<string> = new Set([
  'ad_network',
  'ad_unit',
  'custom_data',
  'reward_amount',
  'reward_item',
  'timestamp',
  'transaction_id',
  'user_id',
]);

export class RewardedAdsSsvError extends Error {
  readonly code: RewardedAdsSsvErrorCode;
  /**
   * For the refusal of one field, its name when Google documents it, else
   * `other` (`fieldLabel`); null otherwise. Never a value, so it is safe to
   * log.
   */
  readonly field: string | null;
  constructor(
    code: RewardedAdsSsvErrorCode,
    message: string,
    field: string | null = null,
  ) {
    super(message);
    this.name = 'RewardedAdsSsvError';
    this.code = code;
    this.field = field;
  }
}

/** A field's name as a refusal reports it: one Google documents, else `other`. */
function fieldLabel(name: string | null): string {
  return name !== null && DOCUMENTED_FIELDS.has(name) ? name : 'other';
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
 * The callback's fields, split as the text as sent splits: on '&', then on
 * each pair's first '=', each name and value then percent-decoded as UTF-8
 * with a '+' left a plus.
 *
 * - When the decoded text is the one that verified, a name or value that
 *   decodes to an '&' or an '=' is refused (`ambiguous_field`): the decoded
 *   text would split into other fields than the ones read here. Permit ids
 *   and member ids never hold one. When the text as sent verified, its
 *   fields already split on the bytes Google signed, so such a value is
 *   read as it decodes.
 * - A name or value that does not decode is refused (`undecodable_field`).
 *   Google sends none, and in the decoded form none can occur.
 * - A repeated name is refused (`repeated_field`) in either form. Google
 *   never sends one, and when Google signs the decoded text, a field a
 *   client put inside custom_data ("%26transaction_id%3D…") shows as a
 *   second copy once the query is sent back un-escaped, which then
 *   verifies as sent.
 */
function signedFields(
  content: string,
  form: RewardedSsvSignedForm,
): Map<string, string> {
  const fields = new Map<string, string>();
  for (const pair of content.split('&')) {
    if (!pair) continue;
    const at = pair.indexOf('=');
    const name = fieldText(at === -1 ? pair : pair.slice(0, at), form, null);
    const value = fieldText(at === -1 ? '' : pair.slice(at + 1), form, name);
    if (fields.has(name)) {
      throw new RewardedAdsSsvError(
        'repeated_field',
        'SSV callback repeats a field.',
        fieldLabel(name),
      );
    }
    fields.set(name, value);
  }
  return fields;
}

/**
 * One name or value of a pair, decoded. `name` is the pair's decoded name
 * when `text` is its value, and null when `text` is the name itself.
 */
function fieldText(
  text: string,
  form: RewardedSsvSignedForm,
  name: string | null,
): string {
  const decoded = percentDecoded(text);
  if (decoded === null) {
    throw new RewardedAdsSsvError(
      'undecodable_field',
      'SSV callback has a field that does not percent-decode.',
      fieldLabel(name),
    );
  }
  if (form === 'decoded' && (decoded.includes('&') || decoded.includes('='))) {
    throw new RewardedAdsSsvError(
      'ambiguous_field',
      'SSV callback has a field that splits differently once decoded.',
      fieldLabel(name),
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
 * read, so a refusal of the fields still shows it. `signedFields` says
 * which fields are refused in each form.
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

  const fields = signedFields(content, form);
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
