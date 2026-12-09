import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgJoin,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

import type { InventoryReservationItem } from './catalog-products.port';
import type { StoredOrderHistoryEntry } from './commerce-order-history';
import {
  CommerceOrdersPort,
  type AdminOrdersFilter,
  type CommerceOrderItemRow,
  type CommerceOrderRow,
  type NewCommerceOrder,
  type NewInventoryReservation,
  type NewPaymentAttempt,
  type PaymentAttemptRecord,
  type PaymentAttemptRow,
} from './commerce-orders.port';
import type {
  CommerceOrderStatus,
  CommercePaymentStatus,
} from './schemas/order.schema';
import type { PaymentAttemptStatus } from './schemas/payment-attempt.schema';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const ORDER_COLUMNS = pgRaw(
  `id, order_number, user_id, items, currency,
   subtotal_amount::double precision AS subtotal_amount,
   total_amount::double precision AS total_amount,
   status, payment_status, payment_provider, checkout_session_id,
   shipping_address, admin_note,
   ${utcCol('paid_at')}, ${utcCol('fulfilled_at')},
   history, extra,
   ${utcCol('created_at')}, ${utcCol('updated_at')}`,
);

const PAYMENT_ATTEMPT_COLUMNS = pgRaw(
  `id, order_id, user_id, provider, provider_session_id,
   checkout_url, idempotency_key,
   amount::double precision AS amount,
   currency, status, provider_event_ids,
   ${utcCol('created_at')}, ${utcCol('updated_at')}, extra`,
);

type OrderItemJson = {
  product_id: string;
  variant_sku: string;
  quantity: number;
  unit_amount: number;
  currency: string;
  title: string;
  image_url?: string;
};

type OrderSqlRow = {
  id: string;
  order_number: string;
  user_id: string;
  items: OrderItemJson[];
  currency: string;
  subtotal_amount: number;
  total_amount: number;
  status: string;
  payment_status: string;
  payment_provider: string | null;
  checkout_session_id: string | null;
  shipping_address: Record<string, unknown> | null;
  admin_note: string | null;
  paid_at: string | null;
  fulfilled_at: string | null;
  history: Array<Record<string, unknown>> | null;
  extra: Record<string, unknown> | null;
  created_at: string | null;
  updated_at: string | null;
};

type PaymentAttemptSqlRow = {
  id: string;
  order_id: string;
  user_id: string;
  provider: string;
  provider_session_id: string | null;
  checkout_url: string | null;
  idempotency_key: string;
  amount: number;
  currency: string;
  status: string;
  provider_event_ids: string[];
  created_at: string | null;
  updated_at: string | null;
  extra: Record<string, unknown> | null;
};

function toObjectId(value: unknown, label: string): Types.ObjectId {
  if (value instanceof Types.ObjectId) return value;
  const s = String(value ?? '');
  if (!/^[0-9a-f]{24}$/i.test(s)) {
    throw new Error(`Invalid ${label} ObjectId: ${s}`);
  }
  return new Types.ObjectId(s);
}

function toDateOrNull(val: unknown): Date | null {
  if (val === undefined || val === null) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date value: ${String(val)}`);
  }
  return d;
}

function toOrderRow(r: OrderSqlRow): CommerceOrderRow {
  const items: CommerceOrderItemRow[] = (r.items ?? []).map((item) => ({
    product_id: new Types.ObjectId(item.product_id),
    variant_sku: item.variant_sku,
    quantity: Number(item.quantity),
    unit_amount: Number(item.unit_amount),
    currency: item.currency,
    title: item.title,
    ...(item.image_url !== undefined && item.image_url !== null
      ? { image_url: item.image_url }
      : {}),
  }));

  const history: StoredOrderHistoryEntry[] | undefined = Array.isArray(
    r.history,
  )
    ? r.history.map((entry) => ({
        ...(entry as StoredOrderHistoryEntry),
        ...(entry.at !== undefined && entry.at !== null
          ? { at: new Date(String(entry.at)) }
          : {}),
      }))
    : undefined;

  const out: CommerceOrderRow = {
    _id: new Types.ObjectId(r.id),
    order_number: r.order_number,
    user_id: r.user_id,
    items,
    currency: r.currency,
    subtotal_amount: Number(r.subtotal_amount),
    total_amount: Number(r.total_amount),
    status: r.status as CommerceOrderStatus,
    payment_status: r.payment_status as CommercePaymentStatus,
    ...(r.payment_provider !== null
      ? { payment_provider: r.payment_provider }
      : {}),
    ...(r.checkout_session_id !== null
      ? { checkout_session_id: r.checkout_session_id }
      : {}),
    ...(r.shipping_address !== null
      ? { shipping_address: r.shipping_address }
      : {}),
    ...(r.admin_note !== null ? { admin_note: r.admin_note } : {}),
    ...(r.paid_at !== null ? { paid_at: new Date(r.paid_at) } : {}),
    ...(r.fulfilled_at !== null
      ? { fulfilled_at: new Date(r.fulfilled_at) }
      : {}),
    ...(history !== undefined ? { history } : {}),
    ...(r.created_at !== null ? { createdAt: new Date(r.created_at) } : {}),
    ...(r.updated_at !== null ? { updatedAt: new Date(r.updated_at) } : {}),
  };
  return out;
}

function toPaymentAttemptRow(r: PaymentAttemptSqlRow): PaymentAttemptRow {
  return {
    _id: new Types.ObjectId(r.id),
    order_id: new Types.ObjectId(r.order_id),
    user_id: r.user_id,
    provider: r.provider,
    provider_session_id: r.provider_session_id ?? '',
    ...(r.checkout_url !== null ? { checkout_url: r.checkout_url } : {}),
    idempotency_key: r.idempotency_key,
    amount: Number(r.amount),
    currency: r.currency,
    status: r.status as PaymentAttemptStatus,
    provider_event_ids: Array.isArray(r.provider_event_ids)
      ? [...r.provider_event_ids]
      : [],
  };
}

function serializeHistoryEntry(
  entry: StoredOrderHistoryEntry,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...entry };
  if (entry.at instanceof Date) {
    out.at = entry.at.toISOString();
  }
  return out;
}

/**
 * Direct-`pg` `CommerceOrdersPort` adapter backed by `commerce_orders`,
 * `commerce_payment_attempts`, `commerce_inventory_reservations`, and `users`.
 */
export class PostgresCommerceOrdersAdapter extends CommerceOrdersPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly ordersTable: PgRawSql;
  private readonly attemptsTable: PgRawSql;
  private readonly reservationsTable: PgRawSql;
  private readonly usersTable: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.ordersTable = pgTable('commerce_orders', schema);
    this.attemptsTable = pgTable('commerce_payment_attempts', schema);
    this.reservationsTable = pgTable('commerce_inventory_reservations', schema);
    this.usersTable = pgTable('users', schema);
  }

  async findPaymentAttemptByIdempotencyKeyAndUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    const rows = await this.db.query<PaymentAttemptSqlRow>(pgSql`
      SELECT ${PAYMENT_ATTEMPT_COLUMNS}
      FROM ${this.attemptsTable}
      WHERE idempotency_key = ${idempotencyKey}
        AND user_id = ${userId}
      LIMIT 1
    `);
    return rows[0] ? toPaymentAttemptRow(rows[0]) : null;
  }

  async findPaymentAttemptByIdempotencyKeyOtherUser(
    idempotencyKey: string,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    const rows = await this.db.query<PaymentAttemptSqlRow>(pgSql`
      SELECT ${PAYMENT_ATTEMPT_COLUMNS}
      FROM ${this.attemptsTable}
      WHERE idempotency_key = ${idempotencyKey}
        AND user_id <> ${userId}
      LIMIT 1
    `);
    return rows[0] ? toPaymentAttemptRow(rows[0]) : null;
  }

  async findReusablePendingAttempt(
    orderId: Types.ObjectId,
    userId: string,
  ): Promise<PaymentAttemptRow | null> {
    const rows = await this.db.query<PaymentAttemptSqlRow>(pgSql`
      SELECT ${PAYMENT_ATTEMPT_COLUMNS}
      FROM ${this.attemptsTable}
      WHERE order_id = ${orderId.toHexString()}
        AND user_id = ${userId}
        AND status IN ('created', 'pending')
        AND checkout_url IS NOT NULL
        AND checkout_url <> ''
      ORDER BY created_at DESC NULLS LAST
      LIMIT 1
    `);
    return rows[0] ? toPaymentAttemptRow(rows[0]) : null;
  }

  async findPaymentAttemptByProviderSession(
    providerSessionId: string,
  ): Promise<PaymentAttemptRecord | null> {
    const rows = await this.db.query<PaymentAttemptSqlRow>(pgSql`
      SELECT ${PAYMENT_ATTEMPT_COLUMNS}
      FROM ${this.attemptsTable}
      WHERE provider_session_id = ${providerSessionId}
      LIMIT 1
    `);
    return rows[0] ? toPaymentAttemptRow(rows[0]) : null;
  }

  async savePaymentAttempt(attempt: PaymentAttemptRecord): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.query(pgSql`
      UPDATE ${this.attemptsTable}
      SET provider_session_id = ${attempt.provider_session_id},
          checkout_url = ${attempt.checkout_url ?? null},
          status = ${attempt.status},
          provider_event_ids = ${attempt.provider_event_ids.map(String)}::text[],
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${attempt._id.toHexString()}
    `);
  }

  async createPaymentAttempt(input: NewPaymentAttempt): Promise<void> {
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const orderId = toObjectId(input.order_id, 'order_id').toHexString();
    const status = input.status ?? 'created';
    const eventIds: string[] = [];

    await this.db.query(pgSql`
      INSERT INTO ${this.attemptsTable} (
        id, order_id, user_id, provider, provider_session_id,
        checkout_url, idempotency_key, amount, currency,
        status, provider_event_ids, created_at, updated_at, extra
      ) VALUES (
        ${id}, ${orderId}, ${input.user_id}, ${input.provider},
        ${input.provider_session_id ?? null}, ${input.checkout_url ?? null},
        ${input.idempotency_key}, ${Number(input.amount)}, ${input.currency},
        ${status}, ${eventIds}::text[],
        ${nowIso}::timestamptz, ${nowIso}::timestamptz, NULL
      )
    `);
  }

  async markPaymentAttemptsRefunded(orderId: Types.ObjectId): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.query(pgSql`
      UPDATE ${this.attemptsTable}
      SET status = 'refunded',
          updated_at = ${nowIso}::timestamptz
      WHERE order_id = ${orderId.toHexString()}
        AND status IN ('created', 'pending', 'succeeded')
    `);
  }

  async countPendingOrders(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<number> {
    if (pendingPaymentStatuses.length === 0) return 0;
    const statuses = [...pendingPaymentStatuses];
    const rows = await this.db.query<{ count: number }>(pgSql`
      SELECT COUNT(*)::int AS count
      FROM ${this.ordersTable}
      WHERE user_id = ${userId}
        AND status = 'pending_payment'
        AND payment_status = ANY(${statuses}::text[])
    `);
    return rows[0]?.count ?? 0;
  }

  async findLatestPendingOrder(
    userId: string,
    pendingPaymentStatuses: readonly CommercePaymentStatus[],
  ): Promise<CommerceOrderRow | null> {
    if (pendingPaymentStatuses.length === 0) return null;
    const statuses = [...pendingPaymentStatuses];
    const rows = await this.db.query<OrderSqlRow>(pgSql`
      SELECT ${ORDER_COLUMNS}
      FROM ${this.ordersTable}
      WHERE user_id = ${userId}
        AND status = 'pending_payment'
        AND payment_status = ANY(${statuses}::text[])
      ORDER BY created_at DESC NULLS LAST
      LIMIT 1
    `);
    return rows[0] ? toOrderRow(rows[0]) : null;
  }

  async createOrder(input: NewCommerceOrder): Promise<CommerceOrderRow> {
    const id = new Types.ObjectId().toHexString();
    const nowIso = new Date().toISOString();
    const itemsJson = input.items.map((item) => ({
      product_id: toObjectId(item.product_id, 'product_id').toHexString(),
      variant_sku: item.variant_sku,
      quantity: Number(item.quantity),
      unit_amount: Number(item.unit_amount),
      currency: item.currency,
      title: item.title,
      ...(item.image_url !== undefined ? { image_url: item.image_url } : {}),
    }));
    const historyJson = (input.history ?? []).map(serializeHistoryEntry);

    const rows = await this.db.query<OrderSqlRow>(pgSql`
      INSERT INTO ${this.ordersTable} (
        id, order_number, user_id, items, currency,
        subtotal_amount, total_amount, status, payment_status,
        payment_provider, checkout_session_id, shipping_address,
        admin_note, paid_at, fulfilled_at, history, extra,
        created_at, updated_at
      ) VALUES (
        ${id}, ${input.order_number}, ${input.user_id},
        ${JSON.stringify(itemsJson)}::jsonb, ${input.currency},
        ${input.subtotal_amount ? Number(input.subtotal_amount) : 0}, ${Number(input.total_amount)},
        ${'pending_payment'}, ${input.payment_status},
        ${null}, ${null},
        ${input.shipping_address ? JSON.stringify(input.shipping_address) : null}::jsonb,
        ${null}, ${null}, ${null},
        ${JSON.stringify(historyJson)}::jsonb, ${null},
        ${nowIso}::timestamptz, ${nowIso}::timestamptz
      )
      RETURNING ${ORDER_COLUMNS}
    `);
    return toOrderRow(rows[0]!);
  }

  async setOrderCheckoutSession(
    orderId: Types.ObjectId,
    checkoutSessionId: string,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.query(pgSql`
      UPDATE ${this.ordersTable}
      SET checkout_session_id = ${checkoutSessionId},
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${orderId.toHexString()}
    `);
  }

  async findCustomerOrders(
    userId: string,
    limit: number,
  ): Promise<CommerceOrderRow[]> {
    const rows = await this.db.query<OrderSqlRow>(pgSql`
      SELECT ${ORDER_COLUMNS}
      FROM ${this.ordersTable}
      WHERE user_id = ${userId}
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(toOrderRow);
  }

  async findAdminOrders(
    filter: AdminOrdersFilter,
    limit: number,
  ): Promise<CommerceOrderRow[]> {
    if (filter.userIds !== undefined && filter.userIds.length === 0) {
      return [];
    }
    const conditions: PgSqlFragment[] = [pgSql`TRUE`];
    if (filter.status !== undefined) {
      conditions.push(pgSql`status = ${filter.status}`);
    }
    if (filter.userIds !== undefined) {
      conditions.push(pgSql`user_id = ANY(${[...filter.userIds]}::text[])`);
    }

    const rows = await this.db.query<OrderSqlRow>(pgSql`
      SELECT ${ORDER_COLUMNS}
      FROM ${this.ordersTable}
      WHERE ${pgJoin(conditions, ' AND ')}
      ORDER BY created_at DESC NULLS LAST
      LIMIT ${limit}
    `);
    return rows.map(toOrderRow);
  }

  async findOrderById(
    orderId: Types.ObjectId,
  ): Promise<CommerceOrderRow | null> {
    const rows = await this.db.query<OrderSqlRow>(pgSql`
      SELECT ${ORDER_COLUMNS}
      FROM ${this.ordersTable}
      WHERE id = ${orderId.toHexString()}
      LIMIT 1
    `);
    return rows[0] ? toOrderRow(rows[0]) : null;
  }

  async commitOrderStatusUpdate(
    input: {
      orderId: Types.ObjectId;
      patch: Record<string, unknown>;
      historyStep: StoredOrderHistoryEntry;
    },
    onUpdated?: (txContext?: unknown) => Promise<void>,
  ): Promise<CommerceOrderRow | null> {
    const run = async (exec: PgQueryExecutor, txContext?: unknown) => {
      const sets: PgSqlFragment[] = [];
      let hasUpdatedAt = false;

      for (const [key, val] of Object.entries(input.patch)) {
        if (val === undefined) continue;
        switch (key) {
          case 'status':
            sets.push(pgSql`status = ${String(val)}`);
            break;
          case 'payment_status':
            sets.push(pgSql`payment_status = ${String(val)}`);
            break;
          case 'payment_provider':
            sets.push(
              pgSql`payment_provider = ${val === null ? null : String(val)}`,
            );
            break;
          case 'checkout_session_id':
            sets.push(
              pgSql`checkout_session_id = ${val === null ? null : String(val)}`,
            );
            break;
          case 'shipping_address':
            sets.push(
              pgSql`shipping_address = ${val === null ? null : JSON.stringify(val)}::jsonb`,
            );
            break;
          case 'admin_note':
            sets.push(pgSql`admin_note = ${val === null ? null : String(val)}`);
            break;
          case 'paid_at': {
            const d = toDateOrNull(val);
            sets.push(
              pgSql`paid_at = ${d ? d.toISOString() : null}::timestamptz`,
            );
            break;
          }
          case 'fulfilled_at': {
            const d = toDateOrNull(val);
            sets.push(
              pgSql`fulfilled_at = ${d ? d.toISOString() : null}::timestamptz`,
            );
            break;
          }
          case 'updatedAt':
          case 'updated_at': {
            const d = toDateOrNull(val);
            if (d) {
              hasUpdatedAt = true;
              sets.push(pgSql`updated_at = ${d.toISOString()}::timestamptz`);
            }
            break;
          }
        }
      }

      if (!hasUpdatedAt) {
        sets.push(pgSql`updated_at = ${new Date().toISOString()}::timestamptz`);
      }

      const historyJson = JSON.stringify([
        serializeHistoryEntry(input.historyStep),
      ]);
      sets.push(
        pgSql`history = COALESCE(history, '[]'::jsonb) || ${historyJson}::jsonb`,
      );

      const rows = await exec.query<OrderSqlRow>(pgSql`
        UPDATE ${this.ordersTable}
        SET ${pgJoin(sets, ', ')}
        WHERE id = ${input.orderId.toHexString()}
        RETURNING ${ORDER_COLUMNS}
      `);
      const updated = rows[0] ? toOrderRow(rows[0]) : null;
      if (!updated) return null;
      if (onUpdated) {
        await onUpdated(txContext);
      }
      return updated;
    };

    const pool = this.connection as Partial<Pool>;
    if (typeof pool.connect === 'function') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await run(toPgExecutor(client), client);
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    return run(this.db);
  }

  async markOrderPaid(
    orderId: Types.ObjectId,
    paidAt: Date,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const historyJson = JSON.stringify([serializeHistoryEntry(historyStep)]);
    await this.db.query(pgSql`
      UPDATE ${this.ordersTable}
      SET status = 'paid',
          payment_status = 'paid',
          paid_at = ${paidAt.toISOString()}::timestamptz,
          history = COALESCE(history, '[]'::jsonb) || ${historyJson}::jsonb,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${orderId.toHexString()}
    `);
  }

  async markOrderCancelled(
    orderId: Types.ObjectId,
    historyStep: StoredOrderHistoryEntry,
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const historyJson = JSON.stringify([serializeHistoryEntry(historyStep)]);
    await this.db.query(pgSql`
      UPDATE ${this.ordersTable}
      SET status = 'cancelled',
          payment_status = 'failed',
          history = COALESCE(history, '[]'::jsonb) || ${historyJson}::jsonb,
          updated_at = ${nowIso}::timestamptz
      WHERE id = ${orderId.toHexString()}
    `);
  }

  async insertReservations(
    reservations: NewInventoryReservation[],
  ): Promise<void> {
    if (reservations.length === 0) return;
    const nowIso = new Date().toISOString();
    for (const r of reservations) {
      const id = new Types.ObjectId().toHexString();
      const productId = toObjectId(r.product_id, 'product_id').toHexString();
      const orderId = toObjectId(r.order_id, 'order_id').toHexString();
      const status = 'active';
      const expiresAt = toDateOrNull(r.expires_at)!.toISOString();
      await this.db.query(pgSql`
        INSERT INTO ${this.reservationsTable} (
          id, product_id, order_id, user_id, variant_sku,
          quantity, status, expires_at, created_at, updated_at, extra
        ) VALUES (
          ${id}, ${productId}, ${orderId}, ${r.user_id}, ${r.variant_sku},
          ${Number(r.quantity)}, ${status}, ${expiresAt}::timestamptz,
          ${nowIso}::timestamptz, ${nowIso}::timestamptz, NULL
        )
      `);
    }
  }

  async claimNextActiveReservation(
    orderId: Types.ObjectId,
    status: 'committed' | 'released',
  ): Promise<InventoryReservationItem | null> {
    const nowIso = new Date().toISOString();
    const rows = await this.db.query<{
      product_id: string;
      variant_sku: string;
      quantity: number;
    }>(pgSql`
      WITH next_res AS (
        SELECT id
        FROM ${this.reservationsTable}
        WHERE order_id = ${orderId.toHexString()}
          AND status = 'active'
        ORDER BY created_at ASC NULLS LAST, id ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE ${this.reservationsTable} AS r
      SET status = ${status},
          updated_at = ${nowIso}::timestamptz
      FROM next_res
      WHERE r.id = next_res.id
      RETURNING r.product_id, r.variant_sku, r.quantity
    `);
    const row = rows[0];
    if (!row) return null;
    return {
      product_id: new Types.ObjectId(row.product_id),
      variant_sku: row.variant_sku,
      quantity: Number(row.quantity),
    };
  }

  async findUsernamesByIds(
    userIds: readonly string[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        userIds.filter(
          (id): id is string => typeof id === 'string' && id.length > 0,
        ),
      ),
    ];
    const map = new Map<string, string>();
    if (ids.length === 0) return map;

    const rows = await this.db.query<{ id: string; username: string | null }>(
      pgSql`
        SELECT id, username
        FROM ${this.usersTable}
        WHERE id = ANY(${ids}::text[])
      `,
    );
    for (const row of rows) {
      map.set(row.id, typeof row.username === 'string' ? row.username : '');
    }
    return map;
  }
}
