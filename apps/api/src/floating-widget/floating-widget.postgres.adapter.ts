import {
  FLOATING_WIDGET_LABEL_MAX_LENGTH,
  FLOATING_WIDGET_LINK_KINDS,
  FLOATING_WIDGET_MOTIONS,
  FLOATING_WIDGET_PRIORITY_MAX,
  validateFloatingWidgetAppearance,
} from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';
import { postgresExecutorOf } from 'src/data-access/postgres/transaction.postgres.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import type { StoredFloatingWidgetRow } from './floating-widget.mapping';
import {
  FloatingWidgetPort,
  type StoredFloatingWidgetSet,
} from './floating-widget.port';

type FloatingWidgetSetSqlRow = {
  id: string;
  key: string;
  market: string | null;
  widgets: unknown;
  created_at: Date | null;
  updated_at: Date | null;
};

function parseStoredDate(value: unknown, field: string): Date {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    return value;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  throw new Error(`floating widget ${field} must be a valid date`);
}

function validateAndSerializeWidget(
  widget: StoredFloatingWidgetRow,
): Record<string, unknown> {
  if (widget.appearance !== undefined) {
    const appearanceCheck = validateFloatingWidgetAppearance(widget.appearance);
    if (!appearanceCheck.ok) {
      throw new Error('floating widget appearance failed schema validation');
    }
  }
  if (typeof widget.widget_id !== 'string' || widget.widget_id.trim() === '') {
    throw new Error('floating widget widget_id is required');
  }
  if (typeof widget.enabled !== 'boolean') {
    throw new Error('floating widget enabled must be a boolean');
  }
  if (
    typeof widget.priority !== 'number' ||
    !Number.isFinite(widget.priority) ||
    widget.priority < 0 ||
    widget.priority > FLOATING_WIDGET_PRIORITY_MAX
  ) {
    throw new Error(
      `floating widget priority must be between 0 and ${FLOATING_WIDGET_PRIORITY_MAX}`,
    );
  }
  if (
    typeof widget.label !== 'string' ||
    widget.label.length === 0 ||
    widget.label.length > FLOATING_WIDGET_LABEL_MAX_LENGTH
  ) {
    throw new Error(
      `floating widget label must be 1..${FLOATING_WIDGET_LABEL_MAX_LENGTH} characters`,
    );
  }
  if (
    typeof widget.image_static_url !== 'string' ||
    widget.image_static_url.length === 0
  ) {
    throw new Error('floating widget image_static_url is required');
  }
  if (
    widget.image_animated_url !== undefined &&
    widget.image_animated_url !== null &&
    typeof widget.image_animated_url !== 'string'
  ) {
    throw new Error(
      'floating widget image_animated_url must be string or null',
    );
  }
  if (
    typeof widget.motion !== 'string' ||
    !(FLOATING_WIDGET_MOTIONS as readonly string[]).includes(widget.motion)
  ) {
    throw new Error('floating widget motion is invalid');
  }
  if (
    typeof widget.link_kind !== 'string' ||
    !(FLOATING_WIDGET_LINK_KINDS as readonly string[]).includes(
      widget.link_kind,
    )
  ) {
    throw new Error('floating widget link_kind is invalid');
  }
  if (typeof widget.link !== 'string' || widget.link.length === 0) {
    throw new Error('floating widget link is required');
  }
  const startsAt = parseStoredDate(widget.starts_at, 'starts_at');
  const endsAt = parseStoredDate(widget.ends_at, 'ends_at');

  const out: Record<string, unknown> = {
    widget_id: widget.widget_id.trim(),
    enabled: widget.enabled,
    priority: widget.priority,
    label: widget.label,
    image_static_url: widget.image_static_url,
    image_animated_url:
      widget.image_animated_url === undefined
        ? null
        : widget.image_animated_url,
    motion: widget.motion,
    link_kind: widget.link_kind,
    link: widget.link,
    starts_at: startsAt.toISOString(),
    ends_at: endsAt.toISOString(),
  };
  if (widget.appearance !== undefined) {
    out.appearance = widget.appearance;
  }
  return out;
}

function reviveWidgetRow(raw: unknown): StoredFloatingWidgetRow {
  const row = raw as Record<string, unknown>;
  const out: StoredFloatingWidgetRow = {
    widget_id: row.widget_id,
    enabled: row.enabled,
    priority: row.priority,
    label: row.label,
    image_static_url: row.image_static_url,
    image_animated_url:
      row.image_animated_url === undefined ? null : row.image_animated_url,
    motion: row.motion,
    link_kind: row.link_kind,
    link: row.link,
    starts_at:
      typeof row.starts_at === 'string'
        ? new Date(row.starts_at)
        : row.starts_at,
    ends_at:
      typeof row.ends_at === 'string' ? new Date(row.ends_at) : row.ends_at,
  };
  if (Object.prototype.hasOwnProperty.call(row, 'appearance')) {
    out.appearance = row.appearance;
  }
  return out;
}

function mapFloatingWidgetSetRow(
  row: FloatingWidgetSetSqlRow,
): StoredFloatingWidgetSet {
  const widgets = Array.isArray(row.widgets)
    ? row.widgets.map(reviveWidgetRow)
    : [];
  const out: StoredFloatingWidgetSet & Record<string, unknown> = {
    _id: new Types.ObjectId(row.id),
    key: row.key,
    widgets,
  };
  if (row.market !== null) out.market = row.market;
  if (row.created_at !== null) out.createdAt = row.created_at;
  if (row.updated_at !== null) out.updatedAt = row.updated_at;
  return out;
}

/**
 * `FloatingWidgetPort` on PostgreSQL via direct `pg` (`pg-sql.ts`), backed by
 * `floating_widget_sets` (`0044_terms_and_config_tables.sql`).
 */
@Injectable()
export class PostgresFloatingWidgetAdapter extends FloatingWidgetPort {
  private readonly db: PgQueryExecutor;
  private readonly table: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.table = pgTable('floating_widget_sets', schema);
  }

  async findSet(
    market: string,
    tx?: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null> {
    const exec = tx ? postgresExecutorOf(tx) : this.db;
    const row = await exec.queryOne<FloatingWidgetSetSqlRow>(
      pgSql`SELECT id, key, market, widgets, created_at, updated_at
            FROM ${this.table}
            WHERE key = ${market}
            LIMIT 1`,
    );
    return row ? mapFloatingWidgetSetRow(row) : null;
  }

  async replaceWidgets(
    market: string,
    widgets: StoredFloatingWidgetRow[],
    tx: TransactionToken,
  ): Promise<StoredFloatingWidgetSet | null> {
    if (typeof market !== 'string' || market.length === 0) {
      throw new Error('floating widget market is required');
    }
    const serialized = widgets.map(validateAndSerializeWidget);
    const exec = postgresExecutorOf(tx);
    const id = new Types.ObjectId().toHexString();
    const now = new Date().toISOString();
    const row = await exec.queryOne<FloatingWidgetSetSqlRow>(
      pgSql`INSERT INTO ${this.table} (
              id, key, market, widgets, created_at, updated_at
            ) VALUES (
              ${id}, ${market}, ${market}, ${JSON.stringify(serialized)}::jsonb,
              ${now}::timestamptz, ${now}::timestamptz
            )
            ON CONFLICT (key) DO UPDATE SET
              market = EXCLUDED.market,
              widgets = EXCLUDED.widgets,
              updated_at = EXCLUDED.updated_at
            RETURNING id, key, market, widgets, created_at, updated_at`,
    );
    return row ? mapFloatingWidgetSetRow(row) : null;
  }
}
