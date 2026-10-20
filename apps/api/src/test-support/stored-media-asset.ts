/**
 * The storage and write-ownership fields a stored media asset carries
 * (`CategoryMediaAsset`, used by Brand, Offer and Category). None of them may
 * appear in a public response; `toPublicMediaAsset` keeps only `url`,
 * `content_type` and `uploaded_at`.
 */
export const INTERNAL_MEDIA_ASSET_FIELDS = [
  'provider',
  'ownership',
  'owner_key',
  'owner_attempt_token',
  'bucket',
  'object_key',
  'sha256',
  'original_name',
] as const;

/** A media asset exactly as an R2 upload command stores it. */
export function storedMediaAsset(url: string, contentType = 'image/webp') {
  return {
    provider: 'r2' as const,
    ownership: 'command-owned' as const,
    owner_key: 'owner-key-secret',
    owner_attempt_token: 'attempt-token-secret',
    url,
    bucket: 'gogocash-catalog-production',
    object_key: 'brands/acme.webp',
    sha256: 'a'.repeat(64),
    original_name: 'acme-original.png',
    content_type: contentType,
  };
}

/**
 * Every internal media-asset field name that appears as a JSON key anywhere in
 * the serialised value, plus the stored token values. Empty means the response
 * is safe to send to a client.
 */
export function internalMediaFieldsIn(value: unknown): string[] {
  const body = JSON.stringify(value) ?? '';
  const leaked: string[] = INTERNAL_MEDIA_ASSET_FIELDS.filter((field) =>
    body.includes(`"${field}":`),
  );
  for (const secret of ['owner-key-secret', 'attempt-token-secret']) {
    if (body.includes(secret)) leaked.push(secret);
  }
  return leaked;
}
