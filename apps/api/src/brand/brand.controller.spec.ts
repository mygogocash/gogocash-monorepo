import { PERMISSIONS_KEY } from '../admin/permissions.decorator';
import { BrandController } from './brand.controller';

describe('BrandController merchandising permissions', () => {
  it('requires brands:manage on brand writes so a custom role can pass', () => {
    const writes = ['create', 'update', 'updateMedia', 'remove'] as const;

    for (const method of writes) {
      expect(
        Reflect.getMetadata(PERMISSIONS_KEY, BrandController.prototype[method]),
      ).toEqual(['brands:manage']);
    }
  });

  it('does not open affiliate-integration writes through brands:manage', () => {
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.attachIntegration,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.previewBulkAttachTracking,
      ),
    ).toBeUndefined();
    expect(
      Reflect.getMetadata(
        PERMISSIONS_KEY,
        BrandController.prototype.commitBulkAttachTracking,
      ),
    ).toBeUndefined();
  });
});
