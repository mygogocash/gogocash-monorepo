import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { parseIsoDateOrNull, utcCol } from './involve-deeplink.postgres';
import {
  describeInvolveTrackingLivenessPortContract,
  type InvolveTrackingLivenessContractHarness,
  type TrackingLivenessStoreFault,
} from './involve-tracking-liveness.port.contract';
import { PostgresInvolveTrackingLivenessAdapter } from './involve-tracking-liveness.postgres.adapter';

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[involve-tracking-liveness postgres spec] skipped: ${skipReason}`,
  );
}

const ZONE = 'America/New_York';
const describeZones =
  skipReason === null && !externalPostgresConfigured()
    ? describe
    : describe.skip;

async function createBrokenViews(
  pool: Pool,
  brokenSchema: string,
): Promise<void> {
  await pool.query(`
    CREATE VIEW "${brokenSchema}".offers AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS source,
           (1 / 0)::bigint AS offer_id,
           (1 / 0)::bigint AS merchant_id,
           (1 / 0)::text AS offer_name,
           (1 / 0)::text AS offer_name_display,
           (1 / 0)::bigint AS provider_offer_id,
           (1 / 0)::bigint AS provider_merchant_id,
           (1 / 0)::text AS tracking_link,
           false AS disabled,
           (1 / 0)::text AS status,
           (1 / 0)::text AS partner_availability,
           false AS cashback_allowed,
           false AS is_global,
           'null'::jsonb AS countries_iso,
           (1 / 0)::text AS tracking_hop_class,
           now() AS tracking_hop_probed_at,
           0::integer AS tracking_hop_status,
           (1 / 0)::text AS tracking_hop_host,
           (1 / 0)::text AS tracking_hop_error,
           (1 / 0)::bigint AS tracking_hop_remap_previous_offer_id,
           (1 / 0)::bigint AS tracking_hop_remap_next_offer_id,
           now() AS tracking_relinked_at,
           (1 / 0)::bigint AS tracking_relink_from_offer_id,
           (1 / 0)::bigint AS tracking_relink_to_offer_id,
           (1 / 0)::text AS tracking_liveness_applied_by_type,
           (1 / 0)::text AS tracking_liveness_applied_by_id,
           (1 / 0)::text AS tracking_liveness_applied_by_label,
           now() AS tracking_liveness_applied_at,
           (1 / 0)::text AS tracking_liveness_unhide_override_reason,
           false AS tracking_liveness_skip_auto_hide,
           (1 / 0)::text AS partner_hidden_reason,
           now() AS partner_hidden_at,
           (1 / 0)::text AS partner_hidden_by_type,
           (1 / 0)::text AS partner_hidden_by_id,
           (1 / 0)::text AS partner_hidden_by_label,
           false AS partner_hidden_was_live,
           now() AS partner_last_synced_at,
           (1 / 0)::text AS partner_last_sync_state,
           (1 / 0)::text AS partner_last_sync_error,
           now() AS created_at,
           now() AS updated_at,
           ARRAY[]::text[] AS stored_null_keys,
           'null'::jsonb AS extra
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;

    CREATE VIEW "${brokenSchema}".involve_tracking_liveness_runs AS
    SELECT (1 / 0)::text AS id,
           (1 / 0)::text AS kind,
           (1 / 0)::text AS status,
           0::integer AS total,
           0::integer AS completed,
           'null'::jsonb AS counts,
           (1 / 0)::text AS error_code,
           now() AS started_at,
           now() AS finished_at,
           now() AS progressed_at,
           (1 / 0)::text AS actor_type,
           (1 / 0)::text AS actor_id,
           (1 / 0)::text AS actor_label,
           'null'::jsonb AS country_set,
           now() AS created_at,
           now() AS updated_at
    FROM (VALUES (1)) AS v(n) WHERE v.n / (v.n - 1) = 1;
  `);
}

function buildHarness(
  pool: Pool,
  schema: string,
  brokenSchema: string,
): InvolveTrackingLivenessContractHarness {
  let commandRecorder: ((label: string) => void) | undefined;
  const adapter = new PostgresInvolveTrackingLivenessAdapter(pool, schema, {
    onCommand: (label) => commandRecorder?.(label),
  });
  const offersTable = `"${schema}".offers`;
  const runsTable = `"${schema}".involve_tracking_liveness_runs`;

  return {
    supportsDuplicateOfferIdentity: false,
    port: () => adapter,
    reset: async () => {
      await pool.query(`TRUNCATE ${offersTable}, ${runsTable}`);
    },
    seedOffer: async (row) => {
      const id = String(row._id);
      const nullKeys: string[] = [];
      for (const [k, v] of Object.entries(row)) {
        if (v === null) nullKeys.push(k);
      }
      await pool.query(
        `INSERT INTO ${offersTable} (
          id, source, source_kind, offer_id, merchant_id, offer_name, offer_name_display,
          provider_offer_id, provider_merchant_id, tracking_link, disabled, status,
          partner_availability, cashback_allowed, is_global, countries_iso,
          tracking_hop_class, tracking_hop_probed_at, tracking_hop_status,
          tracking_hop_host, tracking_hop_error, tracking_liveness_skip_auto_hide,
          partner_hidden_reason, partner_hidden_at, partner_hidden_by_type,
          partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
          partner_last_synced_at, partner_last_sync_state, partner_last_sync_error,
          stored_null_keys, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16::jsonb,
          $17, $18::timestamptz, $19,
          $20, $21, $22,
          $23, $24::timestamptz, $25,
          $26, $27, $28,
          $29::timestamptz, $30, $31,
          $32::text[], $33::timestamptz
        )`,
        [
          id,
          row.source ?? null,
          'source' in row ? (row.source === null ? 'null' : 'string') : null,
          row.offer_id ?? null,
          row.merchant_id ?? null,
          row.offer_name ?? null,
          row.offer_name_display ?? null,
          row.provider_offer_id ?? null,
          row.provider_merchant_id ?? null,
          row.tracking_link ?? null,
          row.disabled ?? null,
          row.status ?? null,
          row.partner_availability ?? null,
          row.cashback_allowed ?? null,
          row.is_global ?? null,
          row.countries_iso !== undefined
            ? JSON.stringify(row.countries_iso)
            : null,
          row.tracking_hop_class ?? null,
          row.tracking_hop_probed_at instanceof Date
            ? row.tracking_hop_probed_at.toISOString()
            : null,
          row.tracking_hop_status ?? null,
          row.tracking_hop_host ?? null,
          row.tracking_hop_error ?? null,
          row.tracking_liveness_skip_auto_hide ?? null,
          row.partner_hidden_reason ?? null,
          row.partner_hidden_at instanceof Date
            ? row.partner_hidden_at.toISOString()
            : null,
          row.partner_hidden_by_type ?? null,
          row.partner_hidden_by_id ?? null,
          row.partner_hidden_by_label ?? null,
          row.partner_hidden_was_live ?? null,
          row.partner_last_synced_at instanceof Date
            ? row.partner_last_synced_at.toISOString()
            : null,
          row.partner_last_sync_state ?? null,
          row.partner_last_sync_error ?? null,
          nullKeys.length > 0 ? nullKeys : null,
          row.updatedAt instanceof Date ? row.updatedAt.toISOString() : null,
        ],
      );
    },
    seedRun: async (row) => {
      await pool.query(
        `INSERT INTO ${runsTable} (
          id, kind, status, total, completed, counts, error_code,
          started_at, finished_at, progressed_at,
          actor_type, actor_id, actor_label, country_set,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6::jsonb, $7,
          $8::timestamptz, $9::timestamptz, $10::timestamptz,
          $11, $12, $13, $14::jsonb,
          $15::timestamptz, $16::timestamptz
        )`,
        [
          String(row._id),
          row.kind,
          row.status,
          row.total ?? 0,
          row.completed ?? 0,
          JSON.stringify(row.counts ?? {}),
          row.error_code ?? null,
          row.started_at instanceof Date ? row.started_at.toISOString() : null,
          row.finished_at instanceof Date
            ? row.finished_at.toISOString()
            : null,
          row.progressed_at instanceof Date
            ? row.progressed_at.toISOString()
            : null,
          row.actor_type,
          row.actor_id,
          row.actor_label,
          JSON.stringify(row.country_set ?? 'all'),
          row.createdAt instanceof Date
            ? row.createdAt.toISOString()
            : new Date().toISOString(),
          row.updatedAt instanceof Date
            ? row.updatedAt.toISOString()
            : new Date().toISOString(),
        ],
      );
    },
    offers: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, source, offer_id, merchant_id, offer_name, offer_name_display,
                provider_offer_id, provider_merchant_id, tracking_link, disabled,
                status, partner_availability, cashback_allowed, is_global, countries_iso,
                tracking_hop_class, ${utcCol('tracking_hop_probed_at')},
                tracking_hop_status, tracking_hop_host, tracking_hop_error,
                tracking_liveness_applied_by_type, tracking_liveness_applied_by_id,
                tracking_liveness_applied_by_label, ${utcCol('tracking_liveness_applied_at')},
                tracking_liveness_skip_auto_hide, partner_hidden_reason,
                ${utcCol('partner_hidden_at')}, partner_hidden_by_type,
                partner_hidden_by_id, partner_hidden_by_label, partner_hidden_was_live,
                ${utcCol('partner_last_synced_at')}, partner_last_sync_state,
                partner_last_sync_error, stored_null_keys
         FROM ${offersTable} ORDER BY id ASC`,
      );
      return rows.map((r) => {
        const nullKeys = new Set((r.stored_null_keys as string[] | null) ?? []);
        const out: Record<string, unknown> = { _id: String(r.id) };
        for (const [key, val] of Object.entries(r)) {
          if (key === 'id' || key === 'stored_null_keys') continue;
          if (val !== null && val !== undefined) {
            if (
              key === 'tracking_hop_probed_at' ||
              key === 'tracking_liveness_applied_at' ||
              key === 'partner_hidden_at' ||
              key === 'partner_last_synced_at'
            ) {
              out[key] = parseIsoDateOrNull(val);
            } else if (
              key === 'offer_id' ||
              key === 'merchant_id' ||
              key === 'provider_offer_id' ||
              key === 'provider_merchant_id' ||
              key === 'tracking_hop_status'
            ) {
              out[key] = Number(val);
            } else {
              out[key] = val;
            }
          } else if (nullKeys.has(key)) {
            out[key] = null;
          }
        }
        return out;
      });
    },
    runs: async () => {
      const { rows } = await pool.query<Record<string, unknown>>(
        `SELECT id, kind, status, total, completed, counts, error_code,
                ${utcCol('started_at')}, ${utcCol('finished_at')},
                ${utcCol('progressed_at')}, actor_type, actor_id, actor_label,
                country_set, ${utcCol('created_at')}, ${utcCol('updated_at')}
         FROM ${runsTable} ORDER BY id ASC`,
      );
      return rows.map((r) => ({
        _id: String(r.id),
        kind: r.kind,
        status: r.status,
        total: Number(r.total),
        completed: Number(r.completed),
        counts: r.counts,
        error_code: r.error_code ?? null,
        started_at: parseIsoDateOrNull(r.started_at),
        finished_at: parseIsoDateOrNull(r.finished_at),
        progressed_at: parseIsoDateOrNull(r.progressed_at),
        actor_type: r.actor_type,
        actor_id: r.actor_id,
        actor_label: r.actor_label,
        country_set: r.country_set,
        createdAt: parseIsoDateOrNull(r.created_at),
        updatedAt: parseIsoDateOrNull(r.updated_at),
      }));
    },
    broken: (fault: TrackingLivenessStoreFault) => {
      switch (fault) {
        case 'offer-read':
        case 'offer-write':
        case 'run-read':
        case 'run-write':
        case 'run-index':
          return new PostgresInvolveTrackingLivenessAdapter(pool, brokenSchema);
        case 'offer-aggregate-sync':
        case 'offer-count-sync':
        case 'run-findOne-sync':
          return new PostgresInvolveTrackingLivenessAdapter(pool, schema, {
            syncFault: fault,
          });
      }
    },
    recordListHealthCommands: async (run) => {
      const recorded: string[] = [];
      commandRecorder = (label) => recorded.push(label);
      try {
        await run();
      } finally {
        commandRecorder = undefined;
      }
      return recorded;
    },
  };
}

describePostgres(
  'PostgresInvolveTrackingLivenessAdapter contract against PostgreSQL (#6398 Part 4 PR B)',
  () => {
    jest.setTimeout(120_000);
    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;

    beforeAll(async () => {
      server = await startTestPostgres();
      pool = server.newPool(4);
      schema = await server.createSchema('involveliveness');
      brokenSchema = await server.createSchema('involvelivenessbroken');
      await applyAllMigrations(pool, schema);
      await createBrokenViews(pool, brokenSchema);
    });

    afterAll(async () => {
      await server?.stop();
    });

    describeInvolveTrackingLivenessPortContract('PostgreSQL', () =>
      buildHarness(pool, schema, brokenSchema),
    );

    describeZones(`with the database TimeZone ${ZONE}`, () => {
      let zonePool: Pool;
      let database: string;
      const previousTz = process.env.TZ;

      beforeAll(async () => {
        const current = await pool.query<{ name: string }>(
          'SELECT quote_ident(current_database()) AS name',
        );
        database = current.rows[0].name;
        await pool.query(`ALTER DATABASE ${database} SET TimeZone = '${ZONE}'`);
        process.env.TZ = ZONE;
        zonePool = server.newPool(4);
        const tzRow = await zonePool.query<{ tz: string }>(
          "SELECT current_setting('TIMEZONE') AS tz",
        );
        expect(tzRow.rows[0].tz).toBe(ZONE);
      });

      afterAll(async () => {
        if (previousTz === undefined) delete process.env.TZ;
        else process.env.TZ = previousTz;
        await server
          .newPool(1)
          .query(`ALTER DATABASE ${database} RESET TimeZone`);
      });

      describeInvolveTrackingLivenessPortContract(
        'PostgreSQL America/New_York',
        () => buildHarness(zonePool, schema, brokenSchema),
      );
    });

    describe('offers compat-marker regression (#592)', () => {
      it('decodes compat markers on findOfferById and listHealthPage without leaking _pg_* keys and cleans them on offerUpdateOne', async () => {
        const offersTable = `"${schema}".offers`;
        const offerId = 'cccc00000000000000000001';
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
        await pool.query(
          `INSERT INTO ${offersTable} (
            id, source, source_kind, offer_id, offer_id_kind,
            provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
            disabled, disabled_text, tracking_hop_host,
            stored_null_keys, extra
          ) VALUES (
            $1, 'involve', 'null', 3001, 'number',
            NULL, 'string', '"str-99"'::jsonb,
            NULL, 'false', NULL,
            ARRAY['partner_hidden_reason', 'updatedAt', 'updated_at']::text[],
            '{"_pg_source_is_null":true,"_pg_raw_overrides":{"tracking_hop_host":"raw.example"},"_pg_null_fields":["partner_hidden_reason"],"_pg_extra_field":true,"custom_tag":"keep","nested_null":{"k":null}}'::jsonb
          )`,
          [offerId],
        );

        const adapter = new PostgresInvolveTrackingLivenessAdapter(
          pool,
          schema,
        );
        const objectId = new Types.ObjectId(offerId);
        const loaded = await adapter.findOfferById(objectId);
        expect(loaded).not.toBeNull();
        expect(loaded?.disabled).toBe('false');
        expect(loaded?.source).toBeNull();
        expect(loaded?.provider_offer_id).toBe('str-99');
        expect(loaded?.tracking_hop_host).toBe('raw.example');
        expect(loaded?.partner_hidden_reason).toBeNull();
        expect(loaded?.custom_tag).toBe('keep');
        expect(loaded?.nested_null).toEqual({ k: null });
        expect(loaded?._pg_source_is_null).toBeUndefined();
        expect(loaded?._pg_raw_overrides).toBeUndefined();
        expect(loaded?._pg_null_fields).toBeUndefined();
        expect(loaded?._pg_extra_field).toBeUndefined();

        const listed = await adapter.listHealthPage({}, 1, 10);
        expect(listed).toHaveLength(1);
        expect(listed[0]?.disabled).toBe('false');
        expect(listed[0]?.source).toBeNull();

        await adapter.offerUpdateOne(
          { _id: objectId },
          {
            $set: {
              disabled: true,
              source: 'involve',
              provider_offer_id: 99,
              partner_hidden_reason: 'dead',
            },
          },
        );

        const { rows } = await pool.query<Record<string, unknown>>(
          `SELECT disabled, disabled_text, source, source_kind,
                  provider_offer_id, provider_offer_id_kind, provider_offer_id_raw,
                  stored_null_keys, extra
           FROM ${offersTable} WHERE id = $1`,
          [offerId],
        );
        expect(rows[0].disabled).toBe(true);
        expect(rows[0].disabled_text).toBeNull();
        expect(rows[0].source).toBe('involve');
        expect(rows[0].source_kind).toBe('string');
        expect(Number(rows[0].provider_offer_id)).toBe(99);
        expect(rows[0].provider_offer_id_kind).toBe('number');
        expect(rows[0].provider_offer_id_raw).toBeNull();
        expect(rows[0].stored_null_keys).toBeNull();
        expect(rows[0].extra).toEqual({
          _pg_raw_overrides: { tracking_hop_host: 'raw.example' },
          _pg_extra_field: true,
          custom_tag: 'keep',
          nested_null: { k: null },
        });
        await pool.query(`TRUNCATE ${offersTable} CASCADE`);
      });
    });
  },
);
