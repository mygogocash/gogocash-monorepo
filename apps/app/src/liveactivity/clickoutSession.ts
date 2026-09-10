import { deepLinkRoutes } from "@mobile/config/mobileAppConfig";
import type { Locale } from "@mobile/i18n/locales";
import { translateCopy } from "@mobile/i18n/messages";

import {
  LIVE_ACTIVITY_ACTIVE_BODY,
  LIVE_ACTIVITY_ACTIVE_HEADLINE,
  LIVE_ACTIVITY_DAY_MANY,
  LIVE_ACTIVITY_DAY_ONE,
  LIVE_ACTIVITY_DONE_BODY,
  LIVE_ACTIVITY_DONE_HEADLINE,
  LIVE_ACTIVITY_RATE,
  LIVE_ACTIVITY_STEP_CONFIRM,
  LIVE_ACTIVITY_STEP_PURCHASE,
  LIVE_ACTIVITY_STEP_TRACKING,
} from "./clickoutLiveActivityCopy";

/**
 * Pure decision core for the iOS click-out Live Activity.
 *
 * Deliberately free of React Native, Expo and ActivityKit imports so every
 * branch is assertable in the node vitest project. The native leaf that calls
 * ActivityKit lives behind the loader bridge; this module only decides WHETHER
 * to show a card and WHAT it should say.
 */

/** Matches the `openMethod` recorded by `trackAffiliateLinkOpened`. */
export type ClickoutOpenMethod =
  | "inapp_browser"
  | "external"
  | "app_deeplink"
  | "web_same_tab";

export type ClickoutLiveActivityInput = {
  readonly brandId: string;
  readonly brandName: string;
  readonly openMethod: ClickoutOpenMethod;
  readonly locale: Locale;
  readonly platformOS: string;
  readonly enabled: boolean;
  /** Offer tracking window in days. Defaults mirror the API's 30/30. */
  readonly trackingDays?: number;
  readonly confirmDays?: number;
  /** Pre-formatted rate, e.g. "5%" or "up to 12.5%". Optional. */
  readonly cashbackRate?: string;
};

/**
 * The content state handed to ActivityKit.
 *
 * EVERY FIELD IS A FINISHED STRING. The widget runtime drops module scope and
 * cannot translate, so nothing here may be a key, a token or a number the
 * widget would have to format.
 *
 * There is deliberately NO timestamp field. A time value in the content state
 * is all a future author would need to render a countdown, and a countdown is
 * exactly the misread this design exists to prevent — it would imply cashback
 * expires with the card. A test asserts the absence.
 */
export type ClickoutLiveActivityProps = {
  readonly merchantName: string;
  readonly headline: string;
  readonly body: string;
  readonly rateLabel: string;
  readonly stepPurchase: string;
  readonly stepTracking: string;
  readonly stepConfirm: string;
};

/** Mirrors DEFAULT_TRACKING_DAYS / DEFAULT_CONFIRM_DAYS in the API. */
export const DEFAULT_TRACKING_DAYS = 30;
export const DEFAULT_CONFIRM_DAYS = 30;

/**
 * Only a real hand-off to another app earns a card.
 *
 * `web_same_tab` navigates the current document away, so there is no iOS app to
 * come back to; `inapp_browser` and `app_deeplink` keep the customer inside our
 * own UI, where a Lock Screen card would be noise.
 */
const CARD_WORTHY_OPEN_METHODS: ReadonlySet<ClickoutOpenMethod> = new Set([
  "external",
]);

/** `gogocash://shop/<id>` — the tap target, built from the shared route table. */
export function clickoutDeepLinkUrl(brandId: string): string {
  return deepLinkRoutes.shopDetail.replace(":id", encodeURIComponent(brandId));
}

function dayPhrase(days: number, locale: Locale): string {
  return days === 1
    ? translateCopy(LIVE_ACTIVITY_DAY_ONE, locale)
    : translateCopy(LIVE_ACTIVITY_DAY_MANY, locale, { n: days });
}

function positiveDays(value: number | undefined, fallback: number): number {
  return Number.isInteger(value) && (value as number) > 0
    ? (value as number)
    : fallback;
}

/**
 * Build the card content, or `null` when no card should exist.
 *
 * Fail-closed on every axis: flag off, wrong platform, non-hand-off open
 * method, or a blank brand all yield `null`. The caller starts an activity if
 * and only if this returns props, so there is one place to reason about it.
 */
export function buildClickoutLiveActivityProps(
  input: ClickoutLiveActivityInput,
  state: "active" | "done" = "active",
): ClickoutLiveActivityProps | null {
  if (!input.enabled) return null;
  if (input.platformOS !== "ios") return null;
  if (!CARD_WORTHY_OPEN_METHODS.has(input.openMethod)) return null;

  const brandId = input.brandId.trim();
  const merchantName = input.brandName.trim();
  if (!brandId || !merchantName) return null;

  const { locale } = input;
  const trackingDays = positiveDays(input.trackingDays, DEFAULT_TRACKING_DAYS);
  const window = dayPhrase(trackingDays, locale);

  const headline = translateCopy(
    state === "done"
      ? LIVE_ACTIVITY_DONE_HEADLINE
      : LIVE_ACTIVITY_ACTIVE_HEADLINE,
    locale,
  );
  const body = translateCopy(
    state === "done" ? LIVE_ACTIVITY_DONE_BODY : LIVE_ACTIVITY_ACTIVE_BODY,
    locale,
    { window },
  );

  const rate = input.cashbackRate?.trim();

  return {
    merchantName,
    headline,
    body,
    rateLabel: rate ? translateCopy(LIVE_ACTIVITY_RATE, locale, { rate }) : "",
    stepPurchase: translateCopy(LIVE_ACTIVITY_STEP_PURCHASE, locale),
    stepTracking: translateCopy(LIVE_ACTIVITY_STEP_TRACKING, locale),
    stepConfirm: translateCopy(LIVE_ACTIVITY_STEP_CONFIRM, locale),
  };
}
