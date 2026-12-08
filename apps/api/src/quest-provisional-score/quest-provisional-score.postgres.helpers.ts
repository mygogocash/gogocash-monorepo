import { Types } from 'mongoose';

import {
  pgRaw,
  pgSql,
  type PgSqlFragment,
} from 'src/data-access/postgres/pg-sql';

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Formats a value as a Mongoose-compatible `CastError`-style message when an
 * invalid 24-hex ObjectId is passed where Mongoose `findById` would reject.
 */
function castObjectIdError(value: unknown): Error {
  return new TypeError(
    `Cast to ObjectId failed for value "${String(value)}" (type ${typeof value}) at path "_id"`,
  );
}

/**
 * Extracts a lowercase 24-hex ObjectId string or throws a `/Cast to ObjectId/`
 * error if the input is not a valid ObjectId.
 */
export function requireObjectIdHex(value: unknown): string {
  const hex = tryObjectIdHex(value);
  if (!hex) {
    throw castObjectIdError(value);
  }
  return hex;
}

/**
 * Extracts a lowercase 24-hex ObjectId string if valid, otherwise `null`.
 */
export function tryObjectIdHex(value: unknown): string | null {
  if (value instanceof Types.ObjectId) {
    return value.toHexString().toLowerCase();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  if (
    typeof value === 'object' &&
    value !== null &&
    'toHexString' in value &&
    typeof (value as { toHexString?: unknown }).toHexString === 'function'
  ) {
    const raw = (value as { toHexString: () => unknown }).toHexString();
    if (typeof raw === 'string' && OBJECT_ID_HEX.test(raw)) {
      return raw.toLowerCase();
    }
  }
  return null;
}

/**
 * Converts a stored lowercase 24-hex id into a `Types.ObjectId`.
 */
export function toObjectId(hex: string): Types.ObjectId {
  return new Types.ObjectId(hex);
}

/**
 * Projects a `timestamptz` column as an ISO-8601 UTC string (`YYYY-MM-DDTHH:MM:SS.MSZ`)
 * independent of PostgreSQL's session `TimeZone`.
 */
export function pgUtcSelect(columnExpr: string, alias: string): PgSqlFragment {
  return pgSql`to_char(${pgRaw(columnExpr)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ${pgRaw(alias)}`;
}

/**
 * Binds a JS Date (or ISO string / epoch ms) as a UTC `timestamptz` parameter.
 */
export function pgUtcBind(value: Date | string | number): PgSqlFragment {
  const date = value instanceof Date ? value : new Date(value);
  return pgSql`${date.toISOString()}::timestamptz`;
}

/**
 * Parses a timestamp column projected via {@link pgUtcSelect} (or `Date`) into
 * a JS `Date`, or `undefined` when SQL returned `null`.
 */
export function parsePgDate(value: unknown): Date | undefined {
  if (value === null || value === undefined) return undefined;
  if (value instanceof Date) return value;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/**
 * Raw row shape selected from `quests` (`0030_quests.sql`) for both the board
 * and engine adapters.
 */
export type PgQuestRow = {
  id: string;
  name: string | null;
  reward_model: string | null;
  status: string | null;
  timezone: string | null;
  start_date: unknown;
  end_date: unknown;
  tasks: unknown;
  rewards: unknown;
  hidden_backup_offer_ids: unknown;
  provisional_scoring_policy: string | null;
  provisional_scoring_state: string | null;
  provisional_scoring_projection_version: number | null;
  provisional_scoring_window_start_at: unknown;
  provisional_scoring_window_end_exclusive_at: unknown;
  provisional_scoring_window_end_exclusive_at_is_null: boolean | null;
  provisional_scoring_arrival_grace_end_at: unknown;
  provisional_scoring_frozen_at: unknown;
  provisional_scoring_economics_epoch: number | null;
};

/**
 * Column select list matching {@link PgQuestRow}.
 */
export function pgQuestSelectColumns(aliasPrefix = ''): PgSqlFragment {
  const p = aliasPrefix ? `${aliasPrefix}.` : '';
  return pgSql`
    ${pgRaw(`${p}id`)} AS id,
    ${pgRaw(`${p}name`)} AS name,
    ${pgRaw(`${p}reward_model`)} AS reward_model,
    ${pgRaw(`${p}status`)} AS status,
    ${pgRaw(`${p}timezone`)} AS timezone,
    ${pgUtcSelect(`${p}start_date`, 'start_date')},
    ${pgUtcSelect(`${p}end_date`, 'end_date')},
    ${pgRaw(`${p}tasks`)} AS tasks,
    ${pgRaw(`${p}rewards`)} AS rewards,
    ${pgRaw(`${p}hidden_backup_offer_ids`)} AS hidden_backup_offer_ids,
    ${pgRaw(`${p}provisional_scoring_policy`)} AS provisional_scoring_policy,
    ${pgRaw(`${p}provisional_scoring_state`)} AS provisional_scoring_state,
    ${pgRaw(`${p}provisional_scoring_projection_version`)} AS provisional_scoring_projection_version,
    ${pgUtcSelect(`${p}provisional_scoring_window_start_at`, 'provisional_scoring_window_start_at')},
    ${pgUtcSelect(`${p}provisional_scoring_window_end_exclusive_at`, 'provisional_scoring_window_end_exclusive_at')},
    ${pgRaw(`${p}provisional_scoring_window_end_exclusive_at_is_null`)} AS provisional_scoring_window_end_exclusive_at_is_null,
    ${pgUtcSelect(`${p}provisional_scoring_arrival_grace_end_at`, 'provisional_scoring_arrival_grace_end_at')},
    ${pgUtcSelect(`${p}provisional_scoring_frozen_at`, 'provisional_scoring_frozen_at')},
    ${pgRaw(`${p}provisional_scoring_economics_epoch`)} AS provisional_scoring_economics_epoch
  `;
}

/**
 * Decodes flattened `provisional_scoring_*` columns into the nested
 * `provisional_scoring` object expected by quest provisional scoring services,
 * omitting absent fields while preserving an explicit stored `null` on
 * `window_end_exclusive_at`.
 */
function decodeQuestProvisionalScoring(
  row: Pick<
    PgQuestRow,
    | 'provisional_scoring_policy'
    | 'provisional_scoring_state'
    | 'provisional_scoring_projection_version'
    | 'provisional_scoring_window_start_at'
    | 'provisional_scoring_window_end_exclusive_at'
    | 'provisional_scoring_window_end_exclusive_at_is_null'
    | 'provisional_scoring_arrival_grace_end_at'
    | 'provisional_scoring_frozen_at'
    | 'provisional_scoring_economics_epoch'
  >,
): Record<string, unknown> | undefined {
  const scoring: Record<string, unknown> = {};
  if (row.provisional_scoring_policy !== null) {
    scoring.policy = row.provisional_scoring_policy;
  }
  if (row.provisional_scoring_state !== null) {
    scoring.state = row.provisional_scoring_state;
  }
  if (row.provisional_scoring_projection_version !== null) {
    scoring.projection_version = Number(
      row.provisional_scoring_projection_version,
    );
  }
  const windowStart = parsePgDate(row.provisional_scoring_window_start_at);
  if (windowStart !== undefined) {
    scoring.window_start_at = windowStart;
  }
  const windowEnd = parsePgDate(
    row.provisional_scoring_window_end_exclusive_at,
  );
  if (windowEnd !== undefined) {
    scoring.window_end_exclusive_at = windowEnd;
  } else if (row.provisional_scoring_window_end_exclusive_at_is_null === true) {
    scoring.window_end_exclusive_at = null;
  }
  const graceEnd = parsePgDate(row.provisional_scoring_arrival_grace_end_at);
  if (graceEnd !== undefined) {
    scoring.arrival_grace_end_at = graceEnd;
  }
  const frozenAt = parsePgDate(row.provisional_scoring_frozen_at);
  if (frozenAt !== undefined) {
    scoring.frozen_at = frozenAt;
  }
  if (row.provisional_scoring_economics_epoch !== null) {
    scoring.economics_epoch = Number(row.provisional_scoring_economics_epoch);
  }
  return Object.keys(scoring).length > 0 ? scoring : undefined;
}

/**
 * Decodes a full `quests` row returned by `findQuestById`.
 */
export function decodeQuestRow(row: PgQuestRow): Record<string, unknown> {
  const out: Record<string, unknown> = {
    _id: toObjectId(row.id),
  };
  if (row.name !== null) out.name = row.name;
  if (row.reward_model !== null) out.reward_model = row.reward_model;
  if (row.status !== null) out.status = row.status;
  if (row.timezone !== null) out.timezone = row.timezone;
  const startDate = parsePgDate(row.start_date);
  if (startDate !== undefined) out.start_date = startDate;
  const endDate = parsePgDate(row.end_date);
  if (endDate !== undefined) out.end_date = endDate;
  if (row.tasks !== null) out.tasks = row.tasks;
  if (row.rewards !== null) out.rewards = row.rewards;
  if (Array.isArray(row.hidden_backup_offer_ids)) {
    out.hidden_backup_offer_ids = row.hidden_backup_offer_ids.map(String);
  }
  const scoring = decodeQuestProvisionalScoring(row);
  if (scoring !== undefined) {
    out.provisional_scoring = scoring;
  }
  return out;
}
