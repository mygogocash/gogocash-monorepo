/**
 * Single source of truth for the emailed brand logo.
 *
 * GH #1157: `EMAIL_LOGO_URL` named an object key that no build or deploy step
 * ever wrote, so `media.gogocash.co/email/gogocash-logo.png` 404'd in production
 * while staging happened to have a hand-uploaded copy. Every branded email
 * therefore rendered a broken-image box. The asset now lives in the repo and is
 * pushed to both buckets by `scripts/publish-email-assets.mjs`, which imports the
 * key below so the template and the publisher can never drift apart.
 */

/** Object key inside the public media bucket, appended to the CDN base URL. */
export const EMAIL_LOGO_OBJECT_KEY = 'email/gogocash-logo.png';

/** Repo-relative path of the committed source asset the publisher uploads. */
export const EMAIL_LOGO_SOURCE_PATH = 'apps/api/assets/email/gogocash-logo.png';

/**
 * Rendered box in the email header. The source asset is square, so width and
 * height match; both are emitted as attributes because Word-rendered Outlook
 * ignores CSS `width: auto`.
 */
export const LOGO_RENDER_HEIGHT_PX = 26;
export const LOGO_RENDER_WIDTH_PX = 26;
