/**
 * Who invited you.
 *
 * Founder decision 2026-08-31: an invited friend landing on the web app sees
 * the inviter's profile picture and username — no reward promise, no counts.
 * The whole thing is decoration: it must never block, slow or break a sign-up,
 * so every failure path here returns null and the form renders as normal.
 */

export interface ReferrerCard {
  avatarUrl: string | null;
  username: string;
}

export async function fetchReferrerCard({
  apiUrl,
  fetchImpl = fetch,
  referralId,
}: {
  apiUrl: string;
  fetchImpl?: typeof fetch;
  /** The pending invite code, from `peekPendingReferralId()`. */
  referralId: string | null | undefined;
}): Promise<ReferrerCard | null> {
  const code = referralId?.trim();
  if (!code) {
    return null;
  }

  const base = apiUrl.replace(/\/+$/, "");
  // Encoded, not interpolated: this value arrives from a URL a stranger
  // controls, and it is going into a path segment.
  const url = `${base}/user/referrer/${encodeURIComponent(code)}`;

  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
      method: "GET",
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as {
      referrer?: { avatar_url?: unknown; username?: unknown } | null;
    };
    const username =
      typeof payload?.referrer?.username === "string"
        ? payload.referrer.username.trim()
        : "";
    // A card with no name is worse than no card: a bare avatar next to a
    // sign-up form reads as a rendering fault, not an invitation.
    if (!username) {
      return null;
    }
    const avatarUrl =
      typeof payload.referrer?.avatar_url === "string" &&
      payload.referrer.avatar_url.trim()
        ? payload.referrer.avatar_url.trim()
        : null;
    return { avatarUrl, username };
  } catch {
    // Offline, rate-limited, malformed — all the same to the friend in front of
    // the form: no card, and nothing in their way.
    return null;
  }
}
