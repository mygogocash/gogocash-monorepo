import { Types } from 'mongoose';
import type { Pool } from 'pg';

import {
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  CommerceCartPort,
  type CartLineKey,
  type CartRow,
  type NewCartLine,
} from './commerce-cart.port';

const UTC_FMT = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

function utcCol(col: string, alias: string = col): string {
  return `to_char(${col} AT TIME ZONE 'UTC', ${UTC_FMT}) AS ${alias}`;
}

const CART_COLUMNS = pgRaw(
  `id, user_id, items, currency,
   subtotal_amount::double precision AS subtotal_amount,
   status, ${utcCol('created_at')}, ${utcCol('updated_at')}, version, extra`,
);

type CartItemJson = {
  product_id: string;
  variant_sku: string;
  quantity: number;
  unit_amount: number;
  currency: string;
  title: string;
  image_url?: string;
};

type CartSqlRow = {
  id: string;
  user_id: string;
  items: CartItemJson[];
  currency: string;
  subtotal_amount: number;
  status: string;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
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

function toRow(r: CartSqlRow): CartRow {
  const extra = r.extra ?? {};
  const absent = new Set<string>(
    Array.isArray(extra.__absent_keys) ? (extra.__absent_keys as string[]) : [],
  );

  const items = (r.items ?? []).map((item) => {
    const out: Record<string, unknown> = {
      product_id: new Types.ObjectId(item.product_id),
      variant_sku: item.variant_sku,
      quantity: Number(item.quantity),
      unit_amount: Number(item.unit_amount),
      currency: item.currency,
      title: item.title,
    };
    if (item.image_url !== undefined && item.image_url !== null) {
      out.image_url = item.image_url;
    }
    return out;
  });

  const out: Record<string, unknown> = {
    _id: new Types.ObjectId(r.id),
    user_id: r.user_id,
  };

  if (!absent.has('items')) {
    out.items = items;
  }
  if (!absent.has('currency')) {
    out.currency = r.currency;
  }
  if (!absent.has('subtotal_amount')) {
    out.subtotal_amount = Number(r.subtotal_amount);
  }
  if (!absent.has('status')) {
    out.status = r.status;
  }

  for (const [k, v] of Object.entries(extra)) {
    if (k === '__absent_keys' || k === '__null_keys') continue;
    out[k] = v;
  }

  if (r.created_at !== null && !absent.has('createdAt')) {
    out.createdAt = new Date(r.created_at);
  }
  if (r.updated_at !== null && !absent.has('updatedAt')) {
    out.updatedAt = new Date(r.updated_at);
  }
  if (r.version !== null && !absent.has('__v')) {
    out.__v = r.version;
  }

  return out as unknown as CartRow;
}

function castLine(line: NewCartLine): CartItemJson {
  const productId = toObjectId(line.product_id, 'product_id').toHexString();
  const variantSku = String(line.variant_sku).trim();
  const quantity = Number(line.quantity);
  const unitAmount = Number(line.unit_amount);
  const currency = String(line.currency).trim().toUpperCase();
  const title = String(line.title).trim();
  if (!variantSku) {
    throw new Error('CartItem validation failed: variant_sku is required');
  }
  if (!Number.isFinite(quantity) || quantity < 1) {
    throw new Error('CartItem validation failed: quantity must be >= 1');
  }
  if (!Number.isFinite(unitAmount) || unitAmount < 0) {
    throw new Error('CartItem validation failed: unit_amount must be >= 0');
  }
  if (currency.length !== 3) {
    throw new Error('CartItem validation failed: currency must be 3 chars');
  }
  if (!title) {
    throw new Error('CartItem validation failed: title is required');
  }
  const out: CartItemJson = {
    product_id: productId,
    variant_sku: variantSku,
    quantity,
    unit_amount: unitAmount,
    currency,
    title,
  };
  if (line.image_url !== undefined && line.image_url !== null) {
    out.image_url = String(line.image_url).trim();
  }
  return out;
}

/**
 * Direct-`pg` `CommerceCartPort` adapter backed by `commerce_carts`.
 */
export class PostgresCommerceCartAdapter extends CommerceCartPort {
  private readonly connection: PgConnection;
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.connection = connection;
    this.db = toPgExecutor(connection);
    this.table = pgTable('commerce_carts', schema);
  }

  async findOrCreateActive(userId: string): Promise<CartRow> {
    const existing = await this.findActive(this.db, userId);
    if (existing) return existing;

    const trimmedUserId = userId.trim();
    if (!trimmedUserId) {
      throw new Error('Cart validation failed: user_id is required');
    }
    const pool = this.connection as Partial<Pool>;
    if (typeof pool.connect === 'function') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          `commerce_carts:${trimmedUserId}`,
        ]);
        const exec = toPgExecutor(client);
        const winner = await this.findActive(exec, trimmedUserId);
        if (winner) {
          await client.query('COMMIT');
          return winner;
        }
        const created = await this.insertActive(exec, trimmedUserId);
        await client.query('COMMIT');
        return created;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }

    return this.insertActive(this.db, trimmedUserId);
  }

  async putLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
    line: NewCartLine,
  ): Promise<CartRow | null> {
    const cast = castLine(line);
    const id = cartId.toHexString();
    const nowIso = new Date().toISOString();

    const rows = await this.db.query<CartSqlRow>(pgSql`
      WITH locked AS (
        SELECT id, items
        FROM ${this.table}
        WHERE id = ${id}
        FOR UPDATE
      ),
      next_items AS (
        SELECT COALESCE(
          (
            SELECT jsonb_agg(elem)
            FROM jsonb_array_elements(locked.items) AS elem
            WHERE NOT (
              elem->>'product_id' = ${key.productId}
              AND elem->>'variant_sku' = ${key.variantSku}
            )
          ),
          '[]'::jsonb
        ) || ${JSON.stringify([cast])}::jsonb AS val
        FROM locked
      )
      UPDATE ${this.table} AS c
      SET items = next_items.val,
          currency = ${cast.currency},
          subtotal_amount = (
            SELECT COALESCE(
              SUM((e->>'unit_amount')::numeric * (e->>'quantity')::numeric),
              0
            )
            FROM jsonb_array_elements(next_items.val) AS e
          ),
          updated_at = ${nowIso}::timestamptz
      FROM next_items
      WHERE c.id = ${id}
      RETURNING c.id, c.user_id, c.items, c.currency,
                c.subtotal_amount::double precision AS subtotal_amount,
                c.status,
                to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
                c.version, c.extra
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async removeLine(
    cartId: Types.ObjectId,
    key: CartLineKey,
  ): Promise<CartRow | null> {
    const id = cartId.toHexString();
    const nowIso = new Date().toISOString();

    const rows = await this.db.query<CartSqlRow>(pgSql`
      WITH locked AS (
        SELECT id, items
        FROM ${this.table}
        WHERE id = ${id}
        FOR UPDATE
      ),
      next_items AS (
        SELECT COALESCE(
          (
            SELECT jsonb_agg(elem)
            FROM jsonb_array_elements(locked.items) AS elem
            WHERE NOT (
              elem->>'product_id' = ${key.productId}
              AND elem->>'variant_sku' = ${key.variantSku}
            )
          ),
          '[]'::jsonb
        ) AS val
        FROM locked
      )
      UPDATE ${this.table} AS c
      SET items = next_items.val,
          subtotal_amount = (
            SELECT COALESCE(
              SUM((e->>'unit_amount')::numeric * (e->>'quantity')::numeric),
              0
            )
            FROM jsonb_array_elements(next_items.val) AS e
          ),
          updated_at = ${nowIso}::timestamptz
      FROM next_items
      WHERE c.id = ${id}
      RETURNING c.id, c.user_id, c.items, c.currency,
                c.subtotal_amount::double precision AS subtotal_amount,
                c.status,
                to_char(c.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
                to_char(c.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at,
                c.version, c.extra
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  async markActiveConverted(userId: string): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.db.query(pgSql`
      UPDATE ${this.table}
      SET status = 'converted',
          updated_at = ${nowIso}::timestamptz
      WHERE user_id = ${userId}
        AND status = 'active'
    `);
  }

  private async findActive(
    exec: PgQueryExecutor,
    userId: string,
  ): Promise<CartRow | null> {
    const rows = await exec.query<CartSqlRow>(pgSql`
      SELECT ${CART_COLUMNS}
      FROM ${this.table}
      WHERE user_id = ${userId}
        AND status = 'active'
      LIMIT 1
    `);
    return rows[0] ? toRow(rows[0]) : null;
  }

  private async insertActive(
    exec: PgQueryExecutor,
    userId: string,
  ): Promise<CartRow> {
    const _id = new Types.ObjectId();
    const now = new Date();
    const nowIso = now.toISOString();
    await exec.query(pgSql`
      INSERT INTO ${this.table} (
        id, user_id, items, currency, subtotal_amount, status,
        created_at, updated_at, version, extra
      ) VALUES (
        ${_id.toHexString()}, ${userId}, '[]'::jsonb, 'THB', 0, 'active',
        ${nowIso}::timestamptz, ${nowIso}::timestamptz, 0, NULL
      )
    `);
    return {
      user_id: userId,
      items: [],
      currency: 'THB',
      subtotal_amount: 0,
      status: 'active',
      _id,
      createdAt: now,
      updatedAt: now,
      __v: 0,
    } as CartRow;
  }
}
