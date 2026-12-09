import { randomBytes } from 'node:crypto';

import {
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
} from 'src/data-access/postgres/pg-sql';

import {
  ACCOUNT_LINK_METHOD,
  MAX_LINKED_INSTALL_SCAN,
  accountLinkObjectId,
} from './account-link-identity';
import {
  PdpaConsentPort,
  type ConsentDecisionInsert,
  type ConsentPurposeRead,
  type LatestConsentQuery,
} from './pdpa-consent.port';

const PDPA_CONSENTS_TABLE = pgTable('pdpa_consents');

const OBJECT_ID_HEX_REGEX = /^[0-9a-fA-F]{24}$/;
const UNIQUE_VIOLATION_SQLSTATE = '23505';

function newHexId(): string {
  return randomBytes(12).toString('hex');
}

function normalizeObjectId(id: string, label: string): string {
  if (!OBJECT_ID_HEX_REGEX.test(id)) {
    throw new Error(`${label} must be a 24-character hex id.`);
  }
  return id.toLowerCase();
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === UNIQUE_VIOLATION_SQLSTATE
  );
}

function mapPurposes(raw: unknown): ConsentPurposeRead[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.map((item) => {
    const entry = item as Record<string, unknown>;
    const mapped: ConsentPurposeRead = {
      purposeCode: String(entry.purposeCode),
      granted: Boolean(entry.granted),
    };
    if (typeof entry.consentText === 'string') {
      mapped.consentText = entry.consentText;
    }
    return mapped;
  });
}

/**
 * `PdpaConsentPort` on PostgreSQL (`pdpa_consents`, migration 0049).
 */
export class PostgresPdpaConsentAdapter extends PdpaConsentPort {
  private readonly pg: PgQueryExecutor;

  constructor(pool: PgConnection) {
    super();
    this.pg = toPgExecutor(pool);
  }

  async insertDecision(row: ConsentDecisionInsert): Promise<{ id: string }> {
    const id = newHexId();
    const now = new Date();
    const userId = row.userId ? normalizeObjectId(row.userId, 'userId') : null;
    const purposesJson = JSON.stringify(
      row.purposes.map((purpose) => ({ ...purpose })),
    );
    const created = await this.pg.queryOne<{ id: string }>(
      pgSql`
        INSERT INTO ${PDPA_CONSENTS_TABLE} (
          id,
          consent_id,
          user_id,
          method,
          purposes,
          locale,
          policy_version,
          created_at,
          updated_at
        ) VALUES (
          ${id},
          ${row.consentId},
          ${userId},
          ${row.method},
          ${purposesJson}::jsonb,
          ${row.locale ?? null},
          ${row.policyVersion ?? null},
          ${now},
          ${now}
        )
        RETURNING id
      `,
    );
    if (!created) {
      throw new Error('Failed to insert PDPA consent decision.');
    }
    return { id: created.id };
  }

  async upsertAccountLink(
    consentId: string,
    userId: string,
  ): Promise<{ id: string } | null> {
    const normalizedUserId = normalizeObjectId(userId, 'userId');
    const existing = await this.pg.queryOne<{ id: string }>(
      pgSql`
        SELECT id
        FROM ${PDPA_CONSENTS_TABLE}
        WHERE consent_id = ${consentId}
          AND user_id = ${normalizedUserId}
          AND method = ${ACCOUNT_LINK_METHOD}
        ORDER BY id ASC
        LIMIT 1
      `,
    );
    if (existing) {
      return { id: existing.id };
    }

    const deterministicId = accountLinkObjectId(
      consentId,
      normalizedUserId,
    ).toHexString();
    const purposesJson = JSON.stringify([
      { purposeCode: ACCOUNT_LINK_METHOD, granted: true },
    ]);
    const now = new Date();

    try {
      const inserted = await this.pg.queryOne<{ id: string }>(
        pgSql`
          INSERT INTO ${PDPA_CONSENTS_TABLE} (
            id,
            consent_id,
            user_id,
            method,
            purposes,
            created_at,
            updated_at
          ) VALUES (
            ${deterministicId},
            ${consentId},
            ${normalizedUserId},
            ${ACCOUNT_LINK_METHOD},
            ${purposesJson}::jsonb,
            ${now},
            ${now}
          )
          RETURNING id
        `,
      );
      return inserted ? { id: inserted.id } : null;
    } catch (error: unknown) {
      if (!isPgUniqueViolation(error)) {
        throw error;
      }
      const matched = await this.pg.queryOne<{ id: string }>(
        pgSql`
          SELECT id
          FROM ${PDPA_CONSENTS_TABLE}
          WHERE id = ${deterministicId}
            AND consent_id = ${consentId}
            AND user_id = ${normalizedUserId}
            AND method = ${ACCOUNT_LINK_METHOD}
          LIMIT 1
        `,
      );
      if (!matched) {
        throw error;
      }
      return { id: matched.id };
    }
  }

  async findLatest(
    query: LatestConsentQuery,
  ): Promise<{ purposes?: ConsentPurposeRead[] } | null> {
    const row = await this.queryLatestRow(query);
    if (!row) {
      return null;
    }
    return { purposes: mapPurposes(row.purposes) };
  }

  async findLinkedConsentIds(
    userId: string,
  ): Promise<Array<{ consentId?: string }>> {
    const normalizedUserId = normalizeObjectId(userId, 'userId');
    const rows = await this.pg.query<{ consent_id: string }>(
      pgSql`
        SELECT consent_id
        FROM ${PDPA_CONSENTS_TABLE}
        WHERE user_id = ${normalizedUserId}
          AND method = ${ACCOUNT_LINK_METHOD}
        ORDER BY created_at DESC NULLS LAST, id DESC
        LIMIT ${MAX_LINKED_INSTALL_SCAN}
      `,
    );
    return rows.map((row) => ({ consentId: row.consent_id }));
  }

  async deleteAccountLinks(userId: string): Promise<number> {
    const normalizedUserId = normalizeObjectId(userId, 'userId');
    return this.pg.execute(
      pgSql`
        DELETE FROM ${PDPA_CONSENTS_TABLE}
        WHERE user_id = ${normalizedUserId}
          AND method = ${ACCOUNT_LINK_METHOD}
      `,
    );
  }

  private async queryLatestRow(
    query: LatestConsentQuery,
  ): Promise<{ purposes: unknown } | null> {
    switch (query.kind) {
      case 'install-purpose': {
        const purposeCodes = [...new Set(query.purposeCodes)];
        if (purposeCodes.length === 0) return null;
        return this.pg.queryOne<{ purposes: unknown }>(
          pgSql`
            SELECT purposes
            FROM ${PDPA_CONSENTS_TABLE}
            WHERE consent_id = ${query.consentId}
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(purposes) AS elem
                WHERE elem->>'purposeCode' = ANY(${purposeCodes}::text[])
              )
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT 1
          `,
        );
      }
      case 'install-decision':
        return this.pg.queryOne<{ purposes: unknown }>(
          pgSql`
            SELECT purposes
            FROM ${PDPA_CONSENTS_TABLE}
            WHERE consent_id = ${query.consentId}
              AND method <> ${ACCOUNT_LINK_METHOD}
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT 1
          `,
        );
      case 'account-purpose': {
        const purposeCodes = [...new Set(query.purposeCodes)];
        if (purposeCodes.length === 0) return null;
        const normalizedUserId = normalizeObjectId(query.userId, 'userId');
        return this.pg.queryOne<{ purposes: unknown }>(
          pgSql`
            SELECT purposes
            FROM ${PDPA_CONSENTS_TABLE}
            WHERE user_id = ${normalizedUserId}
              AND EXISTS (
                SELECT 1
                FROM jsonb_array_elements(purposes) AS elem
                WHERE elem->>'purposeCode' = ANY(${purposeCodes}::text[])
              )
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT 1
          `,
        );
      }
      case 'account-decision': {
        const normalizedUserId = normalizeObjectId(query.userId, 'userId');
        return this.pg.queryOne<{ purposes: unknown }>(
          pgSql`
            SELECT purposes
            FROM ${PDPA_CONSENTS_TABLE}
            WHERE user_id = ${normalizedUserId}
              AND method <> ${ACCOUNT_LINK_METHOD}
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT 1
          `,
        );
      }
      case 'linked-decisions': {
        const consentIds = [...new Set(query.consentIds)];
        if (consentIds.length === 0) return null;
        return this.pg.queryOne<{ purposes: unknown }>(
          pgSql`
            SELECT purposes
            FROM ${PDPA_CONSENTS_TABLE}
            WHERE consent_id = ANY(${consentIds}::text[])
              AND method <> ${ACCOUNT_LINK_METHOD}
            ORDER BY created_at DESC NULLS LAST, id DESC
            LIMIT 1
          `,
        );
      }
      default: {
        const _exhaustive: never = query;
        return _exhaustive;
      }
    }
  }
}
