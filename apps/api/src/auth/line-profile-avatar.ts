const LINE_PROFILE_IMAGE_ORIGIN = 'https://profile.line-scdn.net';

/**
 * The avatar URL to keep from a VERIFIED LINE profile (GET /v2/profile), or
 * undefined. Only LINE's own profile-image host is accepted, so avatar_url can
 * never be pointed at our stored media or any other origin.
 */
export function lineProfileAvatarUrl(pictureUrl: unknown): string | undefined {
  if (typeof pictureUrl !== 'string') {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(pictureUrl.trim());
  } catch {
    return undefined;
  }
  if (
    parsed.origin !== LINE_PROFILE_IMAGE_ORIGIN ||
    parsed.username ||
    parsed.password
  ) {
    return undefined;
  }
  return parsed.toString();
}
