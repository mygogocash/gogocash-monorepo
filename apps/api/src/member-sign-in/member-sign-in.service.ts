import { isIP } from 'net';

import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_PAGE,
  type AdminV2MemberSignIn,
  type AdminV2MemberSignInsResponse,
  type AdminV2SignInAction,
  type AdminV2SignInMethod,
} from '@gogocash/contracts';

import { resolveClientIp, type ClientIpRequest } from 'src/auth/client-ip';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import { readTapClient } from 'src/tracking-tap/tap-client';
import {
  MEMBER_SIGN_IN_RETENTION_DAYS,
  MEMBER_SIGN_IN_USER_AGENT_MAX,
  MemberSignInEvent,
} from './schemas/member-sign-in-event.schema';

const DAY_MS = 24 * 60 * 60 * 1000;
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** IP text: 2 to 45 of 0-9, a-f, '.' and ':' (45: the longest IPv6 form). */
const IP_TEXT = /^[0-9a-f:.]{2,45}$/;
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/;
/** The admin read's fields: no `user_id`, `expires_at` or User-Agent. */
const READ_FIELDS = 'at action auth_method ip ip_trusted platform app_version';
/** The member's own export also carries the User-Agent. */
const EXPORT_FIELDS = `${READ_FIELDS} user_agent`;

/**
 * #3478: the sign-in log is off unless MEMBER_SIGN_IN_LOG_ENABLED is the
 * literal `1` on gogocash-api. Unset, `0`, `true` and ` 1` keep it off. Read
 * on every sign-in, so unsetting it stops new rows at once; rows already
 * written stay readable until they expire. The literal
 * `process.env.MEMBER_SIGN_IN_LOG_ENABLED`, so
 * audit/kill-switch-inventory.spec.ts sees the read.
 */
export function isMemberSignInLogEnabled(): boolean {
  return process.env.MEMBER_SIGN_IN_LOG_ENABLED === '1';
}

/**
 * The IP as stored: lower case, an IPv4 address seen as IPv6 written as plain
 * IPv4, and '' for anything else (a forged header can hold any text).
 */
function storedIp(raw: string | undefined): string {
  const ip = (raw ?? '').trim().toLowerCase();
  if (!IP_TEXT.test(ip) || isIP(ip) === 0) return '';
  return IPV4_MAPPED.exec(ip)?.[1] ?? ip;
}

/** The User-Agent header, trimmed and cut short; null when there is none. */
function storedUserAgent(req: ClientIpRequest): string | null {
  const raw = req.headers?.['user-agent'];
  const agent = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? '';
  return agent ? agent.slice(0, MEMBER_SIGN_IN_USER_AGENT_MAX) : null;
}

type Row = Record<string, unknown>;

/** The admin read's filters, after the member page's own checks. */
export type MemberSignInPageQuery = {
  /** From this instant (a Bangkok midnight), included. */
  start?: Date;
  /** Before this instant (the Bangkok midnight after the last day). */
  endExclusive?: Date;
  /** The stored IP equals it or starts with it, compared without case. */
  ip?: string;
  page?: number;
  limit?: number;
};

/** One row in the contract's shape (`AdminV2MemberSignIn`). */
function toSignIn(row: Row): AdminV2MemberSignIn {
  return {
    at: new Date(row.at as Date).toISOString(),
    action: row.action as AdminV2SignInAction,
    authMethod: row.auth_method as AdminV2SignInMethod,
    ip: typeof row.ip === 'string' ? row.ip : '',
    ipTrusted: row.ip_trusted === true,
    platform: typeof row.platform === 'string' ? row.platform : null,
    appVersion: typeof row.app_version === 'string' ? row.app_version : null,
  };
}

/**
 * #3478: the member sign-in log (`member_sign_in_events`) and its four
 * duties: the write on each sign-in (AuthController), the admin member page
 * read (MemberActivityService), and the two PDPA duties that are hand-kept
 * lists elsewhere, the export (PdpaGatherService) and the erasure
 * (UserService.purgeDueAccountDeletions). Same pattern as
 * TrackingTapMemberDataService.
 */
@Injectable()
export class MemberSignInService {
  private readonly logger = new Logger(MemberSignInService.name);

  constructor(
    @InjectModel(MemberSignInEvent.name)
    private readonly signInModel: Model<MemberSignInEvent>,
  ) {}

  /**
   * One row for a sign-in or registration that succeeded. The caller does
   * not wait for it, so the log never delays or fails a sign-in: every error
   * is caught and logged by its name only, never the IP or the member.
   * Writes nothing while the switch is off or when the outcome names no
   * member.
   */
  async record(
    req: ClientIpRequest,
    outcome: unknown,
    authMethod: AdminV2SignInMethod,
    now: Date = new Date(),
  ): Promise<void> {
    if (!isMemberSignInLogEnabled()) return;
    try {
      const result = (outcome ?? {}) as {
        user?: { _id?: unknown } | null;
        is_new_user?: unknown;
        auth_flow?: unknown;
      };
      const userId = String(result.user?._id ?? '').trim();
      if (!OBJECT_ID_HEX.test(userId)) return;
      const client = resolveClientIp(req);
      const ip = storedIp(client.ip);
      const build = readTapClient(req);
      await this.signInModel.create({
        user_id: new Types.ObjectId(userId),
        at: now,
        // The test notifyNewSignIn uses for a brand-new account.
        action:
          result.auth_flow === 'register' || result.is_new_user === true
            ? 'register'
            : 'sign_in',
        auth_method: authMethod,
        ip,
        // #3478 review L3: verified only when the edge vouched for the
        // request and the IP is its own `cf-connecting-ip`.
        ip_trusted: client.trusted && client.fromCfConnectingIp && ip !== '',
        platform: build?.platform ?? null,
        app_version: build?.version ?? null,
        user_agent: storedUserAgent(req),
        expires_at: new Date(
          now.getTime() + MEMBER_SIGN_IN_RETENTION_DAYS * DAY_MS,
        ),
      });
    } catch (error: unknown) {
      this.logger.warn(
        `Member sign-in log write failed: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /** One admin page, newest first; a null `userId` gets an empty page. */
  async pageForMember(
    userId: Types.ObjectId | null,
    query: MemberSignInPageQuery = {},
  ): Promise<AdminV2MemberSignInsResponse> {
    const page = Math.min(
      ADMIN_V2_SIGN_INS_MAX_PAGE,
      Math.max(1, Math.trunc(Number(query.page)) || 1),
    );
    const limit = Math.min(
      ADMIN_V2_SIGN_INS_MAX_LIMIT,
      Math.max(
        1,
        Math.trunc(Number(query.limit)) || ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
      ),
    );
    if (!userId) {
      return { data: [], meta: { total: 0, page, limit, totalPages: 0 } };
    }
    const filter: Row = { user_id: userId };
    if (query.start || query.endExclusive) {
      filter.at = mongoose.trusted({
        ...(query.start ? { $gte: query.start } : {}),
        ...(query.endExclusive ? { $lt: query.endExclusive } : {}),
      });
    }
    if (query.ip) {
      // The query DTO admits only 0-9, a-f, A-F, '.' and ':'. Searched the
      // way the writer stores an IP (#3478 review L7): lower case, and an
      // IPv4 address written as IPv6 (`::ffff:203.0.113.5`) as plain IPv4.
      const wanted = query.ip.toLowerCase().replace(/^::ffff:(?=\d)/, '');
      filter.ip = mongoose.trusted({
        $regex: `^${escapeRegexLiteral(wanted)}`,
        $options: 'i',
      });
    }
    const [rows, total] = await Promise.all([
      this.signInModel
        .find(filter)
        .select(READ_FIELDS)
        .sort({ at: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .exec(),
      this.signInModel.countDocuments(filter).exec(),
    ]);
    return {
      data: (rows as unknown as Row[]).map(toSignIn),
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * PDPA export (s.30): every row of the member, oldest first, with the
   * User-Agent the admin read leaves out, and no row id, member id or expiry.
   */
  async gatherForUser(
    userId: string,
  ): Promise<{ signIns: Record<string, unknown>[] }> {
    if (!Types.ObjectId.isValid(userId)) return { signIns: [] };
    const rows = await this.signInModel
      .find({ user_id: new Types.ObjectId(userId) })
      .select(EXPORT_FIELDS)
      .sort({ at: 1, _id: 1 })
      .lean()
      .exec();
    return {
      signIns: (rows as unknown as Row[]).map((row) => ({
        ...toSignIn(row),
        userAgent: typeof row.user_agent === 'string' ? row.user_agent : null,
      })),
    };
  }

  /**
   * Erasure. Store errors propagate on purpose: the caller skips the
   * anonymizing write and retries the whole account on the next run, rather
   * than marking it erased while these rows survive. The 90-day expiry is
   * retention, not erasure.
   */
  async purgeForUser(userId: Types.ObjectId): Promise<{ signIns: number }> {
    const result = await this.signInModel.deleteMany({ user_id: userId });
    return { signIns: result.deletedCount ?? 0 };
  }
}
