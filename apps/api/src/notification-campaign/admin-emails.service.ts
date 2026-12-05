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

import {
  HQ_ACCESS,
  isEmptyCountryAssignment,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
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

import { AdminEmailRosterPort } from './admin-email-roster.port';
import {
  CampaignMemberReadPort,
  type CampaignEmailMemberRow,
} from './campaign-member-read.port';
import { scopedAdminCampaignMarket } from './notification-campaign-audience';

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

@Injectable()
export class AdminEmailsService {
  constructor(
    /**
     * The admin email member list (#6400 Part 24b): the member aggregation
     * reads `users` in the campaign module's own adapter.
     */
    private readonly members: CampaignMemberReadPort,
    /** The ops routing roster (#6400 Part 24b), read from `useradmins`. */
    private readonly roster: AdminEmailRosterPort,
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
    const { total, page: rows } = await this.members.listEmailMembersPage({
      market: scope,
      skip: (safePage - 1) * safeLimit,
      limit: safeLimit,
    });
    return {
      members: rows.map(toEmailRow),
      pagination: { page: safePage, limit: safeLimit, total },
    };
  }

  /**
   * #5723 (slice 2.1): every email the API sends, once. The 18 member events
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
    const rows = await this.roster.listOpsRoutingAdmins([
      'superadmin',
      'super_admin',
      'approver',
      'admin',
      // #3113: the Accountant receives the withdrawal alerts.
      'accountant',
    ]);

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

function toEmailRow(row: CampaignEmailMemberRow): NotificationCampaignEmailRow {
  return {
    id: String(row._id),
    email: String(row.email ?? ''),
    ...(row.market ? { market: row.market } : {}),
    ...(row.country ? { country: row.country } : {}),
    ...(row.membership_tier ? { membership_tier: row.membership_tier } : {}),
  };
}
