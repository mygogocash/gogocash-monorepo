import mongoose from 'mongoose';
import {
  DEFAULT_USER_LOCALE,
  NOTIFICATION_CAMPAIGN_CHANNELS,
  normalizeUserLocale,
  type NotificationCampaignAudience,
  type NotificationCampaignChannel,
  type NotificationCampaignCopy,
  type NotificationCampaignCopyByLocale,
  type PushNotificationPayload,
  type UserLocale,
} from '@gogocash/contracts';
import { ForbiddenException } from '@nestjs/common';

import {
  ADMIN_GEO_OUT_OF_SCOPE,
  assertInScope,
  isHqCountrySet,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { requireAdminCmsMarket } from 'src/utils/strict-cms-market';

/**
 * THE ONE audience query path.
 *
 * Both the dry-run preview and the batched fan-out call this function and
 * nothing else. That is not tidiness — Phase 6 gates campaign enablement on a
 * dry run whose count matches an independent query, and two implementations of
 * "who is in this audience" would make that gate meaningless the moment they
 * drift. If targeting has to change, it changes here, once.
 *
 * WHAT IS TARGETED
 *
 * Only the three PERSISTED fields on `User`: `market`, `country`,
 * `membership_tier`. Behavioural targeting is deliberately absent; anything the
 * preview cannot reproduce exactly must not decide who gets a push.
 *
 * `market` is not an audience dimension the operator can widen. It is the strict
 * CMS scope of the campaign (`strict-cms-market`) applied as a HARD filter, so a
 * campaign composed on the TH tab cannot reach a VN member — the same rule that
 * keeps banner artwork from crossing a border, applied to something louder.
 *
 * WHO IS EXCLUDED UNCONDITIONALLY
 *
 * Disabled and anonymized accounts. A disabled account cannot use the app, and
 * an anonymized one has been through the deletion purge; pushing to either is
 * both useless and, for the second, a privacy problem. `{ field: null }` matches
 * a missing field in MongoDB, so legacy documents that never had
 * `anonymized_at` are included as expected.
 */
export function buildCampaignAudienceFilter(
  market: string,
  audience: NotificationCampaignAudience | undefined,
): Record<string, unknown> {
  const countries = normalizeAudienceValues(audience?.countries);
  const tiers = normalizeAudienceValues(audience?.membership_tiers, {
    uppercase: false,
  });

  return {
    market,
    disabled: mongoose.trusted({ $ne: true }),
    anonymized_at: null,
    ...(countries.length > 0
      ? { country: mongoose.trusted({ $in: countries }) }
      : {}),
    ...(tiers.length > 0
      ? { membership_tier: mongoose.trusted({ $in: tiers }) }
      : {}),
  };
}

/**
 * The one CMS market an admin request reads, kept inside the admin's markets.
 *
 * `?market=TH` and no market both parse to the TH kind, so whether a market was
 * asked for is read from the query itself. An explicit market, TH included,
 * must be one of the admin's markets or the request is refused with 403. No
 * market keeps meaning TH whenever the admin may read TH, because the admin
 * client leaves `market` off for TH; otherwise it is the admin's first market.
 * An assignment that resolved to no markets has no default and is refused,
 * never widened. HQ reads any registered market, as before.
 */
export function scopedAdminCampaignMarket(
  market: string | undefined,
  registered: readonly string[],
  access: AdminGeoAccess,
): string {
  const parsed = requireAdminCmsMarket(market, registered);
  if (market?.trim()) {
    const requested = parsed.kind === 'market' ? parsed.code : 'TH';
    assertInScope([requested], access.countrySet);
    return requested;
  }
  if (isHqCountrySet(access.countrySet) || access.countrySet.includes('TH')) {
    return 'TH';
  }
  const first = access.countrySet[0];
  if (!first) throw new ForbiddenException(ADMIN_GEO_OUT_OF_SCOPE);
  return first;
}

/**
 * Trim, drop empties, de-duplicate. Uppercased for ISO-2 and market codes, left
 * as authored for membership tiers (`gogopass` is stored lowercase).
 */
export function normalizeAudienceValues(
  values: readonly string[] | undefined,
  options: { uppercase?: boolean } = {},
): string[] {
  const uppercase = options.uppercase !== false;
  const seen = new Set<string>();
  for (const raw of values ?? []) {
    const value = String(raw ?? '').trim();
    if (!value) continue;
    seen.add(uppercase ? value.toUpperCase() : value);
  }
  return [...seen];
}

/**
 * Resolve one locale's copy, falling back WHOLE-MESSAGE to English.
 *
 * Same philosophy as `renderNotificationCopy` in the transactional catalog: a
 * member reads a complete message in one language or a complete message in
 * English, never a Thai title over an English body, and never an empty string.
 * Returns null only when the campaign has no usable English copy at all, which
 * the DTO rejects at save time — callers treat null as "do not send".
 */
export function resolveCampaignCopy(
  copy: NotificationCampaignCopyByLocale | undefined,
  locale: UserLocale,
): NotificationCampaignCopy | null {
  const requested = usableCopy(copy?.[locale]);
  if (requested) return requested;
  return usableCopy(copy?.[DEFAULT_USER_LOCALE]);
}

function usableCopy(
  entry: NotificationCampaignCopy | undefined,
): NotificationCampaignCopy | null {
  const title = String(entry?.title ?? '').trim();
  const body = String(entry?.body ?? '').trim();
  if (!title || !body) return null;
  return { title, body };
}

/**
 * The `payload` function `PushDispatcherService.dispatchToUser` expects.
 *
 * A function of locale rather than a value because one member can hold a Thai
 * phone and an English browser, and the copy must follow the device.
 *
 * `data.campaign_id` is opaque and non-secret; it exists so a client tap can be
 * attributed without the payload carrying anything about the member.
 */
export function campaignPushPayload(args: {
  campaignId: string;
  copy: NotificationCampaignCopyByLocale | undefined;
  path?: string;
}): ((locale: UserLocale) => PushNotificationPayload) | null {
  const english = resolveCampaignCopy(args.copy, DEFAULT_USER_LOCALE);
  if (!english) return null;

  const path = String(args.path ?? '').trim();
  return (locale: UserLocale) => {
    const resolved =
      resolveCampaignCopy(args.copy, normalizeUserLocale(locale)) ?? english;
    return {
      title: resolved.title,
      body: resolved.body,
      ...(path ? { path } : {}),
      data: { campaign_id: args.campaignId },
    };
  };
}

/**
 * Mongo match for a member who can receive email: a non-empty address that has
 * been verified. Opt-in is a separate `notificationpreferences` lookup — a
 * missing preference row is not consent.
 */
export function emailDeliverableUserMatch(): Record<string, unknown> {
  return {
    email: mongoose.trusted({ $type: 'string', $nin: [''] }),
    email_verified: true,
  };
}

/**
 * Legacy rows have no `channels` field. Treat that as push-only so a campaign
 * saved before email existed cannot start mailing the whole market.
 */
export function normalizeCampaignChannels(
  value: readonly string[] | undefined,
): NotificationCampaignChannel[] {
  const allowed = new Set<string>(NOTIFICATION_CAMPAIGN_CHANNELS);
  const seen = new Set<NotificationCampaignChannel>();
  for (const raw of value ?? []) {
    const channel = String(raw ?? '').trim();
    if (!allowed.has(channel)) continue;
    seen.add(channel as NotificationCampaignChannel);
  }
  if (seen.size === 0) return ['push'];
  return NOTIFICATION_CAMPAIGN_CHANNELS.filter((channel) => seen.has(channel));
}

export function campaignWantsChannel(
  channels: readonly NotificationCampaignChannel[],
  channel: NotificationCampaignChannel,
): boolean {
  return channels.includes(channel);
}

/** Title + body for one locale, ready for the branded notification email. */
export function campaignEmailCopy(
  copy: NotificationCampaignCopyByLocale | undefined,
  locale: UserLocale,
): { subject: string; lines: readonly string[]; text: string } | null {
  const resolved = resolveCampaignCopy(copy, locale);
  if (!resolved) return null;
  return {
    subject: resolved.title,
    lines: [resolved.body],
    text: `${resolved.title}\n\n${resolved.body}`,
  };
}
