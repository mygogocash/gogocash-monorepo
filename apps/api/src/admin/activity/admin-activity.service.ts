import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  HQ_ACCESS,
  isHqCountrySet,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import type { ClientSession } from 'mongoose';
import { isMaintenanceWritesFrozen } from 'src/common/maintenance-gate';
import {
  hasOpenMongoTransaction,
  mongoTokenFor,
} from 'src/data-access/transaction.mongo.adapter';
import {
  isTransactionToken,
  type TransactionToken,
} from 'src/data-access/transaction.port';
import { AdminActivityActorType } from './schemas/admin-activity-event.schema';
import {
  AdminActivityPort,
  type AdminActivityChangeRow,
  type AdminActivityFilter,
} from './admin-activity.port';
import {
  ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
  ADMIN_ACTIVITY_MAX_LIMIT,
  ADMIN_ACTIVITY_MAX_PAGE,
  ADMIN_ACTIVITY_MAX_SEARCH_LENGTH,
} from './dto/list-admin-activity-query.dto';
import {
  isAdminReadAction,
  isAdminReadVia,
  readExpireAt,
  sanitizeReadMetadata,
  type AppendReadInput,
} from './admin-activity-read';
import {
  ADMIN_ACTIVITY_EXPORT_MAX_ROWS,
  parseActivityChanges,
  renderActivityCsv,
  type ActivityExportRow,
} from './admin-activity-export';

type ActivityDetails = {
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata?: Record<string, unknown>;
  occurred_at?: Date;
};

export type AppendActivityInput = ActivityDetails &
  (
    | {
        actor_type: 'admin';
        actor_id: string;
        actor_label: string;
      }
    | {
        actor_type: Exclude<AdminActivityActorType, 'admin'>;
        actor_id?: string;
        actor_label?: string;
      }
  );

export type ListActivityQuery = {
  page?: number | string;
  limit?: number | string;
  from?: string;
  to?: string;
  actor_id?: string;
  action?: string;
  entity_type?: string;
  entity_id?: string;
  /** #3982: brand + its programmes. */
  brand_id?: string;
  search?: string;
  include_reads?: boolean | string;
};

/**
 * #4537: hears a saved change (never a read) once it is written; with a
 * transaction session, once the session ends, so it reads what committed.
 */
export type ActivityAppendedListener = (input: AppendActivityInput) => unknown;

/** Payout evidence / media refs must not ship to the activity list UI. */
const REDACTED_METADATA_KEYS = new Set([
  'slip_file',
  'previous_slip_file',
  // #3113: bank evidence of a returned transfer.
  'return_evidence_file',
]);

@Injectable()
export class AdminActivityService {
  private readonly logger = new Logger(AdminActivityService.name);
  private readonly listeners = new Set<ActivityAppendedListener>();

  constructor(private readonly port: AdminActivityPort) {}

  /**
   * #4537: `listener` hears every change saved from now on (`append` and
   * `appendRequired`, not reads). It runs after the write and never holds up
   * or fails the caller: a listener that throws is logged. Returns a stop
   * function. The brand program order uses it to notice a takeover from the
   * pause or switch-off that caused it (`ProgramTakeoverService`).
   */
  onAppended(listener: ActivityAppendedListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(input: AppendActivityInput, session?: ClientSession): void {
    if (this.listeners.size === 0) return;
    const run = () => {
      for (const listener of this.listeners) {
        void Promise.resolve()
          .then(() => listener(input))
          .catch((error: unknown) => {
            this.logger.warn(
              `Activity listener failed on ${input.action}: ${
                error instanceof Error ? error.message : String(error)
              }`,
            );
          });
      }
    };
    // Inside a transaction the row is not committed yet: wait for the session
    // to end, so a listener reads the committed state (or, after an abort,
    // the unchanged one).
    const once = (session as { once?: unknown } | undefined)?.once;
    if (session && typeof once === 'function') {
      session.once('ended', run);
      return;
    }
    run();
  }

  /**
   * Durable standalone append. Failures propagate so a privileged caller can
   * never report success after silently losing its forensic record.
   * Security-sensitive transactional mutations should use appendRequired.
   */
  async append(input: AppendActivityInput): Promise<void> {
    await this.port.insertChange(this.toDocument(input));
    this.notify(input);
  }

  /**
   * Access-log append for admin reads of personal data. Failures propagate so
   * a privileged GET cannot succeed after silently losing its forensic record.
   * Metadata is allowlisted — search terms and PII values never persist.
   */
  async appendRead(input: AppendReadInput): Promise<void> {
    if (!isAdminReadAction(input.action)) {
      throw new BadRequestException('action is not a registered read event');
    }
    const row = {
      occurred_at: new Date(),
      actor_type: 'admin' as const,
      actor_id: input.actor_id,
      actor_label: input.actor_label,
      action: input.action,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      summary: input.summary,
      metadata: sanitizeReadMetadata(input.metadata),
      access_kind: 'read' as const,
      expire_at: readExpireAt(),
      // #5706 S17: who made the read, the browser agent or the page.
      ...(isAdminReadVia(input.via) ? { via: input.via } : {}),
    };
    // #6406 decision 3A: while the write freeze is on, the row goes to the
    // structured log and the database is not touched. The freeze refuses every
    // write method before a handler runs, so only a read reaches this line.
    // The log line holds what the row holds, except `actor_label` (a username
    // or an email): `actor_id` names the admin.
    if (isMaintenanceWritesFrozen()) {
      const { actor_label: _label, ...logged } = row;
      this.logger.log(
        `admin_read_audit_diverted ${JSON.stringify({
          ...logged,
          occurred_at: row.occurred_at.toISOString(),
          expire_at: row.expire_at.toISOString(),
        })}`,
      );
      return;
    }
    await this.port.insertRead(row);
  }

  /**
   * Transactional append for security and money events. Any write failure is
   * deliberately propagated so Mongo aborts the enclosing mutation instead of
   * committing a privileged action without its forensic record.
   */
  async appendRequired(
    input: AppendActivityInput,
    session?: ClientSession,
  ): Promise<void> {
    // `session` is optional only for the pre-task-v2 quarantine release
    // (#1874), which opts in to a non-transactional audit because there is no
    // transaction to enlist in. Failures still propagate, so a caller cannot
    // report a clean privileged action with no forensic record.
    const row = this.toDocument(input);
    // #6402 Part 3: a session with an open transaction reaches the port as
    // its token; an idle one is the session the insert goes on.
    if (!session) {
      await this.port.insertRequiredChange(row, null);
    } else if (isTransactionToken(session)) {
      await this.appendRequiredInTx(input, session);
      return;
    } else if (hasOpenMongoTransaction(session)) {
      await this.port.insertRequiredChange(row, mongoTokenFor(session));
    } else {
      await this.port.insertRequiredChange(row, null, session);
    }
    this.notify(input, session);
  }

  /**
   * Port-owned transaction variant of `appendRequired` (#6402 / #6407).
   * Passes a `TransactionToken` (or `null` when a service falls back outside a
   * transaction) straight to `AdminActivityPort.insertRequiredChange` without
   * opening or unwrapping a MongoDB session.
   */
  async appendRequiredInTx(
    input: AppendActivityInput,
    tx: TransactionToken | null,
  ): Promise<void> {
    const row = this.toDocument(input);
    await this.port.insertRequiredChange(row, tx);
    this.notify(input);
  }

  async list(query: ListActivityQuery, access: AdminGeoAccess = HQ_ACCESS) {
    const page = this.boundedInteger(
      query.page,
      1,
      ADMIN_ACTIVITY_MAX_PAGE,
      'page',
    );
    const limit = this.boundedInteger(
      query.limit,
      20,
      ADMIN_ACTIVITY_MAX_LIMIT,
      'limit',
    );
    const skip = (page - 1) * limit;

    const filter = this.buildFilter(query, access);

    const [rows, total] = await Promise.all([
      this.port.findEvents(filter, { skip, limit }),
      this.port.countEvents(filter),
    ]);

    const data = rows.map((row) => {
      const metadata = this.redactMetadata(row.metadata);
      return {
        ...row,
        metadata,
        // #3960: same parser as the CSV export's changes column.
        changes: parseActivityChanges(metadata),
      };
    });

    return { data, total, page, limit };
  }

  /**
   * Platform activity as one CSV file (#3960): the same filters, country scope
   * and redaction as `list`, over every matching row up to the cap. More rows
   * than the cap are refused with a 400, never cut, so the file is the whole
   * answer to the filters. The count and the read share one filter.
   */
  async exportCsv(
    query: Omit<ListActivityQuery, 'page' | 'limit'>,
    access: AdminGeoAccess,
  ): Promise<{ csv: string; rowCount: number }> {
    const filter = this.buildFilter(query, access);
    const total = await this.port.countEvents(filter);
    if (total > ADMIN_ACTIVITY_EXPORT_MAX_ROWS) {
      throw this.exportTooLargeError();
    }
    const rows = await this.port.findEventsForExport(
      filter,
      ADMIN_ACTIVITY_EXPORT_MAX_ROWS + 1,
    );
    if (rows.length > ADMIN_ACTIVITY_EXPORT_MAX_ROWS) {
      throw this.exportTooLargeError();
    }
    const exportRows: ActivityExportRow[] = rows.map((row) => ({
      ...row,
      metadata: this.redactMetadata(row.metadata),
    }));
    return { csv: renderActivityCsv(exportRows), rowCount: rows.length };
  }

  /**
   * The filter that `list` and `exportCsv` share (#3960). It validates the
   * filters, so a bad input throws before any read.
   */
  private buildFilter(
    query: Omit<ListActivityQuery, 'page' | 'limit'>,
    access: AdminGeoAccess,
  ): AdminActivityFilter {
    const actorId = this.boundedText(
      query.actor_id,
      ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
      'actor_id',
    );
    const action = this.boundedText(
      query.action,
      ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
      'action',
    );
    const entityType = this.boundedText(
      query.entity_type,
      ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
      'entity_type',
    );
    const entityId = this.boundedText(
      query.entity_id,
      ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
      'entity_id',
    );
    const brandId = this.boundedText(
      query.brand_id,
      ADMIN_ACTIVITY_MAX_FILTER_LENGTH,
      'brand_id',
    );

    const includeReads =
      query.include_reads === true ||
      query.include_reads === 'true' ||
      Boolean(entityId) ||
      Boolean(brandId) ||
      (typeof action === 'string' && isAdminReadAction(action));

    let fromDate: Date | undefined;
    let toDate: Date | undefined;
    if (query.from) {
      fromDate = this.validDate(query.from, 'from');
    }
    if (query.to) {
      toDate = this.validDate(query.to, 'to');
    }
    if (fromDate && toDate && fromDate > toDate) {
      throw new BadRequestException('from must be before or equal to to');
    }

    const search = this.boundedText(
      query.search,
      ADMIN_ACTIVITY_MAX_SEARCH_LENGTH,
      'search',
    );
    return {
      actorId,
      action,
      // #3982: a brand page asks by the brand alone (brand info rows and
      // every programme event stamped with it); its entity type is not used.
      entityType,
      entityId,
      brandId,
      search,
      includeReads,
      from: fromDate,
      to: toDate,
      markets: isHqCountrySet(access.countrySet)
        ? undefined
        : [...access.countrySet],
    };
  }

  /**
   * Newest-first mutation rows of a fixed set of actions on one entity, for a
   * per-record history (for example a member's freeze log, #3479). Served by
   * the `entity_type, entity_id, occurred_at` index. Read rows are excluded.
   *
   * The caller has already authorised the entity itself (geo scope included),
   * so no `metadata.market` filter applies: rows written before the market was
   * recorded must still appear in that record's own history.
   */
  async listEntityHistory(input: {
    entity_type: string;
    entity_id: string;
    actions: readonly string[];
    page?: number | string;
    limit?: number | string;
  }) {
    const page = this.boundedInteger(
      input.page,
      1,
      ADMIN_ACTIVITY_MAX_PAGE,
      'page',
    );
    const limit = this.boundedInteger(
      input.limit,
      20,
      ADMIN_ACTIVITY_MAX_LIMIT,
      'limit',
    );
    const history = {
      entityType: input.entity_type,
      entityId: input.entity_id,
      actions: input.actions,
    };
    const [rows, total] = await Promise.all([
      this.port.findEntityHistory(history, {
        skip: (page - 1) * limit,
        limit,
      }),
      this.port.countEntityHistory(history),
    ]);
    return {
      rows: rows.map((row) => ({
        ...row,
        metadata: this.redactMetadata(row.metadata),
      })),
      total,
      page,
      limit,
    };
  }

  /**
   * Who performed `action` on each of these entities, from the audit log:
   * entity id -> actor label (#3483: the admin name of an old reward
   * conversion, which kept only the admin id). Served by the
   * `entity_type, entity_id, occurred_at` index. Missing ids are absent.
   */
  async actorLabelsFor(input: {
    entity_type: string;
    entity_ids: readonly string[];
    action: string;
  }): Promise<Map<string, string>> {
    const ids = [...new Set(input.entity_ids.filter(Boolean))];
    const labels = new Map<string, string>();
    if (ids.length === 0) return labels;
    const rows = await this.port.findActorLabels({
      entityType: input.entity_type,
      entityIds: ids,
      action: input.action,
    });
    for (const row of rows) {
      if (row.entity_id && row.actor_label && !labels.has(row.entity_id)) {
        labels.set(row.entity_id, row.actor_label);
      }
    }
    return labels;
  }

  private exportTooLargeError(): BadRequestException {
    return new BadRequestException(
      `More than ${ADMIN_ACTIVITY_EXPORT_MAX_ROWS} events match this export. Narrow the dates or filters, then export again.`,
    );
  }

  private redactMetadata(
    metadata: Record<string, unknown> | undefined | null,
  ): Record<string, unknown> {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      return {};
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata)) {
      redacted[key] = REDACTED_METADATA_KEYS.has(key) ? '[redacted]' : value;
    }
    return redacted;
  }

  private boundedInteger(
    value: number | string | undefined,
    fallback: number,
    maximum: number,
    field: string,
  ): number {
    if (value === undefined) return fallback;
    const parsed =
      typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (
      typeof parsed !== 'number' ||
      !Number.isInteger(parsed) ||
      parsed < 1 ||
      parsed > maximum
    ) {
      throw new BadRequestException(
        `${field} must be an integer between 1 and ${maximum}`,
      );
    }
    return parsed;
  }

  private boundedText(
    value: string | undefined,
    maximumLength: number,
    field: string,
  ): string | undefined {
    if (value === undefined) return undefined;
    const normalized = value.trim();
    if (normalized.length > maximumLength) {
      throw new BadRequestException(
        `${field} cannot exceed ${maximumLength} characters`,
      );
    }
    return normalized || undefined;
  }

  private validDate(value: string, field: string): Date {
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return parsed;
  }

  private toDocument(input: AppendActivityInput): AdminActivityChangeRow {
    return {
      occurred_at: input.occurred_at ?? new Date(),
      actor_type: input.actor_type,
      actor_id: input.actor_id,
      actor_label: input.actor_label,
      action: input.action,
      entity_type: input.entity_type,
      entity_id: input.entity_id,
      summary: input.summary,
      metadata: input.metadata ?? {},
    };
  }
}
