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
import { MongoClient, ObjectId, type IndexDescriptionInfo } from 'mongodb';
import type { Pool } from 'pg';

import { pgSql, pgTable } from '../src/data-access/postgres/pg-sql';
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
import {
  createScriptPgPool,
  describePgTarget,
  redactPgUri,
  resolveScriptDataStore,
  withPgTransaction,
} from './pg-script-client';

const offersTable = pgTable('offers');
const gogosenseActivationEventsTable = pgTable('gogosense_activation_events');
const conversionsTable = pgTable('conversions');

export type ConfigureManualOfferProviderDeps = {
  log?: (line: string) => void;
  error?: (line: string) => void;
  connectPg?: (uri: string) => Promise<Pool>;
};

function argumentFrom(
  argv: readonly string[],
  name: string,
): string | undefined {
  const prefix = `--${name}=`;
  return argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function positiveIntegerArgumentFrom(
  argv: readonly string[],
  name: string,
): number {
  const value = Number(argumentFrom(argv, name));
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

function toOptionalFiniteNumber(
  value: string | number | null,
): number | undefined {
  if (value === null) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export async function runConfigureManualOfferProviderCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  deps: ConfigureManualOfferProviderDeps = {},
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const dataStore = resolveScriptDataStore(env);
  const manualOfferId = positiveIntegerArgumentFrom(argv, 'manual-offer-id');
  const providerOfferId = positiveIntegerArgumentFrom(
    argv,
    'provider-offer-id',
  );
  const providerMerchantId = positiveIntegerArgumentFrom(
    argv,
    'provider-merchant-id',
  );
  const apply = argv.includes('--apply');

  if (dataStore === 'postgres') {
    const pgTarget = describePgTarget(env.POSTGRES_URL);
    if (apply && !argv.includes('--confirm-audit-reviewed')) {
      throw new Error(
        'Apply requires a reviewed dry run and --confirm-audit-reviewed.',
      );
    }
    const expectedTarget = pgTarget.target;
    if (apply && argumentFrom(argv, 'confirm-target') !== expectedTarget) {
      throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
    }

    let pool: Pool | undefined;
    try {
      pool = deps.connectPg
        ? await deps.connectPg(env.POSTGRES_URL!)
        : createScriptPgPool(env.POSTGRES_URL!, {
            applicationName: 'configure-manual-offer-provider',
          });
      type PgOfferRow = {
        id: string;
        offer_id: string | null;
        merchant_id: string | null;
        offer_name: string | null;
        source: string | null;
        status: string | null;
        disabled: boolean | null;
        tracking_link: string | null;
        max_cap: string | null;
        currency: string | null;
        flow_type: string | null;
        tracking_period_mode: string | null;
        tracking_days: string | null;
        confirm_days: string | null;
        updated_at: Date | null;
        provider_offer_id: string | null;
        provider_merchant_id: string | null;
        manual_policy_reserved_by_offer_id: string | null;
      };

      const manualQuery = pgSql`
        SELECT
          id,
          offer_id::text AS offer_id,
          merchant_id::text AS merchant_id,
          offer_name,
          source,
          status,
          disabled,
          tracking_link,
          max_cap::text AS max_cap,
          currency,
          flow_type,
          tracking_period_mode,
          tracking_days::text AS tracking_days,
          confirm_days::text AS confirm_days,
          updated_at,
          provider_offer_id::text AS provider_offer_id,
          provider_merchant_id::text AS provider_merchant_id,
          manual_policy_reserved_by_offer_id::text AS manual_policy_reserved_by_offer_id
        FROM ${offersTable}
        WHERE offer_id = ${manualOfferId}
          AND source = 'manual'
        LIMIT 1
      `.compile();
      const manualRes = await pool.query<PgOfferRow>(
        manualQuery.text,
        manualQuery.values,
      );
      const manual = manualRes.rows[0];
      if (!manual) throw new Error('Manual offer was not found.');

      const providerQuery = pgSql`
        SELECT
          id,
          offer_id::text AS offer_id,
          merchant_id::text AS merchant_id,
          offer_name,
          source,
          status,
          disabled,
          tracking_link,
          max_cap::text AS max_cap,
          currency,
          flow_type,
          tracking_period_mode,
          tracking_days::text AS tracking_days,
          confirm_days::text AS confirm_days,
          updated_at,
          provider_offer_id::text AS provider_offer_id,
          provider_merchant_id::text AS provider_merchant_id,
          manual_policy_reserved_by_offer_id::text AS manual_policy_reserved_by_offer_id
        FROM ${offersTable}
        WHERE offer_id = ${providerOfferId}
          AND merchant_id = ${providerMerchantId}
          AND (source = 'involve' OR source IS NULL)
        LIMIT 1
      `.compile();
      const providerRes = await pool.query<PgOfferRow>(
        providerQuery.text,
        providerQuery.values,
      );
      const provider = providerRes.rows[0];
      if (!provider) {
        throw new Error(
          'No matching Involve catalogue identity exists; refresh/verify the provider catalogue before binding.',
        );
      }

      const currentProviderOfferId = toOptionalFiniteNumber(
        manual.provider_offer_id,
      );
      const currentProviderMerchantId = toOptionalFiniteNumber(
        manual.provider_merchant_id,
      );
      if (
        (currentProviderOfferId !== undefined &&
          currentProviderOfferId !== providerOfferId) ||
        (currentProviderMerchantId !== undefined &&
          currentProviderMerchantId !== providerMerchantId)
      ) {
        throw new Error(
          'Manual offer already has a different provider identity; refusing overwrite.',
        );
      }

      const conflictingManualQuery = pgSql`
        SELECT id
        FROM ${offersTable}
        WHERE id <> ${manual.id}
          AND source = 'manual'
          AND provider_offer_id = ${providerOfferId}
          AND provider_merchant_id = ${providerMerchantId}
        LIMIT 1
      `.compile();
      const conflictingManualRes = await pool.query<{ id: string }>(
        conflictingManualQuery.text,
        conflictingManualQuery.values,
      );
      if (conflictingManualRes.rows.length > 0) {
        throw new Error(
          'Another manual offer already owns this provider identity; refusing an ambiguous financial-policy binding.',
        );
      }

      const conflictingReceiptQuery = pgSql`
        SELECT id
        FROM ${gogosenseActivationEventsTable}
        WHERE source = ${MANUAL_OFFER_ACTIVATION_SOURCE}
          AND provider_offer_id = ${providerOfferId}
          AND provider_merchant_id = ${providerMerchantId}
          AND (offer_id IS NULL OR offer_id <> ${manualOfferId})
          AND expires_at > NOW()
        LIMIT 1
      `.compile();
      const conflictingReceiptRes = await pool.query<{ id: string }>(
        conflictingReceiptQuery.text,
        conflictingReceiptQuery.values,
      );
      if (conflictingReceiptRes.rows.length > 0) {
        throw new Error(
          'An unexpired manual activation already binds this provider identity to another offer; wait for expiry or run a reviewed migration.',
        );
      }

      const maxSafeInt = Number.MAX_SAFE_INTEGER;
      const incompleteReceiptQuery = pgSql`
        SELECT COUNT(*)::int AS count
        FROM ${gogosenseActivationEventsTable}
        WHERE source = ${MANUAL_OFFER_ACTIVATION_SOURCE}
          AND offer_id = ${manualOfferId}
          AND expires_at > NOW()
          AND (
            catalog_offer_source = 'manual'
            AND catalog_offer_id IS NOT NULL
            AND catalog_offer_id > 0
            AND catalog_offer_id::bigint <= ${maxSafeInt}
            AND catalog_offer_id = ${manualOfferId}
            AND catalog_max_cap IS NOT NULL
            AND catalog_max_cap <> 'NaN'::numeric
            AND catalog_max_cap >= 0
            AND catalog_policy_version IS NOT NULL
            AND catalog_policy_version > 0
            AND catalog_policy_version::bigint <= ${maxSafeInt}
            AND catalog_currency IS NOT NULL
            AND catalog_currency ~ '^[A-Z]{3,8}$'
          ) IS NOT TRUE
      `.compile();
      const incompleteConversionQuery = pgSql`
        SELECT
          COUNT(*)::int AS incomplete_all,
          COUNT(*) FILTER (WHERE conversion_status = 'approved')::int AS incomplete_approved
        FROM ${conversionsTable}
        WHERE attribution_source = ${MANUAL_OFFER_ACTIVATION_SOURCE}
          AND (
            catalog_offer_source = 'manual'
            AND catalog_offer_id IS NOT NULL
            AND catalog_offer_id > 0
            AND catalog_offer_id::bigint <= ${maxSafeInt}
            AND catalog_max_cap IS NOT NULL
            AND catalog_max_cap <> 'NaN'::numeric
            AND catalog_max_cap >= 0
            AND catalog_policy_version IS NOT NULL
            AND catalog_policy_version > 0
            AND catalog_policy_version::bigint <= ${maxSafeInt}
            AND catalog_currency IS NOT NULL
            AND catalog_currency ~ '^[A-Z]{3,8}$'
            AND catalog_currency = UPPER(COALESCE(currency, 'THB'))
          ) IS NOT TRUE
      `.compile();
      const idxQuery = pgSql`
        SELECT
          EXISTS (
            SELECT 1
            FROM pg_indexes
            WHERE schemaname = current_schema()
              AND tablename = 'offers'
              AND indexname = ${MANUAL_OFFER_PROVIDER_IDENTITY_INDEX}
              AND indexdef ~* 'UNIQUE INDEX'
          ) AS provider_idx_ready,
          EXISTS (
            SELECT 1
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND table_name = 'gogosense_activation_events'
              AND column_name = 'expires_at'
          ) AS retention_ready
      `.compile();
      const [receiptRes, conversionRes, idxRes] = await Promise.all([
        pool.query<{ count: number }>(
          incompleteReceiptQuery.text,
          incompleteReceiptQuery.values,
        ),
        pool.query<{ incomplete_all: number; incomplete_approved: number }>(
          incompleteConversionQuery.text,
          incompleteConversionQuery.values,
        ),
        pool.query<{
          provider_idx_ready: boolean;
          retention_ready: boolean;
        }>(idxQuery.text, idxQuery.values),
      ]);

      const incompleteTargetReceiptCount = Number(
        receiptRes.rows[0]?.count ?? 0,
      );
      const incompleteManualConversionPolicyCount = Number(
        conversionRes.rows[0]?.incomplete_all ?? 0,
      );
      const approvedIncompleteManualConversionPolicyCount = Number(
        conversionRes.rows[0]?.incomplete_approved ?? 0,
      );
      const providerIdentityIndexReady = Boolean(
        idxRes.rows[0]?.provider_idx_ready,
      );
      const retentionIndexReady = Boolean(idxRes.rows[0]?.retention_ready);
      const providerReservationReady = provider.disabled === true;

      const auditInput: ManualOfferProviderAuditInput = {
        target: expectedTarget,
        manual: {
          id: manual.id,
          offerId: Number(manual.offer_id),
          name: manual.offer_name ?? undefined,
          status: manual.status ?? undefined,
          disabled: manual.disabled ?? undefined,
          trackingLink: manual.tracking_link ?? undefined,
          maxCap: toOptionalFiniteNumber(manual.max_cap),
          currency: manual.currency ?? undefined,
          flowType: manual.flow_type ?? undefined,
          trackingPeriodMode: manual.tracking_period_mode ?? undefined,
          trackingDays: toOptionalFiniteNumber(manual.tracking_days),
          confirmDays: toOptionalFiniteNumber(manual.confirm_days),
          updatedAt: manual.updated_at ?? undefined,
        },
        provider: {
          id: provider.id,
          offerId: Number(provider.offer_id),
          merchantId: Number(provider.merchant_id),
          name: provider.offer_name ?? undefined,
          source: provider.source ?? undefined,
          disabled: provider.disabled ?? undefined,
          reservationOfferId: toOptionalFiniteNumber(
            provider.manual_policy_reserved_by_offer_id,
          ),
          updatedAt: provider.updated_at ?? undefined,
        },
      };
      const auditToken = manualOfferProviderAuditToken(auditInput);
      const report = {
        mode: apply ? 'apply' : 'dry-run',
        target: expectedTarget,
        manual: {
          id: manual.id,
          offerId: Number(manual.offer_id),
          name: manual.offer_name ?? '',
          status: manual.status ?? null,
          disabled: manual.disabled === true,
          maxCap: toOptionalFiniteNumber(manual.max_cap) ?? null,
          currency: manual.currency ?? null,
          flowType: manual.flow_type ?? null,
          trackingPeriodMode: manual.tracking_period_mode ?? null,
          trackingDays: toOptionalFiniteNumber(manual.tracking_days) ?? null,
          confirmDays: toOptionalFiniteNumber(manual.confirm_days) ?? null,
          updatedAt: manual.updated_at?.toISOString() ?? null,
          trackingLinkFingerprint: manualOfferTrackingLinkFingerprint(
            manual.tracking_link ?? undefined,
          ),
          currentProviderOfferId: currentProviderOfferId ?? null,
          currentProviderMerchantId: currentProviderMerchantId ?? null,
        },
        provider: {
          offerId: Number(provider.offer_id),
          merchantId: Number(provider.merchant_id),
          name: provider.offer_name ?? '',
          source: provider.source ?? 'legacy-involve',
          disabled: provider.disabled === true,
          updatedAt: provider.updated_at?.toISOString() ?? null,
          reservedForManualPolicy: providerReservationReady,
          reservationOfferId:
            toOptionalFiniteNumber(
              provider.manual_policy_reserved_by_offer_id,
            ) ?? null,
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
        log(JSON.stringify(report, null, 2));
        return 0;
      }
      if (argumentFrom(argv, 'confirm-audit-token') !== auditToken) {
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
      if (!providerIdentityIndexReady || !retentionIndexReady) {
        throw new Error(
          'Apply requires Postgres migrations 0033 and 0038 (manual_offer_provider_identity_unique_v1 and gogosense_activation_events.expires_at) to be present.',
        );
      }

      const {
        providerReservationMatched,
        providerReservationModified,
        matched,
        modified,
      } = await withPgTransaction(pool, async (client) => {
        const reserveQuery = pgSql`
          UPDATE ${offersTable}
          SET
            disabled = TRUE,
            disabled_text = NULL,
            manual_policy_reserved_by_offer_id = ${manualOfferId},
            stored_null_keys = NULLIF(
              array_remove(
                array_remove(COALESCE(stored_null_keys, '{}'), 'disabled'),
                'manual_policy_reserved_by_offer_id'
              ),
              '{}'
            )
          WHERE id = ${provider.id}
            AND offer_id = ${providerOfferId}
            AND merchant_id = ${providerMerchantId}
            AND disabled IS TRUE
            AND disabled_text IS NULL
            AND updated_at IS NOT DISTINCT FROM ${provider.updated_at}
            AND (
              manual_policy_reserved_by_offer_id IS NULL
              OR manual_policy_reserved_by_offer_id = ${manualOfferId}
            )
        `.compile();
        const reserveRes = await client.query(
          reserveQuery.text,
          reserveQuery.values,
        );
        if (reserveRes.rowCount !== 1) {
          throw new Error(
            'Provider catalogue reservation changed after the audit; no provider binding was written.',
          );
        }

        const bindQuery = pgSql`
          UPDATE ${offersTable}
          SET
            provider_offer_id = ${providerOfferId},
            provider_offer_id_kind = NULL,
            provider_offer_id_raw = NULL,
            provider_merchant_id = ${providerMerchantId},
            provider_merchant_id_kind = NULL,
            provider_merchant_id_raw = NULL,
            stored_null_keys = NULLIF(
              array_remove(
                array_remove(COALESCE(stored_null_keys, '{}'), 'provider_offer_id'),
                'provider_merchant_id'
              ),
              '{}'
            )
          WHERE id = ${manual.id}
            AND offer_id = ${manualOfferId}
            AND source = 'manual'
            AND updated_at IS NOT DISTINCT FROM ${manual.updated_at}
            AND tracking_link IS NOT DISTINCT FROM ${manual.tracking_link}
            AND max_cap IS NOT DISTINCT FROM ${manual.max_cap}::numeric
            AND currency IS NOT DISTINCT FROM ${manual.currency}
            AND status IS NOT DISTINCT FROM ${manual.status}
            AND disabled IS NOT DISTINCT FROM ${manual.disabled}
            AND provider_offer_id_raw IS NULL
            AND provider_merchant_id_raw IS NULL
            AND (
              provider_offer_id IS NULL
              OR provider_offer_id = ${providerOfferId}
            )
            AND (
              provider_merchant_id IS NULL
              OR provider_merchant_id = ${providerMerchantId}
            )
        `.compile();
        const bindRes = await client.query(bindQuery.text, bindQuery.values);
        if (bindRes.rowCount !== 1) {
          throw new Error(
            'Manual offer changed after the audit; no provider binding was written.',
          );
        }
        return {
          providerReservationMatched: reserveRes.rowCount,
          providerReservationModified: reserveRes.rowCount,
          matched: bindRes.rowCount,
          modified: bindRes.rowCount,
        };
      });

      log(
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
            matched,
            modified,
            providerReservationMatched,
            providerReservationModified,
          },
          null,
          2,
        ),
      );
      return 0;
    } catch (error) {
      throw new Error(
        redactPgUri(
          error instanceof Error ? error.message : String(error),
          env.POSTGRES_URL,
        ),
      );
    } finally {
      await pool?.end().catch(() => undefined);
    }
  }

  const uri = env.MONGO_URI;
  if (!uri) throw new Error('MONGO_URI is required.');

  const configuredTarget = sanitizedMongoTarget(uri);
  if (apply && !configuredTarget.database) {
    throw new Error(
      'Apply requires MONGO_URI to include an explicit database name.',
    );
  }
  if (apply && !argv.includes('--confirm-audit-reviewed')) {
    throw new Error(
      'Apply requires a reviewed dry run and --confirm-audit-reviewed.',
    );
  }
  const expectedTarget = `${configuredTarget.hosts}/${configuredTarget.database ?? 'test'}`;
  if (apply && argumentFrom(argv, 'confirm-target') !== expectedTarget) {
    throw new Error(`Apply requires --confirm-target=${expectedTarget}.`);
  }

  const client = new MongoClient(uri);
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
      log(JSON.stringify(report, null, 2));
      return 0;
    }
    if (argumentFrom(argv, 'confirm-audit-token') !== auditToken) {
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
    log(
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
    return 0;
  } finally {
    await client.close();
  }
}

async function main(): Promise<void> {
  await import('dotenv/config');
  const code = await runConfigureManualOfferProviderCli(
    process.argv.slice(2),
    process.env,
  );
  if (code !== 0) {
    process.exitCode = code;
  }
}

if (require.main === module) {
  void main().catch((error) => {
    console.error(
      redactPgUri(
        error instanceof Error ? error.message : String(error),
        process.env.POSTGRES_URL,
      ),
    );
    process.exitCode = 1;
  });
}
