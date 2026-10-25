import type { StoredMediaReadScope } from 'src/media/stored-media.service';
import { PDPA_EXPORT_OBJECT_PREFIX } from 'src/pdpa/pdpa-export.service';

/**
 * What GET /admin/stored-media/stream may serve. Staff review withdraw slips
 * and missing-order evidence through it; a member's full PDPA data export is
 * delivered to that member only and is never an admin read.
 *
 * Bare legacy Drive ids are refused. They are fetched with the API's own
 * Google OAuth account, so accepting them let any viewer stream any file that
 * account can read. The admin web shows legacy Drive refs as Drive thumbnails
 * and never sends them to this route.
 */
export const ADMIN_STORED_MEDIA_READ_SCOPE: StoredMediaReadScope = {
  deniedKeyPrefixes: [PDPA_EXPORT_OBJECT_PREFIX],
  legacyDriveIds: false,
};
