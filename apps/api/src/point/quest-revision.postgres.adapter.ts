import { Types } from 'mongoose';

import {
  isPgUniqueViolation,
  pgRaw,
  pgSql,
  pgTable,
  toPgExecutor,
  type PgConnection,
  type PgQueryExecutor,
  type PgRawSql,
} from 'src/data-access/postgres/pg-sql';

import {
  insertQuestRow,
  QUEST_SELECT_COLUMNS,
  rowToQuest,
  toObjectIdHex,
  type QuestPgRow,
} from './quest-postgres.mapper';
import {
  QuestRevisionPort,
  type QuestRevisionDraftInsert,
  type QuestRevisionOfferIdentityRow,
  type QuestRevisionOwners,
  type QuestRevisionPublication,
  type QuestRevisionPublishExpectation,
  type QuestRevisionQuestRow,
  type QuestRevisionWindow,
} from './quest-revision.port';
import { questWindowOverlapScope, type QuestType } from './quest-type';

interface OfferIdentityPgRow extends Record<string, unknown> {
  id: string;
  offer_id: string | number | null;
  merchant_id: string | number | null;
}

interface LatestRevisionPgRow extends Record<string, unknown> {
  id: string;
  revision_number: number | null;
}

function lazyWhenAwaited<T>(send: () => Promise<T>): Promise<T> {
  let pending: Promise<T> | undefined;
  const run = () => (pending ??= Promise.resolve().then(send));
  return {
    then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    catch: (onRejected) => run().catch(onRejected),
    finally: (onFinally) => run().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  } as Promise<T>;
}

/**
 * Direct-`pg` Postgres implementation of `QuestRevisionPort` backed by
 * `quests` and `offers` (`0030_quests.sql`, `0033_offers.sql`, `0043`).
 */
export class QuestRevisionPostgresAdapter extends QuestRevisionPort {
  private readonly db: PgQueryExecutor;
  private readonly quests: PgRawSql;
  private readonly offers: PgRawSql;

  constructor(connection: PgConnection, schema?: string) {
    super();
    this.db = toPgExecutor(connection);
    this.quests = pgTable('quests', schema);
    this.offers = pgTable('offers', schema);
  }

  sourceAtRevisions(
    sourceId: Types.ObjectId,
    campaignRevision: number,
    configRevision: number,
  ): Promise<boolean> {
    return lazyWhenAwaited(async () => {
      const campaignClause =
        campaignRevision === 0
          ? pgRaw('(campaign_revision = 0 OR campaign_revision IS NULL)')
          : pgSql`campaign_revision = ${campaignRevision}`;
      const configClause =
        configRevision === 0
          ? pgRaw('(config_revision = 0 OR config_revision IS NULL)')
          : pgSql`config_revision = ${configRevision}`;

      const row = await this.db.queryOne<{ ok: number }>(pgSql`
        SELECT 1 AS ok
        FROM ${this.quests}
        WHERE id = ${toObjectIdHex(sourceId)}
          AND publication_status IS DISTINCT FROM 'draft'
          AND ${campaignClause}
          AND ${configClause}
        LIMIT 1
      `);
      return row !== null;
    });
  }

  publishedQuestOverlapping(
    questType: QuestType,
    window: QuestRevisionWindow,
    excludeId?: Types.ObjectId | null,
  ): Promise<boolean> {
    if (!questWindowOverlapScope(questType)) {
      return Promise.resolve(false);
    }
    return lazyWhenAwaited(async () => {
      const excludeClause = excludeId
        ? pgSql`AND id <> ${toObjectIdHex(excludeId)}`
        : pgRaw('');
      const row = await this.db.queryOne<{ ok: number }>(pgSql`
        SELECT 1 AS ok
        FROM ${this.quests}
        WHERE (quest_type IS NULL OR quest_type = 'ggq')
          AND publication_status IS DISTINCT FROM 'draft'
          AND start_date <= ${window.end.toISOString()}::timestamptz
          AND end_date >= ${window.start.toISOString()}::timestamptz
          ${excludeClause}
        LIMIT 1
      `);
      return row !== null;
    });
  }

  async activeApprovedOfferIdentities(
    ids: Types.ObjectId[],
  ): Promise<QuestRevisionOfferIdentityRow[]> {
    const hexIds = ids.map(toObjectIdHex);
    const rows = await this.db.query<OfferIdentityPgRow>(pgSql`
      SELECT id, offer_id, merchant_id
      FROM ${this.offers}
      WHERE id = ANY(${hexIds}::text[])
        AND disabled IS NOT TRUE
        AND COALESCE(status, '') NOT IN ('pending_review', 'rejected')
    `);
    return rows.map((row) => {
      const out: QuestRevisionOfferIdentityRow = {
        _id: new Types.ObjectId(row.id),
      };
      if (row.offer_id !== null) out.offer_id = Number(row.offer_id);
      if (row.merchant_id !== null) out.merchant_id = Number(row.merchant_id);
      return out;
    });
  }

  async questById(id: Types.ObjectId): Promise<QuestRevisionQuestRow | null> {
    const row = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${toObjectIdHex(id)}
      LIMIT 1
    `);
    return row ? (rowToQuest(row) as QuestRevisionQuestRow) : null;
  }

  async revisionOwners(
    draftId: Types.ObjectId,
    requestKey: string,
  ): Promise<QuestRevisionOwners> {
    const [idRow, requestRow] = await Promise.all([
      this.db.queryOne<QuestPgRow>(pgSql`
        SELECT ${QUEST_SELECT_COLUMNS}
        FROM ${this.quests}
        WHERE id = ${toObjectIdHex(draftId)}
        LIMIT 1
      `),
      this.db.queryOne<QuestPgRow>(pgSql`
        SELECT ${QUEST_SELECT_COLUMNS}
        FROM ${this.quests}
        WHERE revision_request_key = ${requestKey}
        LIMIT 1
      `),
    ]);
    return {
      idOwner: idRow ? (rowToQuest(idRow) as QuestRevisionQuestRow) : null,
      requestOwner: requestRow
        ? (rowToQuest(requestRow) as QuestRevisionQuestRow)
        : null,
    };
  }

  async insertRevisionDraft(
    draft: QuestRevisionQuestRow & {
      _id: Types.ObjectId;
      revision_request_key: string;
    },
  ): Promise<QuestRevisionDraftInsert> {
    const rawTasks = Array.isArray(draft.tasks) ? draft.tasks : [];
    const draftWithDefaults = {
      __v: 0,
      ...draft,
      tasks: rawTasks.map((task) => ({
        enabled: true,
        notes: '',
        sort_order: 0,
        source_offer_remediation_required: false,
        wording: '',
        wording_en: '',
        wording_th: '',
        ...(task as Record<string, unknown>),
      })),
    };
    let inserted: QuestPgRow | null;
    try {
      inserted = await insertQuestRow(this.db, this.quests, draftWithDefaults, {
        onConflictIdDoNothing: true,
        timestampsIfAbsent: new Date(),
      });
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return { outcome: 'duplicate' };
      }
      throw error;
    }

    if (inserted) {
      return {
        outcome: 'upserted',
        row: rowToQuest(inserted) as QuestRevisionQuestRow,
      };
    }

    const existing = await this.db.queryOne<QuestPgRow>(pgSql`
      SELECT ${QUEST_SELECT_COLUMNS}
      FROM ${this.quests}
      WHERE id = ${toObjectIdHex(draft._id)}
        AND revision_request_key = ${draft.revision_request_key}
      LIMIT 1
    `);
    if (!existing) {
      return { outcome: 'duplicate' };
    }
    return {
      outcome: 'upserted',
      row: rowToQuest(existing) as QuestRevisionQuestRow,
    };
  }

  async publishDraft(
    questId: Types.ObjectId,
    expected: QuestRevisionPublishExpectation,
    publication: QuestRevisionPublication,
  ): Promise<QuestRevisionQuestRow | 'stale' | 'duplicate'> {
    const nowIso = new Date().toISOString();
    let updated: QuestPgRow | null;
    try {
      updated = await this.db.queryOne<QuestPgRow>(pgSql`
        UPDATE ${this.quests}
        SET
          publication_status = 'published',
          published_at = ${publication.publishedAt.toISOString()}::timestamptz,
          published_by = ${publication.publishedBy},
          publish_request_key = ${publication.requestKey},
          publish_payload_hash = ${publication.payloadHash},
          status = 'scheduled',
          updated_at = ${nowIso}::timestamptz
        WHERE id = ${toObjectIdHex(questId)}
          AND publication_status = 'draft'
          AND campaign_revision = ${expected.campaignRevision}
          AND config_revision = ${expected.configRevision}
          AND revision_source_campaign_revision = ${expected.sourceCampaignRevision}
          AND revision_source_config_revision = ${expected.sourceConfigRevision}
          AND start_date > ${expected.startsAfter.toISOString()}::timestamptz
        RETURNING ${QUEST_SELECT_COLUMNS}
      `);
    } catch (error) {
      if (isPgUniqueViolation(error)) {
        return 'duplicate';
      }
      throw error;
    }
    return updated ? (rowToQuest(updated) as QuestRevisionQuestRow) : 'stale';
  }

  async latestRevisionOf(
    sourceId: Types.ObjectId,
  ): Promise<{ _id?: unknown; revision_number?: unknown } | null> {
    const row = await this.db.queryOne<LatestRevisionPgRow>(pgSql`
      SELECT id, revision_number
      FROM ${this.quests}
      WHERE revision_of = ${toObjectIdHex(sourceId)}
      ORDER BY revision_number DESC NULLS LAST, id DESC
      LIMIT 1
    `);
    if (!row) return null;
    return {
      _id: new Types.ObjectId(row.id),
      ...(row.revision_number !== null
        ? { revision_number: row.revision_number }
        : {}),
    };
  }
}
