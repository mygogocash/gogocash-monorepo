import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { STUCK_RESERVATION_GRACE_MS } from 'src/ops-alert/stuck-mint-reservation-alert.service';

import {
  InvolveMintReservationPort,
  MINT_RESERVATION_LEASE_MS,
  MINT_RESERVATION_REJECTION_COOLDOWN_MS,
  type MintReservationAcquired,
  type MintReservationHolder,
  type MintReservationIdentity,
  type MintReservationRejection,
  type MintReservationRow,
} from './involve-mint-reservation.port';
import { AFFILIATE_MINT_RESERVATION_RETENTION_MS } from './schemas/affiliate-mint-reservation.schema';

const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const RESERVATION_COLUMNS = pgRaw(
  `id,
   source, source_kind,
   user_id, user_id_kind,
   offer_id::text AS offer_id, offer_id_kind,
   merchant_id::text AS merchant_id, merchant_id_kind,
   destination_hash, destination_hash_kind,
   destination_url, destination_url_kind,
   status, owner_token, attempt_token,
   ${utcCol('lease_expires_at')}, lease_expires_at_kind,
   ${utcCol('provider_started_at')}, provider_started_at_kind,
   ${utcCol('provider_succeeded_at')},
   ${utcCol('provider_rejected_at')},
   provider_status_code, provider_status_code_kind,
   ${utcCol('committed_at')},
   ${utcCol('pre_mint_failed_at')},
   failure_code,
   tracked_deeplink, tracked_deeplink_kind,
   ${utcCol('expires_at')},
   ${utcCol('created_at')},
   ${utcCol('updated_at')},
   ${utcCol('ops_alerted_at')}`,
);

type RawReservationRow = {
  id: string;
  source: string | null;
  source_kind: string | null;
  user_id: string | null;
  user_id_kind: string | null;
  offer_id: string | null;
  offer_id_kind: string | null;
  merchant_id: string | null;
  merchant_id_kind: string | null;
  destination_hash: string | null;
  destination_hash_kind: string | null;
  destination_url: string | null;
  destination_url_kind: string | null;
  status: MintReservationRow['status'] | null;
  owner_token: string | null;
  attempt_token: string | null;
  lease_expires_at: string | null;
  lease_expires_at_kind: string | null;
  provider_started_at: string | null;
  provider_started_at_kind: string | null;
  provider_succeeded_at: string | null;
  provider_rejected_at: string | null;
  provider_status_code: number | null;
  provider_status_code_kind: string | null;
  committed_at: string | null;
  pre_mint_failed_at: string | null;
  failure_code: string | null;
  tracked_deeplink: string | null;
  tracked_deeplink_kind: string | null;
  expires_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  ops_alerted_at: string | null;
};

function requireObjectIdHex(userId: string): string {
  if (!OBJECT_ID_HEX.test(userId)) {
    throw new Error(`Invalid userId for involve mint reservation: ${userId}`);
  }
  return userId.toLowerCase();
}

function assignPresence<T>(
  out: Record<string, unknown>,
  key: string,
  kind: string | null,
  value: unknown,
  decode: (raw: unknown) => T,
): void {
  if (kind === 'value') {
    out[key] = decode(value);
  } else if (kind === 'null') {
    out[key] = null;
  }
}

function rowToMintReservationRow(raw: RawReservationRow): MintReservationRow {
  const out: Record<string, unknown> = {
    _id: raw.id,
  };

  assignPresence(out, 'source', raw.source_kind, raw.source, (v) => String(v));
  assignPresence(out, 'user_id', raw.user_id_kind, raw.user_id, (v) =>
    String(v),
  );
  assignPresence(out, 'offer_id', raw.offer_id_kind, raw.offer_id, (v) =>
    Number(v),
  );
  assignPresence(
    out,
    'merchant_id',
    raw.merchant_id_kind,
    raw.merchant_id,
    (v) => Number(v),
  );
  assignPresence(
    out,
    'destination_hash',
    raw.destination_hash_kind,
    raw.destination_hash,
    (v) => String(v),
  );
  assignPresence(
    out,
    'destination_url',
    raw.destination_url_kind,
    raw.destination_url,
    (v) => String(v),
  );

  if (raw.status !== null) out.status = raw.status;
  if (raw.owner_token !== null) out.owner_token = raw.owner_token;
  if (raw.attempt_token !== null) out.attempt_token = raw.attempt_token;

  assignPresence(
    out,
    'lease_expires_at',
    raw.lease_expires_at_kind,
    raw.lease_expires_at,
    (v) => new Date(String(v)),
  );
  assignPresence(
    out,
    'provider_started_at',
    raw.provider_started_at_kind,
    raw.provider_started_at,
    (v) => new Date(String(v)),
  );

  if (raw.provider_succeeded_at !== null) {
    out.provider_succeeded_at = new Date(raw.provider_succeeded_at);
  }
  if (raw.provider_rejected_at !== null) {
    out.provider_rejected_at = new Date(raw.provider_rejected_at);
  }

  assignPresence(
    out,
    'provider_status_code',
    raw.provider_status_code_kind,
    raw.provider_status_code,
    (v) => Number(v),
  );

  if (raw.committed_at !== null) {
    out.committed_at = new Date(raw.committed_at);
  }
  if (raw.pre_mint_failed_at !== null) {
    out.pre_mint_failed_at = new Date(raw.pre_mint_failed_at);
  }
  if (raw.failure_code !== null) {
    out.failure_code = raw.failure_code;
  }

  assignPresence(
    out,
    'tracked_deeplink',
    raw.tracked_deeplink_kind,
    raw.tracked_deeplink,
    (v) => String(v),
  );

  if (raw.expires_at !== null) out.expires_at = new Date(raw.expires_at);
  if (raw.created_at !== null) out.created_at = new Date(raw.created_at);
  if (raw.updated_at !== null) out.updated_at = new Date(raw.updated_at);
  if (raw.ops_alerted_at !== null) {
    out.ops_alerted_at = new Date(raw.ops_alerted_at);
  }

  return out as MintReservationRow;
}

/**
 * `InvolveMintReservationPort` on PostgreSQL through direct `pg` (`pg-sql.ts`),
 * backed by `affiliate_mint_reservations` (`0029_affiliate_mint_reservations.sql`).
 */
export class PostgresInvolveMintReservationAdapter extends InvolveMintReservationPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.table = pgTable('affiliate_mint_reservations', schema);
    this.db = toPgExecutor(connection);
  }

  async acquire(
    id: string,
    identity: MintReservationIdentity,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationAcquired> {
    const userId = requireObjectIdHex(identity.userId);
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();
    const nowIso = now.toISOString();

    const inserted = await this.db.queryOne<RawReservationRow>(pgSql`
      INSERT INTO ${this.table} (
        id,
        source, source_kind, source_raw,
        user_id, user_id_kind, user_id_raw,
        offer_id, offer_id_kind, offer_id_raw,
        merchant_id, merchant_id_kind, merchant_id_raw,
        destination_hash, destination_hash_kind, destination_hash_raw,
        destination_url, destination_url_kind, destination_url_raw,
        status,
        owner_token, attempt_token,
        lease_expires_at, lease_expires_at_kind, lease_expires_at_raw,
        expires_at, created_at, updated_at
      )
      VALUES (
        ${id},
        ${identity.source}, 'value', NULL,
        ${userId}, 'value', NULL,
        ${String(identity.offerId)}::numeric, 'value', NULL,
        ${String(identity.merchantId)}::numeric, 'value', NULL,
        ${identity.destinationHash}, 'value', NULL,
        ${identity.destinationUrl}, 'value', NULL,
        'reserved',
        ${holder.ownerToken}, ${holder.attemptToken},
        ${leaseExpiresAt}::timestamptz, 'value', NULL,
        ${expiresAt}::timestamptz, ${nowIso}::timestamptz, ${nowIso}::timestamptz
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING ${RESERVATION_COLUMNS}
    `);

    if (!inserted) return { outcome: 'duplicate' };
    return { outcome: 'inserted', row: rowToMintReservationRow(inserted) };
  }

  async findById(id: string): Promise<MintReservationRow | null> {
    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      SELECT ${RESERVATION_COLUMNS}
      FROM ${this.table}
      WHERE id = ${id}
      LIMIT 1
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async reclaimExpiredUnstarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'reserved',
          owner_token = ${holder.ownerToken},
          attempt_token = ${holder.attemptToken},
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND status = 'reserved'
        AND provider_started_at_kind IS NULL
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at <= ${nowIso}::timestamptz
      RETURNING ${RESERVATION_COLUMNS}
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async reclaimPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'reserved',
          owner_token = ${holder.ownerToken},
          attempt_token = ${holder.attemptToken},
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          pre_mint_failed_at = NULL,
          failure_code = NULL
      WHERE id = ${id}
        AND status = 'pre_mint_failed'
        AND provider_started_at_kind IS NULL
      RETURNING ${RESERVATION_COLUMNS}
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async reclaimProviderRejected(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'reserved',
          owner_token = ${holder.ownerToken},
          attempt_token = ${holder.attemptToken},
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          provider_started_at = NULL,
          provider_started_at_kind = NULL,
          provider_started_at_raw = NULL,
          provider_rejected_at = NULL,
          provider_status_code = NULL,
          provider_status_code_kind = NULL,
          provider_status_code_raw = NULL,
          failure_code = NULL
      WHERE id = ${id}
        AND status = 'provider_rejected'
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at <= ${nowIso}::timestamptz
      RETURNING ${RESERVATION_COLUMNS}
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async reclaimExpiredUncertainProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const nowIso = now.toISOString();
    const cutoffIso = new Date(
      now.getTime() - STUCK_RESERVATION_GRACE_MS,
    ).toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'reserved',
          owner_token = ${holder.ownerToken},
          attempt_token = ${holder.attemptToken},
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          provider_started_at = NULL,
          provider_started_at_kind = NULL,
          provider_started_at_raw = NULL,
          ops_alerted_at = NULL
      WHERE id = ${id}
        AND status = 'provider_started'
        AND tracked_deeplink_kind IS NULL
        AND provider_status_code_kind IS NULL
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at <= ${cutoffIso}::timestamptz
      RETURNING ${RESERVATION_COLUMNS}
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async markPreMintFailed(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'pre_mint_failed',
          pre_mint_failed_at = ${nowIso}::timestamptz,
          failure_code = 'upstream_auth_failed',
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND status = 'reserved'
        AND owner_token = ${holder.ownerToken}
        AND attempt_token = ${holder.attemptToken}
        AND provider_started_at_kind IS NULL
    `);
    return updated > 0;
  }

  async markProviderStarted(
    id: string,
    holder: MintReservationHolder,
    now: Date,
  ): Promise<boolean> {
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_LEASE_MS,
    ).toISOString();

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'provider_started',
          provider_started_at = ${nowIso}::timestamptz,
          provider_started_at_kind = 'value',
          provider_started_at_raw = NULL,
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          updated_at = ${nowIso}::timestamptz,
          expires_at = NULL
      WHERE id = ${id}
        AND status = 'reserved'
        AND owner_token = ${holder.ownerToken}
        AND attempt_token = ${holder.attemptToken}
        AND provider_started_at_kind IS NULL
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at > ${nowIso}::timestamptz
    `);
    return updated > 0;
  }

  async markProviderRejected(
    id: string,
    holder: MintReservationHolder,
    rejection: MintReservationRejection,
    now: Date,
  ): Promise<boolean> {
    const nowIso = now.toISOString();
    const leaseExpiresAt = new Date(
      now.getTime() + MINT_RESERVATION_REJECTION_COOLDOWN_MS,
    ).toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'provider_rejected',
          provider_rejected_at = ${nowIso}::timestamptz,
          provider_status_code = ${rejection.statusCode},
          provider_status_code_kind = 'value',
          provider_status_code_raw = NULL,
          failure_code = ${rejection.failureCode},
          lease_expires_at = ${leaseExpiresAt}::timestamptz,
          lease_expires_at_kind = 'value',
          lease_expires_at_raw = NULL,
          expires_at = ${expiresAt}::timestamptz,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${id}
        AND status = 'provider_started'
        AND owner_token = ${holder.ownerToken}
        AND attempt_token = ${holder.attemptToken}
    `);
    return updated > 0;
  }

  async persistProviderResult(
    id: string,
    holder: MintReservationHolder,
    trackedDeeplink: string,
    now: Date,
  ): Promise<MintReservationRow | null> {
    const nowIso = now.toISOString();

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      UPDATE ${this.table}
      SET status = 'provider_succeeded',
          tracked_deeplink = ${trackedDeeplink},
          tracked_deeplink_kind = 'value',
          tracked_deeplink_raw = NULL,
          provider_succeeded_at = ${nowIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          expires_at = NULL
      WHERE id = ${id}
        AND status = 'provider_started'
        AND owner_token = ${holder.ownerToken}
        AND attempt_token = ${holder.attemptToken}
        AND lease_expires_at_kind = 'value'
        AND lease_expires_at > ${nowIso}::timestamptz
      RETURNING ${RESERVATION_COLUMNS}
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async findDurableResult(
    id: string,
    trackedDeeplink: string,
    holderFence: MintReservationHolder | null,
  ): Promise<MintReservationRow | null> {
    const fenceClause = holderFence
      ? pgSql`AND owner_token = ${holderFence.ownerToken} AND attempt_token = ${holderFence.attemptToken}`
      : pgRaw('');

    const row = await this.db.queryOne<RawReservationRow>(pgSql`
      SELECT ${RESERVATION_COLUMNS}
      FROM ${this.table}
      WHERE id = ${id}
        AND status IN ('provider_succeeded', 'committed')
        AND tracked_deeplink_kind = 'value'
        AND tracked_deeplink = ${trackedDeeplink}
        ${fenceClause}
      LIMIT 1
    `);
    return row ? rowToMintReservationRow(row) : null;
  }

  async markReservationCommitted(
    id: string,
    trackedDeeplink: string,
    now: Date,
  ): Promise<boolean> {
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    const updated = await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'committed',
          committed_at = ${nowIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          expires_at = ${expiresAt}::timestamptz
      WHERE id = ${id}
        AND status IN ('provider_succeeded', 'committed')
        AND tracked_deeplink_kind = 'value'
        AND tracked_deeplink = ${trackedDeeplink}
    `);
    return updated > 0;
  }

  async reconcileProviderSucceededFromCache(
    id: string,
    identity: MintReservationIdentity,
    trackedDeeplink: string,
    now: Date,
  ): Promise<void> {
    const userId = requireObjectIdHex(identity.userId);
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + AFFILIATE_MINT_RESERVATION_RETENTION_MS,
    ).toISOString();

    await this.db.execute(pgSql`
      UPDATE ${this.table}
      SET status = 'committed',
          committed_at = ${nowIso}::timestamptz,
          updated_at = ${nowIso}::timestamptz,
          expires_at = ${expiresAt}::timestamptz
      WHERE id = ${id}
        AND status = 'provider_succeeded'
        AND source_kind = 'value'
        AND source = ${identity.source}
        AND user_id_kind = 'value'
        AND user_id = ${userId}
        AND offer_id_kind = 'value'
        AND offer_id = ${String(identity.offerId)}::numeric
        AND merchant_id_kind = 'value'
        AND merchant_id = ${String(identity.merchantId)}::numeric
        AND destination_hash_kind = 'value'
        AND destination_hash = ${identity.destinationHash}
        AND destination_url_kind = 'value'
        AND destination_url = ${identity.destinationUrl}
        AND tracked_deeplink_kind = 'value'
        AND tracked_deeplink = ${trackedDeeplink}
    `);
  }
}
