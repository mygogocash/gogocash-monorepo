/**
 * Binds one admin-created offer to an exact, reviewed Involve offer identity.
 *
 * Dry-run is the default. Apply requires a reviewed dry run plus an exact
 * database-target confirmation. The command never creates or enables offers;
 * it only stores the provider ids required by /involve/manual-click.
 *
 * Example:
 *   npm run configure:manual-offer-provider -- \
 *     --manual-offer-id=116955730846111 \
 *     --provider-offer-id=4648 \
 *     --provider-merchant-id=103494
 */
import 'dotenv/config';
import { MongoClient, ObjectId, type IndexDescriptionInfo } from 'mongodb';
import {
  GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
  MANUAL_OFFER_ACTIVATION_SOURCE,
  MANUAL_OFFER_ACTIVATION_TTL_INDEX,
} from '../src/gototrack/schemas/gototrack-activation-event.schema';
import {
  manualOfferProviderAuditToken,
  manualOfferTrackingLinkFingerprint,
  type ManualOfferProviderAuditInput,
} from '../src/offer/manual-offer-provider-audit';
import { buildInvalidManualCatalogPolicyExpression } from '../src/offer/manual-catalog-policy-audit';
import {
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
  MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS,
  MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
} from '../src/offer/manual-offer-provider-identity';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

function argument(name: string): string | undefined {
  const prefix = `--${name}=`;
  return process.argv
    .find((value) => value.startsWith(prefix))
    ?.slice(prefix.length);
}

function positiveIntegerArgument(name: string): number {
  const value = Number(argument(name));
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`--${name} must be a positive safe integer.`);
  }
  return value;
}

function sanitizedMongoTarget(uri: string): {
  hosts: string;
  database: string | null;
} {
  const match = /^mongodb(?:\+srv)?:\/\/([^/?]+)(?:\/([^?]*))?(?:\?.*)?$/i.exec(
    uri.trim(),
  );
  if (!match) throw new Error('MONGO_URI is not a valid MongoDB URI.');
  const hosts = match[1].slice(match[1].lastIndexOf('@') + 1).toLowerCase();
  const database = match[2] ? decodeURIComponent(match[2]).trim() : '';
  return { hosts, database: database || null };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const manualOfferId = positiveIntegerArgument('manual-offer-id');
  const providerOfferId = positiveIntegerArgument('provider-offer-id');
  const providerMerchantId = positiveIntegerArgument('provider-merchant-id');
  const apply = process.argv.includes('--apply');
  const configuredTarget = sanitizedMongoTarget(uri);
  if (apply && !configuredTarget.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name.',
    );
  }
  if (apply && !process.argv.includes('--confirm-audit-reviewed')) {
    throw new Error(
      'Apply requires a reviewed dry run and --confirm-audit-reviewed.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argument('confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(
    uri,
    scriptMongoAppNameOption('configure-manual-offer-provider'),
  );
  await client.connect();
  try {
    const database = client.db();
    const offers = database.collection<{
      _id: ObjectId;
      offer_id: number;
      merchant_id: number;
      offer_name?: string;
      source?: string | null;
      status?: string;
      disabled?: boolean;
      tracking_link?: string;
      max_cap?: number;
      currency?: string;
      flow_type?: string;
      tracking_period_mode?: string;
      tracking_days?: number;
      confirm_days?: number;
      updatedAt?: Date;
      provider_offer_id?: number;
      provider_merchant_id?: number;
      manual_policy_reserved_by_offer_id?: number;
    }>('offers');
    const manual = await offers.findOne({
      offer_id: manualOfferId,
      source: 'manual',
    });
    if (!manual) throw new Error('Manual offer was not found.');

    const provider = await offers.findOne({
      offer_id: providerOfferId,
      merchant_id: providerMerchantId,
      $or: [
        { source: 'involve' },
        { source: null },
        { source: { $exists: false } },
      ],
    });
    if (!provider) {
      throw new Error(
        'No matching Involve catalogue identity exists; refresh/verify the provider catalogue before binding.',
      );
    }
    if (
      (manual.provider_offer_id !== undefined &&
        manual.provider_offer_id !== providerOfferId) ||
      (manual.provider_merchant_id !== undefined &&
        manual.provider_merchant_id !== providerMerchantId)
    ) {
      throw new Error(
        'Manual offer already has a different provider identity; refusing overwrite.',
      );
    }
    const conflictingManual = await offers.findOne({
      _id: { $ne: manual._id },
      source: 'manual',
      provider_offer_id: providerOfferId,
      provider_merchant_id: providerMerchantId,
    });
    if (conflictingManual) {
      throw new Error(
        'Another manual offer already owns this provider identity; refusing an ambiguous financial-policy binding.',
      );
    }
    const activationEvents = database.collection(
      GOTOTRACK_ACTIVATION_EVENT_COLLECTION,
    );
    const conflictingLiveReceipt = await activationEvents.findOne({
      source: MANUAL_OFFER_ACTIVATION_SOURCE,
      provider_offer_id: providerOfferId,
      provider_merchant_id: providerMerchantId,
      offer_id: { $ne: manualOfferId },
      expires_at: { $gt: new Date() },
    });
    if (conflictingLiveReceipt) {
      throw new Error(
        'An unexpired manual activation already binds this provider identity to another offer; wait for expiry or run a reviewed migration.',
      );
    }
    const incompleteTargetReceiptCount = await activationEvents.countDocuments({
      source: MANUAL_OFFER_ACTIVATION_SOURCE,
      offer_id: manualOfferId,
      expires_at: { $gt: new Date() },
      $expr: buildInvalidManualCatalogPolicyExpression({
        expectedCatalogOfferId: manualOfferId,
      }),
    });
    const incompleteConversionPolicyFilter = {
      attribution_source: MANUAL_OFFER_ACTIVATION_SOURCE,
      $expr: buildInvalidManualCatalogPolicyExpression({
        compareConversionCurrency: true,
      }),
    };
    const conversions = database.collection('conversions');
    const [
      incompleteManualConversionPolicyCount,
      approvedIncompleteManualConversionPolicyCount,
    ] = await Promise.all([
      conversions.countDocuments(incompleteConversionPolicyFilter),
      conversions.countDocuments({
        ...incompleteConversionPolicyFilter,
        conversion_status: 'approved',
      }),
    ]);
    let activationIndexes: IndexDescriptionInfo[] = [];
    try {
      activationIndexes = await activationEvents.listIndexes().toArray();
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null
          ? (error as { code?: unknown }).code
          : undefined;
      if (code !== 26) throw error;
    }
    const existingRetentionIndex = activationIndexes.find(
      (index) => index.name === MANUAL_OFFER_ACTIVATION_TTL_INDEX,
    );
    const retentionIndexReady =
      existingRetentionIndex?.key?.expires_at === 1 &&
      existingRetentionIndex.expireAfterSeconds === 0 &&
      existingRetentionIndex.partialFilterExpression?.source ===
        MANUAL_OFFER_ACTIVATION_SOURCE;
    const existingProviderIdentityIndex = (
      await offers.listIndexes().toArray()
    ).find((index) => index.name === MANUAL_OFFER_PROVIDER_IDENTITY_INDEX);
    const providerIdentityIndexReady =
      existingProviderIdentityIndex?.unique === true &&
      existingProviderIdentityIndex.key?.source === 1 &&
      existingProviderIdentityIndex.key?.provider_offer_id === 1 &&
      existingProviderIdentityIndex.key?.provider_merchant_id === 1 &&
      existingProviderIdentityIndex.partialFilterExpression?.source ===
        'manual' &&
      existingProviderIdentityIndex.partialFilterExpression?.provider_offer_id
        ?.$type === 'number' &&
      existingProviderIdentityIndex.partialFilterExpression
        ?.provider_merchant_id?.$type === 'number';
    const providerReservationReady = provider.disabled === true;
    const auditInput: ManualOfferProviderAuditInput = {
      target: expectedTarget,
      manual: {
        id: String(manual._id),
        offerId: manual.offer_id,
        name: manual.offer_name,
        status: manual.status,
        disabled: manual.disabled,
        trackingLink: manual.tracking_link,
        maxCap: manual.max_cap,
        currency: manual.currency,
        flowType: manual.flow_type,
        trackingPeriodMode: manual.tracking_period_mode,
        trackingDays: manual.tracking_days,
        confirmDays: manual.confirm_days,
        updatedAt: manual.updatedAt,
      },
      provider: {
        id: String(provider._id),
        offerId: provider.offer_id,
        merchantId: provider.merchant_id,
        name: provider.offer_name,
        source: provider.source,
        disabled: provider.disabled,
        reservationOfferId: provider.manual_policy_reserved_by_offer_id,
        updatedAt: provider.updatedAt,
      },
    };
    const auditToken = manualOfferProviderAuditToken(auditInput);

    const report = {
      mode: apply ? 'apply' : 'dry-run',
      target: expectedTarget,
      manual: {
        id: String(manual._id),
        offerId: manual.offer_id,
        name: manual.offer_name ?? '',
        status: manual.status ?? null,
        disabled: manual.disabled === true,
        maxCap: manual.max_cap ?? null,
        currency: manual.currency ?? null,
        flowType: manual.flow_type ?? null,
        trackingPeriodMode: manual.tracking_period_mode ?? null,
        trackingDays: manual.tracking_days ?? null,
        confirmDays: manual.confirm_days ?? null,
        updatedAt: manual.updatedAt?.toISOString() ?? null,
        trackingLinkFingerprint: manualOfferTrackingLinkFingerprint(
          manual.tracking_link,
        ),
        currentProviderOfferId: manual.provider_offer_id ?? null,
        currentProviderMerchantId: manual.provider_merchant_id ?? null,
      },
      provider: {
        offerId: provider.offer_id,
        merchantId: provider.merchant_id,
        name: provider.offer_name ?? '',
        source: provider.source ?? 'legacy-involve',
        disabled: provider.disabled === true,
        updatedAt: provider.updatedAt?.toISOString() ?? null,
        reservedForManualPolicy: providerReservationReady,
        reservationOfferId: provider.manual_policy_reserved_by_offer_id ?? null,
      },
      manualActivationRetention: {
        index: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
        ready: retentionIndexReady,
      },
      manualProviderIdentity: {
        index: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
        ready: providerIdentityIndexReady,
      },
      incompleteLiveReceiptCount: incompleteTargetReceiptCount,
      incompleteManualConversionPolicyCount,
      approvedIncompleteManualConversionPolicyCount,
      auditToken,
    };
    if (!apply) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    if (argument('confirm-audit-token') !== auditToken) {
      throw new Error(
        `Apply requires the exact token from the reviewed dry run: --confirm-audit-token=${auditToken}.`,
      );
    }
    if (incompleteTargetReceiptCount !== 0) {
      throw new Error(
        'Apply requires zero unexpired target receipts without a complete immutable catalogue policy; wait for expiry or run a reviewed migration.',
      );
    }
    if (incompleteManualConversionPolicyCount !== 0) {
      throw new Error(
        'Apply requires zero manual-attributed conversions without immutable catalogue policy; run a reviewed historical-policy migration first.',
      );
    }
    if (!providerReservationReady) {
      throw new Error(
        'Apply requires the provider catalogue row to be disabled so the provider tuple cannot serve both standard and manual financial policy.',
      );
    }

    await offers.createIndex(MANUAL_OFFER_PROVIDER_IDENTITY_INDEX_KEYS, {
      name: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
      unique: true,
      partialFilterExpression: MANUAL_OFFER_PROVIDER_IDENTITY_PARTIAL_FILTER,
    });
    await activationEvents.createIndex(
      { expires_at: 1 },
      {
        name: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
        expireAfterSeconds: 0,
        partialFilterExpression: {
          source: MANUAL_OFFER_ACTIVATION_SOURCE,
        },
      },
    );
    const providerReservation = await offers.updateOne(
      {
        _id: provider._id,
        offer_id: providerOfferId,
        merchant_id: providerMerchantId,
        disabled: true,
        ...(provider.updatedAt === undefined
          ? { updatedAt: { $exists: false } }
          : { updatedAt: provider.updatedAt }),
        $or: [
          { manual_policy_reserved_by_offer_id: { $exists: false } },
          { manual_policy_reserved_by_offer_id: manualOfferId },
        ],
      },
      {
        $set: {
          disabled: true,
          manual_policy_reserved_by_offer_id: manualOfferId,
        },
      },
    );
    if (providerReservation.matchedCount !== 1) {
      throw new Error(
        'Provider catalogue reservation changed after the audit; no provider binding was written.',
      );
    }

    const result = await offers.updateOne(
      {
        _id: manual._id,
        offer_id: manualOfferId,
        source: 'manual',
        $and: [
          manual.updatedAt === undefined
            ? { updatedAt: { $exists: false } }
            : { updatedAt: manual.updatedAt },
          manual.tracking_link === undefined
            ? { tracking_link: { $exists: false } }
            : { tracking_link: manual.tracking_link },
          manual.max_cap === undefined
            ? { max_cap: { $exists: false } }
            : { max_cap: manual.max_cap },
          manual.currency === undefined
            ? { currency: { $exists: false } }
            : { currency: manual.currency },
          manual.status === undefined
            ? { status: { $exists: false } }
            : { status: manual.status },
          manual.disabled === undefined
            ? { disabled: { $exists: false } }
            : { disabled: manual.disabled },
          {
            $or: [
              { provider_offer_id: { $exists: false } },
              { provider_offer_id: providerOfferId },
            ],
          },
          {
            $or: [
              { provider_merchant_id: { $exists: false } },
              { provider_merchant_id: providerMerchantId },
            ],
          },
        ],
      },
      {
        $set: {
          provider_offer_id: providerOfferId,
          provider_merchant_id: providerMerchantId,
        },
      },
    );
    if (result.matchedCount !== 1) {
      throw new Error(
        'Manual offer changed after the audit; no provider binding was written.',
      );
    }
    console.log(
      JSON.stringify(
        {
          ...report,
          manualActivationRetention: {
            index: MANUAL_OFFER_ACTIVATION_TTL_INDEX,
            ready: true,
          },
          manualProviderIdentity: {
            index: MANUAL_OFFER_PROVIDER_IDENTITY_INDEX,
            ready: true,
          },
          matched: result.matchedCount,
          modified: result.modifiedCount,
          providerReservationMatched: providerReservation.matchedCount,
          providerReservationModified: providerReservation.modifiedCount,
        },
        null,
        2,
      ),
    );
  } finally {
    await client.close();
  }
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
