/** The only stored media-asset fields a client may receive. */
export type PublicMediaAsset = {
  url: string;
  content_type?: string;
  uploaded_at?: Date;
};

/**
 * Allowlist projection for a stored media asset in an API response. Every
 * other field — `owner_key`, `owner_attempt_token`, `bucket`, `object_key`,
 * `sha256`, `original_name`, `provider`, `ownership` — is storage or
 * write-ownership material that stays server-side.
 */
export function toPublicMediaAsset(
  asset: unknown,
  url: unknown = (asset as { url?: unknown } | null | undefined)?.url,
): PublicMediaAsset | undefined {
  if (!asset || typeof asset !== 'object') return undefined;
  if (typeof url !== 'string' || !url) return undefined;
  const { content_type, uploaded_at } = asset as Record<string, unknown>;
  return {
    url,
    ...(typeof content_type === 'string' ? { content_type } : {}),
    ...(uploaded_at instanceof Date ? { uploaded_at } : {}),
  };
}
