import { PDPA_EXPORT_OBJECT_PREFIX } from 'src/pdpa/pdpa-export.service';

import { ADMIN_STORED_MEDIA_READ_SCOPE } from './admin-stored-media-read-scope';
import { AdminService } from './admin.service';

describe('admin stored-media read scope', () => {
  it('given the admin stream scope > then members PDPA export archives are never streamable', () => {
    expect(ADMIN_STORED_MEDIA_READ_SCOPE.deniedKeyPrefixes).toContain(
      PDPA_EXPORT_OBJECT_PREFIX,
    );
  });

  // A bare Drive id is fetched with the API's own Google OAuth account, so it
  // would let any viewer stream any file that account can read. The admin web
  // maps legacy Drive ids to Drive thumbnails and never sends them here.
  it('given the admin stream scope > then bare legacy Drive file ids are refused', () => {
    expect(ADMIN_STORED_MEDIA_READ_SCOPE.legacyDriveIds).toBe(false);
  });

  it('streamStoredMedia > given a ref > then reads it through the admin scope', async () => {
    const storedMediaService = {
      getReadableStream: jest
        .fn()
        .mockResolvedValue({ stream: {}, contentType: 'image/png' }),
    };
    const ref =
      'https://media.gogocash.co/withdraw-slips/1700000000000-slip.png';

    await AdminService.prototype.streamStoredMedia.call(
      { storedMediaService } as unknown as AdminService,
      ref,
    );

    expect(storedMediaService.getReadableStream).toHaveBeenCalledWith(
      ref,
      ADMIN_STORED_MEDIA_READ_SCOPE,
    );
  });
});
