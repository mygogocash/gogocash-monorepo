import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";
import * as Sentry from "@sentry/react-native";

import { isUserCancelledAuthError } from "@mobile/auth/authSendErrorKind";
import { getRegisteredAnalyticsAdapter } from "@mobile/analytics/adapters";
import { resolveAnalyticsEnv } from "@mobile/analytics/bus";
import { getMobileEnv } from "@mobile/config/env";
import {
  decideExceptionEmit,
  exceptionIdentityKey,
} from "./exceptionTelemetryBudget";
import { silenceVerboseConsoleInProduction } from "./productionConsole";

let sentryStarted = false;

/**
 * Matched as substrings of the key with case and separators removed, so
 * `bankAccount`, `bank_account` and `BANK-ACCOUNT` all hit `bankaccount`.
 * Entries must therefore be lowercase with no separators.
 */
const sensitiveTelemetryKeys = [
  "accesstoken",
  "accountnumber",
  "authorization",
  "bankaccount",
  "callbackurl",
  "citizenid",
  "email",
  "mobile",
  "nationalid",
  "password",
  "phone",
  "promptpay",
  "secret",
  "token",
  "wallet",
];

/** Sentry's own identifier fields; never masked as if they were numbers. */
const telemetryIdentifierKeys = new Set([
  "dist",
  "event_id",
  "parent_span_id",
  "profile_id",
  "replay_id",
  "sentry_event_id",
  "span_id",
  "trace_id",
]);

// Thai phone numbers: +66 or a leading 0, grouped with optional spaces or
// hyphens (081-234-5678, 08-1234-5678, 02-123-4567, +66 81 234 5678).
const THAI_PHONE_NUMBER =
  /(^|[^A-Za-z0-9])(?:\+66[ -]?\d{1,2}|0\d{1,2})[ -]?\d{3,4}[ -]?\d{4}(?![A-Za-z0-9])/g;
// A standalone number, optionally hyphen-grouped (123-4-56789-0). Masked when
// it has 10 or more digits: account, card, national ID and phone numbers.
const DIGIT_GROUP = /(^|[^A-Za-z0-9])(\d+(?:-\d+)*)(?![A-Za-z0-9])/g;
const MIN_MASKED_DIGITS = 10;

export function getObservabilityConfig() {
  const env = getMobileEnv();

  return {
    posthogHost: env.posthogHost,
    posthogKey: env.posthogKey,
    gaMeasurementId: env.gaMeasurementId,
    sentryDsn: env.sentryDsn,
    appEnv: env.appEnv,
  };
}

export function initObservability() {
  // Before Sentry wraps the console, so its breadcrumbs behave as before.
  silenceVerboseConsoleInProduction();
  const env = getObservabilityConfig();

  if (!sentryStarted && env.sentryDsn) {
    const nativeVersion =
      Application.nativeApplicationVersion ||
      Constants.expoConfig?.version ||
      "unknown";
    const nativeBuild = Application.nativeBuildVersion || undefined;
    Sentry.init({
      beforeSend: redactTelemetryEvent,
      dsn: env.sentryDsn,
      environment: env.appEnv,
      release: `${Application.applicationId || "co.gogocash.app"}@${nativeVersion}`,
      ...(nativeBuild ? { dist: nativeBuild } : {}),
      sendDefaultPii: false,
    });
    sentryStarted = true;
  }
}

export function resetObservabilityIdentity() {
  Sentry.setUser(null);
}

/** Log a handled failure for diagnostics while showing canonical user copy. */
export function captureHandledException(
  error: unknown,
  context?: Record<string, unknown>,
): void {
  if (error instanceof Error) {
    const sentryEventId = Sentry.captureException(error, { extra: context });
    emitExceptionTelemetry(error, sentryEventId, context);
    return;
  }

  const sentryEventId = Sentry.captureMessage(String(error), {
    extra: context,
    level: "error",
  });
  emitExceptionTelemetry(new Error(String(error)), sentryEventId, context);
}

/**
 * PostHog Error Tracking via the PH adapter's SDK captureException.
 * Sentry remains authoritative for native crashes / API stacks.
 */
function emitExceptionTelemetry(
  error: Error,
  sentryEventId: string | undefined,
  context?: Record<string, unknown>,
): void {
  // A member closing the sign-in popup is a user action, not a defect. Skip
  // the PostHog Error Tracking emit only; the Sentry capture in
  // captureHandledException already ran and stays authoritative.
  if (isUserCancelledAuthError(error)) {
    return;
  }

  try {
    const routeGroup =
      typeof context?.route_group === "string"
        ? context.route_group
        : typeof context?.page_type === "string"
          ? context.page_type
          : typeof context?.pageType === "string"
            ? context.pageType
            : typeof context?.surface === "string"
              ? context.surface
              : undefined;

    const release =
      Application.nativeApplicationVersion ||
      Constants.expoConfig?.version ||
      "1.0.0";
    const platform =
      Platform.OS === "web" ? "web" : Platform.OS === "ios" ? "ios" : "android";

    // PostHog-only damping. Sentry already captured this occurrence above and
    // keeps every one of them, so a suppressed duplicate stays reconstructable
    // there via `sentry_event_id` — nothing goes dark. Suppressed duplicates
    // ride the next emit for the same key as `suppressed_count`, the same
    // contract `api_request_failed` already uses.
    const budget = decideExceptionEmit({
      key: exceptionIdentityKey(error, context, routeGroup),
    });
    if (!budget.emit) {
      return;
    }

    // Forward the caller's context so the PH Error Tracking side actually has
    // the properties the call sites attach (e.g. affiliate mint fallback's
    // status/offerId/merchantId and its $exception_fingerprint grouping key).
    // Previously only the fixed allow-list below was forwarded, so `status` was
    // null on every event and per-reason grouping never reached PostHog. Redact
    // it the same way the Sentry path does so the zero-secret-leak contract
    // holds; the derived fields below still win on key collision.
    const forwardedContext =
      context && typeof context === "object"
        ? (redactTelemetryValue(context) as Record<string, unknown>)
        : undefined;

    const phAdapter = getRegisteredAnalyticsAdapter("PH");
    phAdapter?.captureException?.(error, {
      ...forwardedContext,
      // #1397 — the SDK captureException path bypasses the bus, so `env` and
      // `app_version` (GlobalSuperProperties) were never stamped and the
      // release-quality insights filtering/breaking down on them matched
      // nothing. `env` reuses the bus's own derivation (host evidence wins over
      // EXPO_PUBLIC_APP_ENV); `app_version` reuses `release` above, which is
      // the same expression as the bus's appVersion — kept local because
      // getGlobalSuperProperties() would create an analytics session as a side
      // effect.
      env: resolveAnalyticsEnv(),
      app_version: release,
      release,
      platform,
      severity: "error",
      ...(routeGroup ? { route_group: routeGroup } : {}),
      ...(budget.suppressedCount > 0
        ? { suppressed_count: budget.suppressedCount }
        : {}),
      ...(typeof sentryEventId === "string" && sentryEventId.length > 0
        ? { sentry_event_id: sentryEventId }
        : {}),
    });
  } catch {
    // Telemetry must never break the Sentry path.
  }
}

export function redactTelemetryEvent(
  event: Sentry.ErrorEvent,
): Sentry.ErrorEvent {
  return redactTelemetryValue(event) as Sentry.ErrorEvent;
}

function redactTelemetryValue(value: unknown, key = ""): unknown {
  if (isSensitiveTelemetryKey(key)) {
    return "[Filtered]";
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactTelemetryValue(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redactTelemetryValue(entryValue, entryKey),
      ]),
    );
  }

  if (typeof value === "string") {
    if (telemetryIdentifierKeys.has(key) && /^[0-9a-f-]+$/i.test(value)) {
      return value;
    }
    return redactTelemetryString(value);
  }

  return value;
}

function isSensitiveTelemetryKey(key: string): boolean {
  const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, "");

  return sensitiveTelemetryKeys.some((sensitiveKey) =>
    normalizedKey.includes(sensitiveKey),
  );
}

function redactTelemetryString(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [Filtered]")
    .replace(
      /\b(?:access_token|token)=[^&\s]+/gi,
      (match) => `${match.split("=")[0]}=[Filtered]`,
    )
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[Filtered]")
    .replace(THAI_PHONE_NUMBER, (_match, lead: string) => `${lead}[Filtered]`)
    .replace(DIGIT_GROUP, (match, lead: string, digits: string) =>
      digits.replace(/-/g, "").length >= MIN_MASKED_DIGITS
        ? `${lead}[Filtered]`
        : match,
    );
}
