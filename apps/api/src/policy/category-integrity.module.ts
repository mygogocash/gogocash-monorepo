import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Brand, BrandSchema } from 'src/brand/schemas/brand.schema';
import { Category, CategorySchema } from 'src/offer/schemas/category.schema';
import { Offer, OfferSchema } from 'src/offer/schemas/offer.schema';
import { DataAccessModule } from 'src/data-access/data-access.module';
import { createStorePortProvider } from 'src/data-access/postgres/store-provider';
import { TRANSACTION_PORT_PROVIDER } from 'src/data-access/transaction.mongo.adapter';
import { MediaModule } from 'src/media/media.module';

import {
  CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER,
  MongoCategoryIntegrityAdapter,
} from './category-integrity.mongo.adapter';
import { CategoryIntegrityPort } from './category-integrity.port';
import { PostgresCategoryIntegrityAdapter } from './category-integrity.postgres.adapter';
import { CategoryIntegrityService } from './category-integrity.service';
import {
  MongoPolicyIntegrityFenceAdapter,
  POLICY_FENCE_CALLER_SESSION_PROVIDER,
} from './policy-integrity-fence.mongo.adapter';
import { PolicyIntegrityFencePort } from './policy-integrity-fence.port';
import { PostgresPolicyIntegrityFenceAdapter } from './policy-integrity-fence.postgres.adapter';
import { PolicyIntegrityFenceService } from './policy-integrity-fence.service';
import {
  MongoPolicyMediaAssetRegistryAdapter,
  POLICY_MEDIA_REGISTRY_CALLER_SESSION_PROVIDER,
} from './policy-media-asset-registry.mongo.adapter';
import { PolicyMediaAssetRegistryPort } from './policy-media-asset-registry.port';
import { PostgresPolicyMediaAssetRegistryAdapter } from './policy-media-asset-registry.postgres.adapter';
import { PolicyMediaAssetRegistryService } from './policy-media-asset-registry.service';
import {
  MongoPolicyMediaCleanupAdapter,
  POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER,
} from './policy-media-cleanup.mongo.adapter';
import { PolicyMediaCleanupPort } from './policy-media-cleanup.port';
import { PostgresPolicyMediaCleanupAdapter } from './policy-media-cleanup.postgres.adapter';
import { PolicyMediaCleanupService } from './policy-media-cleanup.service';
import { MongoPolicyMediaWriteAdapter } from './policy-media-write.mongo.adapter';
import { PolicyMediaWritePort } from './policy-media-write.port';
import { PostgresPolicyMediaWriteAdapter } from './policy-media-write.postgres.adapter';
import { PolicyMediaWriteService } from './policy-media-write.service';
import {
  PolicyCategorySource,
  PolicyCategorySourceSchema,
} from './schemas/policy-category-source.schema';
import {
  PolicyIntegrityState,
  PolicyIntegrityStateSchema,
} from './schemas/policy-integrity-state.schema';
import {
  PolicyLifecycleCommand,
  PolicyLifecycleCommandSchema,
} from './schemas/policy-lifecycle-command.schema';
import {
  PolicyMediaAssetRegistry,
  PolicyMediaAssetRegistrySchema,
} from './schemas/policy-media-asset-registry.schema';
import {
  PolicyMediaCleanup,
  PolicyMediaCleanupSchema,
} from './schemas/policy-media-cleanup.schema';
import {
  PolicyMediaWriteCommand,
  PolicyMediaWriteCommandSchema,
} from './schemas/policy-media-write-command.schema';
import { Policy, PolicySchema } from './schemas/policy.schema';

/**
 * Neutral category integrity boundary. It imports no feature module, so Offer,
 * Admin, Involve, and Policy can all consume it without a module cycle.
 */
@Module({
  imports: [
    DataAccessModule,
    MediaModule,
    MongooseModule.forFeature([
      { name: Brand.name, schema: BrandSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Policy.name, schema: PolicySchema },
      { name: PolicyCategorySource.name, schema: PolicyCategorySourceSchema },
      { name: PolicyIntegrityState.name, schema: PolicyIntegrityStateSchema },
      {
        name: PolicyLifecycleCommand.name,
        schema: PolicyLifecycleCommandSchema,
      },
      {
        name: PolicyMediaAssetRegistry.name,
        schema: PolicyMediaAssetRegistrySchema,
      },
      { name: PolicyMediaCleanup.name, schema: PolicyMediaCleanupSchema },
      {
        name: PolicyMediaWriteCommand.name,
        schema: PolicyMediaWriteCommandSchema,
      },
    ]),
  ],
  providers: [
    ...createStorePortProvider(
      PolicyIntegrityFencePort,
      MongoPolicyIntegrityFenceAdapter,
      (pool) => new PostgresPolicyIntegrityFenceAdapter(pool),
    ),
    POLICY_FENCE_CALLER_SESSION_PROVIDER,
    TRANSACTION_PORT_PROVIDER,
    PolicyIntegrityFenceService,
    ...createStorePortProvider(
      PolicyMediaAssetRegistryPort,
      MongoPolicyMediaAssetRegistryAdapter,
      (pool) => new PostgresPolicyMediaAssetRegistryAdapter(pool),
    ),
    POLICY_MEDIA_REGISTRY_CALLER_SESSION_PROVIDER,
    ...createStorePortProvider(
      PolicyMediaCleanupPort,
      MongoPolicyMediaCleanupAdapter,
      (pool) => new PostgresPolicyMediaCleanupAdapter(pool),
    ),
    POLICY_MEDIA_CLEANUP_CALLER_SESSION_PROVIDER,
    ...createStorePortProvider(
      PolicyMediaWritePort,
      MongoPolicyMediaWriteAdapter,
      (pool) => new PostgresPolicyMediaWriteAdapter(pool),
    ),
    ...createStorePortProvider(
      CategoryIntegrityPort,
      MongoCategoryIntegrityAdapter,
      (pool) => new PostgresCategoryIntegrityAdapter(pool),
    ),
    CATEGORY_INTEGRITY_CALLER_SESSION_PROVIDER,
    CategoryIntegrityService,
    PolicyMediaAssetRegistryService,
    PolicyMediaCleanupService,
    PolicyMediaWriteService,
  ],
  exports: [
    MongooseModule,
    PolicyIntegrityFenceService,
    CategoryIntegrityService,
    PolicyMediaAssetRegistryService,
    PolicyMediaCleanupService,
    PolicyMediaWriteService,
  ],
})
export class CategoryIntegrityModule {}
