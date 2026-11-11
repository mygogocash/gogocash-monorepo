import type {
  AdminEmailCatalogResponse,
  AdminEmailCatalogWords,
  AdminEmailMemberListResponse,
  AdminOpsRoutingResponse,
  NotificationCampaignEmailRow,
  UserLocale,
} from '@gogocash/contracts';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { UserAdmin } from 'src/admin/user-admin/schemas/user-admin.schema';
import { CountriesService } from 'src/countries/countries.service';
import { SYSTEM_EMAILS } from 'src/email/system-email.catalog';
import { renderNotificationCopy } from 'src/notification/notification-copy.catalog';
import {
  NOTIFICATION_EVENT_CATALOG,
  NOTIFICATION_EVENT_SENT_BY_CODE,
  type NotificationEventKey,
  type NotificationEventVars,
} from 'src/notification/notification-event.catalog';
import { audienceForOpsAlert } from 'src/ops-alert/ops-alert-audience';
import { OPS_ALERT_EVENT_KEYS } from 'src/ops-alert/ops-alert-event.catalog';
import { User } from 'src/user/schemas/user.schema';

import {
  buildCampaignAudienceFilter,
  emailDeliverableUserMatch,
  scopedAdminCampaignMarket,
} from './notification-campaign-audience';

const LOOKS_LIKE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/**
 * Fixed sample vars for BE-21 catalog words (#4262). Matches the admin mock's
 * 1,290.00 THB sample so page 79 practice data and the live catalog agree.
 * Never member data. #5723 (slice 2.2): the message preview renders from the
 * same values, so the words and the preview of one message agree.
 */
export const CATALOG_SAMPLE_VARS: NotificationEventVars = {
  amount: '1,290.00',
  currency: 'THB',
  merchant: 'Shopee',
  method: 'promptpay',
  reference: 'ref-42',
  points: '120',
  questName: 'Weekly streak',
  reason: 'account name mismatch',
  // An ISO instant, the shape live sends carry since #5722, so the words show
  // the time as members read it: 07:00 on 25 July, Bangkok clock.
  occurredAt: '2026-07-25T00:00:00.000Z',
  detail: 'iPhone · Bangkok',
  dueAt: '2026-08-06T16:59:59.999Z',
  inviterReward: 'cash',
};

type MemberRow = {
  _id: Types.ObjectId;
  email?: string;
  market?: string;
  country?: string;
  membership_tier?: string;
};

@Injectable()
export class AdminEmailsService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(UserAdmin.name)
    private readonly adminModel: Model<UserAdmin>,
    private readonly config: ConfigService,
    private readonly countries: CountriesService,
  ) {}

  async listMembers(
    market?: string,
    page = 1,
    limit = DEFAULT_LIMIT,
    access: AdminGeoAccess = HQ_ACCESS,
  ): Promise<AdminEmailMemberListResponse> {
    const safePage = Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
    const safeLimit = Math.min(
      MAX_LIMIT,
      Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_LIMIT,
    );
    if (isEmptyCountryAssignment(access.countrySet)) {
      return {
        members: [],
        pagination: { page: safePage, limit: safeLimit, total: 0 },
      };
    }
    const registered = await this.countries.listIso2Codes();
    // A non-HQ admin reads only its own markets: an explicit market, TH
    // included, must be in scope, and no market means TH only when TH is.
    const scope = scopedAdminCampaignMarket(market, registered, access);
    const filter = {
      ...buildCampaignAudienceFilter(scope, {}),
      ...emailDeliverableUserMatch(),
    };

    const [facet] = await this.userModel.aggregate<{
      total?: Array<{ count?: number }>;
      page?: MemberRow[];
    }>([
      { $match: filter },
      {
        $lookup: {
          from: 'notificationpreferences',
          let: { userId: '$_id' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$user_id', '$$userId'] },
                    { $eq: ['$email_enabled', true] },
                  ],
                },
              },
            },
            { $limit: 1 },
          ],
          as: 'emailPreference',
        },
      },
      { $match: { 'emailPreference.0': mongoose.trusted({ $exists: true }) } },
      {
        $facet: {
          total: [{ $count: 'count' }],
          page: [
            { $sort: { _id: 1 } },
            { $skip: (safePage - 1) * safeLimit },
            { $limit: safeLimit },
            {
              $project: {
                email: 1,
                market: 1,
                country: 1,
                membership_tier: 1,
              },
            },
          ],
        },
      },
    ]);

    const total = Number(facet?.total?.[0]?.count ?? 0);
    return {
      members: (facet?.page ?? []).map(toEmailRow),
      pagination: { page: safePage, limit: safeLimit, total },
    };
  }

  /**
   * #5723 (slice 2.1): every email the API sends, once. The 17 member events
   * say whether code sends them (`sent_by_code`) and carry English, Thai and
   * Vietnamese sample words; `system_emails` lists the rest; ops alerts are
   * a count, since Alert routing lists them. Built fresh on each call.
   */
  catalog(): AdminEmailCatalogResponse {
    return {
      events: Object.values(NOTIFICATION_EVENT_CATALOG).map((event) => {
        const key = event.key as NotificationEventKey;
        return {
          key: event.key,
          label: event.label,
          category: event.category,
          channels: [...event.channels],
          always_send: event.alwaysSend,
          sent_by_code: NOTIFICATION_EVENT_SENT_BY_CODE[key],
          words: {
            en: catalogWords(key, 'en'),
            th: catalogWords(key, 'th'),
            vi: catalogWords(key, 'vi'),
          },
        };
      }),
      system_emails: SYSTEM_EMAILS.map((email) => ({
        key: email.key,
        label: email.label,
        audience: email.audience,
        when: email.when,
        languages: [...email.languages],
        sent_by_code: email.sentFrom.length > 0,
      })),
      ops_alert_count: OPS_ALERT_EVENT_KEYS.length,
    };
  }

  async opsRouting(): Promise<AdminOpsRoutingResponse> {
    const shared = (
      this.config.get<string>('env.OPS_ALERT_EMAIL') ?? ''
    ).trim();
    const rows = (await this.adminModel
      .find({
        role: mongoose.trusted({
          $in: [
            'superadmin',
            'super_admin',
            'approver',
            'admin',
            // #3113: the Accountant receives the withdrawal alerts.
            'accountant',
          ],
        }),
      })
      .select({ _id: 0, email: 1, role: 1 })
      .lean()) as unknown as Array<{ email?: string; role?: string }>;

    const seen = new Set<string>();
    const adminEmails: AdminOpsRoutingResponse['admin_emails'] = [];
    for (const row of rows) {
      const email = String(row.email ?? '').trim();
      if (!LOOKS_LIKE_EMAIL.test(email)) continue;
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      adminEmails.push({ email, role: String(row.role ?? '') });
    }

    return {
      shared_mailbox_configured: LOOKS_LIKE_EMAIL.test(shared),
      events: OPS_ALERT_EVENT_KEYS.map((key) => ({
        key,
        roles: [...audienceForOpsAlert(key)],
      })),
      admin_emails: adminEmails,
    };
  }
}

/** One language's sample words for an event, from the member copy catalog. */
function catalogWords(
  key: NotificationEventKey,
  locale: UserLocale,
): AdminEmailCatalogWords {
  const rendered = renderNotificationCopy(key, CATALOG_SAMPLE_VARS, locale);
  return {
    locale: rendered.locale,
    subject: rendered.subject,
    lines: [...rendered.lines],
    push: { title: rendered.push.title, body: rendered.push.body },
  };
}

function toEmailRow(row: MemberRow): NotificationCampaignEmailRow {
  return {
    id: String(row._id),
    email: String(row.email ?? ''),
    ...(row.market ? { market: row.market } : {}),
    ...(row.country ? { country: row.country } : {}),
    ...(row.membership_tier ? { membership_tier: row.membership_tier } : {}),
  };
}
