import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import { customerLiveOfferFilter } from 'src/offer/customer-live-offer-filter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { describeGototrackPortContract } from './gototrack.port.contract';
import { PostgresGototrackAdapter } from './gototrack.postgres.adapter';

/**
 * #6413 Part 2c: the GoGoTrack port on PostgreSQL 19, running the shared
 * contract plus PostgreSQL-specific schema, filter, null-marker, owner-kind,
 * cashback-allowed, and TimeZone pins.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[gototrack postgres spec] skipped: ${skipReason}`);
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const utc = (col: string) =>
  `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${col}`;

function oidHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value)) {
    return value.toLowerCase();
  }
  return new Types.ObjectId().toHexString();
}

function isoOrNull(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".gogosense_merchants AS
    SELECT (1 / 0)::text AS id,
           1::bigint AS seq,
           (1 / 0)::text AS merchant_id,
           (1 / 0)::text AS brand_id,
           (1 / 0)::text AS brand_slug,
           (1 / 0)::text AS merchant_name,
           ARRAY[]::text[] AS android_packages,
           ARRAY[]::text[] AS domains,
           (1 / 0)::float8 AS offer_id,
           (1 / 0)::float8 AS network_merchant_id,
           (1 / 0)::text AS cashback_rate,
           (1 / 0)::text AS affiliate_network,
           ARRAY[]::text[] AS supported_platforms,
           ((1 / 0) = 0) AS enabled,
           (1 / 0)::numeric AS confidence_threshold,
           (1 / 0)::text AS supply_status,
           (1 / 0)::text AS supply_blocker,
           0::int AS version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogosense_user_settings AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           ((1 / 0) = 0) AS enabled,
           true AS enabled_present,
           false AS usage_stats_enabled,
           true AS usage_stats_enabled_present,
           false AS notification_listener_enabled,
           true AS notification_listener_enabled_present,
           true AS screenshot_recovery_enabled,
           true AS screenshot_recovery_enabled_present,
           false AS background_prompts_enabled,
           true AS background_prompts_enabled_present,
           '{}'::jsonb AS extra,
           0::int AS version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogosense_detection_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS detection_method,
           (1 / 0)::text AS merchant_id,
           (1 / 0)::text AS merchant_name,
           (1 / 0)::text AS brand_slug,
           (1 / 0)::float8 AS offer_id,
           (1 / 0)::float8 AS network_merchant_id,
           (1 / 0)::text AS cashback_rate,
           (1 / 0)::numeric AS confidence_score,
           ((1 / 0) = 0) AS matched,
           (1 / 0)::text AS package_name,
           (1 / 0)::text AS url,
           (1 / 0)::text AS notification_text,
           (1 / 0)::text AS screenshot_job_id,
           now() AS observed_at,
           (1 / 0)::text AS platform,
           (1 / 0)::text AS app_version,
           (1 / 0)::text AS recommended_action,
           now() AS expires_at,
           ARRAY[]::text[] AS null_fields,
           0::int AS version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogosense_activation_events AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS user_id_kind,
           (1 / 0)::text AS detection_event_id,
           (1 / 0)::text AS merchant_id,
           (1 / 0)::float8 AS offer_id,
           (1 / 0)::float8 AS network_merchant_id,
           (1 / 0)::float8 AS provider_offer_id,
           (1 / 0)::text AS provider_offer_id_text,
           (1 / 0)::float8 AS provider_merchant_id,
           (1 / 0)::bigint AS catalog_offer_id,
           (1 / 0)::text AS catalog_offer_source,
           (1 / 0)::numeric AS catalog_max_cap,
           (1 / 0)::text AS catalog_currency,
           (1 / 0)::bigint AS catalog_policy_version,
           0::int AS tracking_days,
           0::int AS confirm_days,
           0::int AS retention_days,
           (1 / 0)::text AS source,
           (1 / 0)::text AS deeplink,
           now() AS expires_at,
           (1 / 0)::text AS expires_at_kind,
           (1 / 0)::text AS expires_at_text,
           ARRAY[]::text[] AS null_fields,
           '{}'::jsonb AS extra,
           0::int AS version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".gogosense_screenshot_jobs AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS user_id,
           (1 / 0)::text AS status,
           (1 / 0)::text AS upload_url,
           (1 / 0)::text AS extracted_text,
           (1 / 0)::text AS merchant_id,
           (1 / 0)::numeric AS confidence_score,
           now() AS expires_at,
           0::int AS version,
           now() AS created_at,
           now() AS updated_at
    WHERE (1 / 0) = 0;

    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::text AS source,
           (1 / 0)::text AS preview_url,
           (1 / 0)::numeric AS commission_store,
           '[]'::jsonb AS product_type,
           (1 / 0)::text AS logo,
           (1 / 0)::text AS logo_desktop,
           (1 / 0)::text AS logo_mobile,
           (1 / 0)::text AS logo_circle,
           (1 / 0)::text AS banner,
           (1 / 0)::text AS banner_mobile,
           ((1 / 0) = 0) AS disabled,
           (1 / 0)::text AS status,
           (1 / 0)::text AS partner_availability,
           ((1 / 0) = 0) AS cashback_allowed,
           ((1 / 0) = 0) AS is_global,
           '[]'::jsonb AS countries_iso,
           (1 / 0)::bigint AS provider_offer_id
    WHERE (1 / 0) = 0;
  `);
}

async function seedMerchantRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".gogosense_merchants (
       id, merchant_id, brand_id, brand_slug, merchant_name,
       android_packages, domains, offer_id, network_merchant_id,
       cashback_rate, affiliate_network, supported_platforms, enabled,
       confidence_threshold
     ) VALUES ($1, $2, $3, $4, $5, $6::text[], $7::text[], $8::float8, $9::float8, $10, $11, $12::text[], $13, $14::numeric)`,
    [
      oidHex(doc._id),
      doc.merchant_id,
      doc.brand_id,
      doc.brand_slug,
      doc.merchant_name,
      doc.android_packages ?? null,
      doc.domains ?? null,
      doc.offer_id ?? null,
      doc.network_merchant_id ?? null,
      doc.cashback_rate ?? null,
      doc.affiliate_network ?? null,
      doc.supported_platforms ?? null,
      doc.enabled ?? null,
      doc.confidence_threshold === undefined ||
      doc.confidence_threshold === null
        ? null
        : String(doc.confidence_threshold),
    ],
  );
}

async function seedOfferRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  await pool.query(
    `INSERT INTO "${schema}".offers (
       id, offer_id, merchant_id, offer_name, offer_name_display,
       source, preview_url, commission_store, product_type,
       disabled, status, partner_availability, cashback_allowed,
       is_global, countries_iso, provider_offer_id
     ) VALUES (
       $1, $2::bigint, $3::bigint, $4, $5,
       $6, $7, $8::numeric, $9::jsonb,
       $10, $11, $12, $13,
       $14, $15::jsonb, $16::bigint
     )`,
    [
      oidHex(doc._id),
      doc.offer_id === undefined || doc.offer_id === null
        ? null
        : String(doc.offer_id),
      doc.merchant_id === undefined || doc.merchant_id === null
        ? null
        : String(doc.merchant_id),
      doc.offer_name ?? null,
      doc.offer_name_display ?? null,
      doc.source ?? null,
      doc.preview_url ?? null,
      doc.commission_store === undefined || doc.commission_store === null
        ? null
        : String(doc.commission_store),
      doc.product_type === undefined ? null : JSON.stringify(doc.product_type),
      doc.disabled ?? null,
      doc.status ?? null,
      doc.partner_availability ?? null,
      doc.cashback_allowed ?? null,
      doc.is_global ?? null,
      doc.countries_iso === undefined
        ? null
        : JSON.stringify(doc.countries_iso),
      doc.provider_offer_id === undefined || doc.provider_offer_id === null
        ? null
        : String(doc.provider_offer_id),
    ],
  );
}

async function seedSettingsRow(
  pool: Pool,
  schema: string,
  doc: Record<string, unknown>,
): Promise<void> {
  const has = (key: string) =>
    Object.prototype.hasOwnProperty.call(doc, key) && doc[key] !== undefined;
  const userId =
    doc.user_id instanceof Types.ObjectId
      ? doc.user_id.toHexString()
      : String(doc.user_id);
  const kind = doc.user_id instanceof Types.ObjectId ? 'objectid' : 'string';
  await pool.query(
    `INSERT INTO "${schema}".gogosense_user_settings (
       id, user_id, user_id_kind,
       enabled, enabled_present,
       usage_stats_enabled, usage_stats_enabled_present,
       notification_listener_enabled, notification_listener_enabled_present,
       screenshot_recovery_enabled, screenshot_recovery_enabled_present,
       background_prompts_enabled, background_prompts_enabled_present
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      oidHex(doc._id),
      userId,
      kind,
      has('enabled') ? doc.enabled : null,
      has('enabled'),
      has('usage_stats_enabled') ? doc.usage_stats_enabled : null,
      has('usage_stats_enabled'),
      has('notification_listener_enabled')
        ? doc.notification_listener_enabled
        : null,
      has('notification_listener_enabled'),
      has('screenshot_recovery_enabled')
        ? doc.screenshot_recovery_enabled
        : null,
      has('screenshot_recovery_enabled'),
      has('background_prompts_enabled') ? doc.background_prompts_enabled : null,
      has('background_prompts_enabled'),
    ],
  );
}

function harness(pool: Pool, schema: string, brokenSchema: string) {
  return {
    port: () => new PostgresGototrackAdapter(pool, schema),
    reset: async () => {
      await pool.query(
        `TRUNCATE
           "${schema}".gogosense_merchants,
           "${schema}".gogosense_user_settings,
           "${schema}".gogosense_detection_events,
           "${schema}".gogosense_activation_events,
           "${schema}".gogosense_screenshot_jobs,
           "${schema}".offers
         RESTART IDENTITY`,
      );
    },
    seedMerchant: (doc: Record<string, unknown>) =>
      seedMerchantRow(pool, schema, doc),
    seedOffer: (doc: Record<string, unknown>) =>
      seedOfferRow(pool, schema, doc),
    seedSettings: (doc: Record<string, unknown>) =>
      seedSettingsRow(pool, schema, doc),
    merchants: async () => {
      const res = await pool.query(
        `SELECT id, merchant_id, brand_id, brand_slug, merchant_name,
                offer_id, network_merchant_id, enabled
         FROM "${schema}".gogosense_merchants
         ORDER BY seq`,
      );
      return res.rows.map((r) => ({ ...r, _id: r.id }));
    },
    settings: async () => {
      const res = await pool.query(
        `SELECT id, user_id, user_id_kind,
                enabled, enabled_present,
                usage_stats_enabled, usage_stats_enabled_present
         FROM "${schema}".gogosense_user_settings
         ORDER BY id`,
      );
      return res.rows.map((r) => {
        const out: Record<string, unknown> = {
          _id: r.id,
          user_id: r.user_id,
        };
        if (r.enabled_present) out.enabled = r.enabled;
        if (r.usage_stats_enabled_present) {
          out.usage_stats_enabled = r.usage_stats_enabled;
        }
        return out;
      });
    },
    detections: async () => {
      const res = await pool.query(
        `SELECT id, user_id, detection_method, matched,
                ${utc('observed_at')}, ${utc('expires_at')}
         FROM "${schema}".gogosense_detection_events
         ORDER BY id`,
      );
      return res.rows.map((r) => ({
        ...r,
        _id: r.id,
        observed_at: r.observed_at ? new Date(r.observed_at) : undefined,
        expires_at: r.expires_at ? new Date(r.expires_at) : undefined,
      }));
    },
    activations: async () => {
      const res = await pool.query(
        `SELECT id, user_id, detection_event_id, merchant_id, offer_id,
                network_merchant_id, source, deeplink, ${utc('created_at')}
         FROM "${schema}".gogosense_activation_events
         ORDER BY id`,
      );
      return res.rows.map((r) => ({
        ...r,
        _id: r.id,
        createdAt: r.created_at ? new Date(r.created_at) : undefined,
      }));
    },
    screenshotJobs: async () => {
      const res = await pool.query(
        `SELECT id, user_id, status, upload_url, ${utc('expires_at')}
         FROM "${schema}".gogosense_screenshot_jobs
         ORDER BY id`,
      );
      return res.rows.map((r) => ({
        ...r,
        _id: r.id,
        expires_at: new Date(r.expires_at),
      }));
    },
    broken: () => new PostgresGototrackAdapter(pool, brokenSchema),
  };
}

describePostgres('PostgresGototrackAdapter on PostgreSQL 19 (#6413)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let brokenSchema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('main');
    brokenSchema = await server.createSchema('broken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);
    await createBrokenViews(pool, brokenSchema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  describeGototrackPortContract('PostgreSQL', () =>
    harness(pool, schema, brokenSchema),
  );

  it('refuses an invalid schema identifier', () => {
    expect(
      () => new PostgresGototrackAdapter({} as PgConnection, 'bad"; DROP'),
    ).toThrow(/schema/i);
  });

  describe('PostgreSQL-specific behavior and edge cases', () => {
    let h: ReturnType<typeof harness>;

    beforeEach(async () => {
      h = harness(pool, schema, brokenSchema);
      await h.reset();
    });

    it('preserves store insertion order (seq) in listEnabledMerchants even when later id sorts lower', async () => {
      await h.seedMerchant({
        _id: 'ffffffffffffffffffffffff',
        merchant_id: 'first',
        brand_id: 'b1',
        brand_slug: 'first',
        merchant_name: 'First',
        offer_id: 1,
        network_merchant_id: 1,
        enabled: true,
        confidence_threshold: 0.85,
      });
      await h.seedMerchant({
        _id: '000000000000000000000001',
        merchant_id: 'second',
        brand_id: 'b2',
        brand_slug: 'second',
        merchant_name: 'Second',
        offer_id: 2,
        network_merchant_id: 2,
        enabled: true,
        confidence_threshold: 0.75,
      });
      const rows = await h.port().listEnabledMerchants();
      expect(rows.map((r) => r.merchant_id)).toEqual(['first', 'second']);
      expect(rows[0].confidence_threshold).toBe(0.85);
    });

    it('readLiveCatalogOffers evaluates customerLiveOfferFilter(country) including NULL flags and country eligibility', async () => {
      await h.seedOffer({
        offer_id: 1,
        offer_name: 'live-th-null-flags',
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 2,
        offer_name: 'live-global-flag',
        is_global: true,
        countries_iso: ['SG'],
      });
      await h.seedOffer({
        offer_id: 3,
        offer_name: 'live-international-token',
        countries_iso: ['INTERNATIONAL'],
      });
      await h.seedOffer({
        offer_id: 4,
        offer_name: 'excluded-disabled',
        disabled: true,
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 5,
        offer_name: 'excluded-pending',
        status: 'pending_review',
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 6,
        offer_name: 'excluded-rejected',
        status: 'rejected',
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 7,
        offer_name: 'excluded-unavailable',
        partner_availability: 'unavailable',
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 8,
        offer_name: 'excluded-no-cashback',
        cashback_allowed: false,
        countries_iso: ['TH'],
      });
      await h.seedOffer({
        offer_id: 9,
        offer_name: 'excluded-other-country',
        countries_iso: ['MY'],
      });

      const rows = await h
        .port()
        .readLiveCatalogOffers(customerLiveOfferFilter('TH'));
      expect(rows.map((r) => r.offer_id).sort((a, b) => a! - b!)).toEqual([
        1, 2, 3,
      ]);
    });

    it('offerCashbackAllowedReads checks Involve, legacy null source, wrapped provider_offer_id, and other sources', async () => {
      await h.seedOffer({
        offer_id: 1001,
        source: 'involve',
        cashback_allowed: false,
      });
      await h.seedOffer({
        offer_id: 2001,
        source: 'involve',
        provider_offer_id: 1001,
        cashback_allowed: true,
      });
      await h.seedOffer({
        offer_id: 3337,
        source: null,
        cashback_allowed: false,
      });
      await h.seedOffer({
        offer_id: 1005,
        source: 'accesstrade',
        cashback_allowed: false,
      });

      const reads = h.port().offerCashbackAllowedReads();
      await expect(reads.existsFlaggedInvolveProgramme(1001)).resolves.toBe(
        true,
      );
      await expect(reads.existsFlaggedInvolveProgramme(3337)).resolves.toBe(
        true,
      );
      await expect(reads.existsFlaggedInvolveProgramme(1005)).resolves.toBe(
        false,
      );
      await expect(
        reads.distinctInvolveProviderOfferIds(2001),
      ).resolves.toEqual([1001]);
      await expect(reads.existsInvolveProgrammeForbidden(1001)).resolves.toBe(
        true,
      );
      await expect(reads.existsInvolveProgrammeForbidden(3337)).resolves.toBe(
        true,
      );
      await expect(
        reads.existsProgrammeForbiddenForSource('accesstrade', 1005),
      ).resolves.toBe(true);
      await expect(
        reads.existsProgrammeForbiddenForSource('involve', 1005),
      ).resolves.toBe(false);

      const brokenReads = h.broken().offerCashbackAllowedReads();
      await expect(
        brokenReads.existsFlaggedInvolveProgramme(1001),
      ).rejects.toThrow();
      await expect(
        brokenReads.distinctInvolveProviderOfferIds(2001),
      ).rejects.toThrow();
      await expect(
        brokenReads.existsInvolveProgrammeForbidden(1001),
      ).rejects.toThrow();
      await expect(
        brokenReads.existsProgrammeForbiddenForSource('involve', 1001),
      ).rejects.toThrow();
    });

    it('keeps string user_id owners isolated from ObjectId user_id owners in settings and activations', async () => {
      const hex = '64b000000000000000000077';
      await h.seedSettings({
        user_id: new Types.ObjectId(hex),
        enabled: false,
      });
      await expect(h.port().readUserSettings(hex)).resolves.toBeNull();

      const updated = await h.port().upsertUserSettings(hex, { enabled: true });
      expect(updated).toMatchObject({
        user_id: hex,
        enabled: true,
        screenshot_recovery_enabled: true,
        usage_stats_enabled: false,
      });
      expect(await h.port().readUserSettings(hex)).toMatchObject({
        user_id: hex,
        enabled: true,
      });

      const detHex = new Types.ObjectId().toHexString();
      await h.port().insertActivationEvent({
        user_id: new Types.ObjectId(hex),
        detection_event_id: detHex,
        merchant_id: 'm1',
        offer_id: 1,
        network_merchant_id: 1,
        source: 'gototrack',
        deeplink: 'https://invol.co/oid',
      });
      await expect(
        h.port().findActivationByUserAndDetection(hex, detHex),
      ).resolves.toBeNull();
      await expect(h.port().listMemberActivations(hex)).resolves.toEqual([]);
    });

    it('preserves explicit null vs absent fields via null_fields on detection and activation rows', async () => {
      const member = '64b000000000000000000088';
      const det = await h.port().insertDetectionEvent({
        user_id: member,
        detection_method: 'android_package',
        matched: false,
        package_name: null,
        app_version: null,
        observed_at: new Date('2099-01-01T00:00:00.000Z'),
        expires_at: new Date('2100-01-01T00:00:00.000Z'),
        platform: 'android',
        recommended_action: 'ignore',
      });
      expect(det.package_name).toBeNull();
      expect(det.app_version).toBeNull();
      expect('url' in det).toBe(false);

      const list = await h.port().listMemberDetections(member);
      expect(list[0].package_name).toBeNull();
      expect('url' in list[0]).toBe(false);
    });

    it('findMatchedDetection scopes _id, user_id, merchant_id, network_merchant_id and matched', async () => {
      const member = '64b000000000000000000055';
      const target = await h.port().insertDetectionEvent({
        user_id: member,
        detection_method: 'android_package',
        merchant_id: 'm-target',
        network_merchant_id: 505,
        matched: true,
        observed_at: new Date('2099-01-01T00:00:00.000Z'),
        expires_at: new Date('2100-01-01T00:00:00.000Z'),
        platform: 'android',
        recommended_action: 'activate',
      });
      const found = await h.port().findMatchedDetection({
        _id: new Types.ObjectId(String(target._id)),
        user_id: member,
        merchant_id: 'm-target',
        network_merchant_id: 505,
        matched: true,
      });
      expect(String(found?._id)).toBe(String(target._id));
      await expect(
        h.port().findMatchedDetection({
          _id: new Types.ObjectId(String(target._id)),
          user_id: member.toUpperCase(),
          merchant_id: 'm-target',
          network_merchant_id: 505,
          matched: true,
        }),
      ).resolves.toBeNull();
    });

    it('insertScreenshotJob honors explicit timestamps and confidence_score', async () => {
      const member = '64b000000000000000000066';
      const expiresAt = new Date('2100-01-01T00:00:00.000Z');
      const created = await h.port().insertScreenshotJob({
        user_id: member,
        confidence_score: 0.925,
        expires_at: expiresAt,
      });
      expect(created.status).toBe('pending');
      expect(created.confidence_score).toBe(0.925);
      expect(isoOrNull(created.expires_at)).toBe(expiresAt.toISOString());
    });
  });

  describeZones(`with the database TimeZone ${ZONE}`, () => {
    let zonePool: Pool;
    let database: string;
    const previousTz = process.env.TZ;

    beforeAll(async () => {
      const current = await pool.query(
        'SELECT quote_ident(current_database()) AS name',
      );
      database = (current.rows[0] as { name: string }).name;
      await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
      process.env.TZ = ZONE;
      zonePool = server.newPool(4);
    });

    afterAll(async () => {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
      await server
        .newPool(1)
        .query(`ALTER DATABASE ${database} RESET TimeZone`);
    });

    describeGototrackPortContract(`PostgreSQL, ${ZONE}`, () =>
      harness(zonePool, schema, brokenSchema),
    );
  });
});
