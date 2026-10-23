import type { StoredMediaReadScope } from 'src/media/stored-media.service';
import { PDPA_EXPORT_OBJECT_PREFIX } from 'src/pdpa/pdpa-export.service';

/**
 * What GET /admin/stored-media/stream may serve. Staff review withdraw slips
 * and missing-order evidence through it; a member's full PDPA data export is
 * delivered to that member only and is never an admin read.
 */
export const ADMIN_STORED_MEDIA_READ_SCOPE: StoredMediaReadScope = {
  deniedKeyPrefixes: [PDPA_EXPORT_OBJECT_PREFIX],
};
