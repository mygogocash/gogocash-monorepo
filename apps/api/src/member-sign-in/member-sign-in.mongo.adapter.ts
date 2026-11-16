import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { escapeRegexLiteral } from 'src/common/escape-regex';

import {
  MemberSignInPort,
  type MemberSignInInsert,
  type MemberSignInPageQuery,
  type MemberSignInPageResult,
  type MemberSignInReadRow,
} from './member-sign-in.port';
import {
  MEMBER_SIGN_IN_TTL_INDEX,
  MemberSignInEvent,
} from './schemas/member-sign-in-event.schema';

/** The admin read's fields: no `user_id`, `expires_at` or User-Agent. */
const READ_FIELDS = 'at action auth_method ip ip_trusted platform app_version';
/** The member's own export also carries the User-Agent. */
const EXPORT_FIELDS = `${READ_FIELDS} user_agent`;

/**
 * `MemberSignInPort` on MongoDB, the `member_sign_in_events` collection
 * (#6399 Part 1). The commands are the ones `MemberSignInService` and
 * `MemberSignInIndexReporter` sent before the move: `create` for the write,
 * `find` plus `countDocuments` for the page, `find` for the export,
 * `deleteMany` for erasure, and `init` then `listIndexes` for the retention
 * index. A store error is rethrown, so the service still sees its name and
 * erasure still retries.
 */
@Injectable()
export class MongoMemberSignInAdapter extends MemberSignInPort {
  constructor(
    @InjectModel(MemberSignInEvent.name)
    private readonly signInModel: Model<MemberSignInEvent>,
  ) {
    super();
  }

  async insert(row: MemberSignInInsert): Promise<void> {
    await this.signInModel.create({
      user_id: new Types.ObjectId(row.userId),
      at: row.at,
      action: row.action,
      auth_method: row.authMethod,
      ip: row.ip,
      ip_trusted: row.ipTrusted,
      platform: row.platform,
      app_version: row.appVersion,
      user_agent: row.userAgent,
      expires_at: row.expiresAt,
    });
  }

  async page(query: MemberSignInPageQuery): Promise<MemberSignInPageResult> {
    const filter = this.filter(query);
    const [rows, total] = await Promise.all([
      this.signInModel
        .find(filter)
        .select(READ_FIELDS)
        .sort({ at: -1, _id: -1 })
        .skip(query.skip)
        .limit(query.limit)
        .lean()
        .exec(),
      this.signInModel.countDocuments(filter).exec(),
    ]);
    return {
      rows: rows.map((row) =>
        readRow(row as unknown as Record<string, unknown>),
      ),
      total,
    };
  }

  async gather(userId: string): Promise<MemberSignInReadRow[]> {
    const rows = await this.signInModel
      .find({ user_id: new Types.ObjectId(userId) })
      .select(EXPORT_FIELDS)
      .sort({ at: 1, _id: 1 })
      .lean()
      .exec();
    return rows.map((row) =>
      readRow(row as unknown as Record<string, unknown>),
    );
  }

  async purge(userId: string): Promise<number> {
    const result = await this.signInModel.deleteMany({
      user_id: new Types.ObjectId(userId),
    });
    return result.deletedCount ?? 0;
  }

  async retentionIndexPresent(): Promise<boolean> {
    await this.signInModel.init();
    const indexes = await this.signInModel.listIndexes();
    return indexes.some((index) => index.name === MEMBER_SIGN_IN_TTL_INDEX);
  }

  private filter(query: MemberSignInPageQuery): Record<string, unknown> {
    const filter: Record<string, unknown> = {
      user_id: new Types.ObjectId(query.userId),
    };
    if (query.start || query.endExclusive) {
      filter.at = {
        ...(query.start ? { $gte: query.start } : {}),
        ...(query.endExclusive ? { $lt: query.endExclusive } : {}),
      };
    }
    if (query.ipPrefix !== undefined) {
      filter.ip = {
        $regex: `^${escapeRegexLiteral(query.ipPrefix)}`,
        $options: 'i',
      };
    }
    return filter;
  }
}

function readRow(doc: Record<string, unknown>): MemberSignInReadRow {
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key === '_id') continue;
    row[key] = value instanceof Types.ObjectId ? value.toHexString() : value;
  }
  return row as MemberSignInReadRow;
}

/** The sign-in port, on MongoDB, for the member sign-in module's providers. */
export const MEMBER_SIGN_IN_PORT_PROVIDER: Provider = {
  provide: MemberSignInPort,
  useClass: MongoMemberSignInAdapter,
};
