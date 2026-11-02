/**
 * Query params that identify a person or carry a credential: the same list as
 * the native Observe `filteredParams` in app/_layout.tsx (#2248). Invite links
 * land as `/?referral_id=<userId>`, and autocapture/$pageleave/heatmaps attach
 * the full page URL, so without this the inviter's id reached PostHog and stuck
 * in `$initial_*` person properties.
 */
export const SENSITIVE_URL_PARAMS = [
  "access_token",
  "callbackUrl",
  "code",
  "email",
  "id_token",
  "liff.state",
  "oobCode",
  "phone",
  "referral_id",
  "refresh_token",
  "state",
  "tgWebAppData",
  "token",
];

export function scrubUrl(value: unknown): unknown {
  if (typeof value !== "string" || !/[?#]/.test(value)) {
    return value;
  }
  try {
    const url = new URL(value);
    let changed = false;
    // The fragment carries credentials too: Telegram Mini Apps put their signed
    // sign-in payload there (`#tgWebAppData=…`, see auth/telegramMiniApp.ts),
    // and OAuth implicit flows return tokens there. Nothing GoGoCash analyses
    // lives in the fragment, so it is dropped whole rather than by name.
    if (url.hash) {
      url.hash = "";
      changed = true;
    }
    for (const key of SENSITIVE_URL_PARAMS) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    return changed ? url.toString() : value;
  } catch {
    return value;
  }
}
