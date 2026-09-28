import * as Application from "expo-application";
import Constants from "expo-constants";
import { Platform } from "react-native";

import { getRegisteredAnalyticsAdapter } from "@mobile/analytics/adapters";
import { resolveAnalyticsEnv } from "@mobile/analytics/bus";
import { getMobileEnv } from "@mobile/config/env";
import {
  decideExceptionEmit,
  exceptionIdentityKey,
} from "./exceptionTelemetryBudget";
import { silenceVerboseConsoleInProduction } from "./productionConsole";
import {
  getDefaultRejectionTrackingOptions,
  type RejectionTrackingOptions,
} from "./rejectionTrackingDefaults";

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
    appEnv: env.appEnv,
  };
}

export function initObservability() {
  silenceVerboseConsoleInProduction();
  installGlobalErrorReporter();
  installUnhandledRejectionReporter();
}

type GlobalErrorHandler = (error: unknown, isFatal?: boolean) => void;

type ErrorUtilsLike = {
  getGlobalHandler?: () => GlobalErrorHandler | null | undefined;
  setGlobalHandler?: (handler: GlobalErrorHandler) => void;
};

let globalErrorReporterInstalled = false;

/**
 * Reports uncaught JavaScript errors from the React Native global handler
 * through `captureHandledException`, so they get the same redaction, damping
 * and consent gate as handled failures: nothing is captured until analytics
 * consent registers the PostHog adapter. The previous handler always runs
 * afterwards with the original arguments, so React Native's own fatal handling
 * and any other reporter in the chain are unchanged. Web has no `ErrorUtils`,
 * so this does nothing there.
 *
 * A fatal error is queued rather than flushed: the app can terminate before
 * PostHog delivers it.
 */
function installGlobalErrorReporter(): void {
  if (globalErrorReporterInstalled) {
    return;
  }
  const errorUtils = (globalThis as { ErrorUtils?: ErrorUtilsLike })
    .ErrorUtils;
  if (
    typeof errorUtils?.getGlobalHandler !== "function" ||
    typeof errorUtils.setGlobalHandler !== "function"
  ) {
    return;
  }

  const previous = errorUtils.getGlobalHandler();
  let reporting = false;
  errorUtils.setGlobalHandler((error, isFatal) => {
    // An error raised while reporting is passed on but not reported again.
    if (!reporting) {
      reporting = true;
      try {
        captureHandledException(error, {
          surface: "global_error_handler",
          is_fatal: isFatal === true,
        });
      } catch {
        // Reporting must never stop the previous handler from running.
      } finally {
        reporting = false;
      }
    }
    if (isFatal === true) {
      flushExceptionTelemetry();
    }
    previous?.(error, isFatal);
  });
  globalErrorReporterInstalled = true;
}

/**
 * Starts a send of the PostHog SDK queue without waiting for it. Never throws,
 * and a rejected flush is swallowed so it cannot surface as an unhandled
 * rejection. Without analytics consent there is no adapter and nothing to send.
 */
function flushExceptionTelemetry(): void {
  try {
    const pending = getRegisteredAnalyticsAdapter("PH")?.flush?.();
    if (
      pending &&
      typeof (pending as { catch?: unknown }).catch === "function"
    ) {
      (pending as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    // A failed flush must never block or break the fatal path.
  }
}

type HermesInternalLike = {
  hasPromise?: () => boolean;
  enablePromiseRejectionTracker?: (options: RejectionTrackingOptions) => void;
};

let unhandledRejectionReporterInstalled = false;

/**
 * Reports unhandled promise rejections through `captureHandledException` with
 * `surface: "unhandled_rejection"`, under the same redaction, damping and
 * consent gate as every other exception.
 *
 * React Native on Hermes tracks rejections only in development, where it shows
 * a LogBox warning. Enabling a Hermes tracker replaces the current one, so this
 * tracker calls React Native's own options afterwards to keep that warning;
 * release builds have none and only report. `allRejections` is set because
 * Hermes otherwise tracks only ReferenceError, TypeError and RangeError.
 *
 * Web has no `HermesInternal`, so this does nothing there. It deliberately
 * does not listen for `unhandledrejection`: posthog-js can autocapture
 * exceptions from project settings, which would report them twice.
 */
function installUnhandledRejectionReporter(): void {
  if (unhandledRejectionReporterInstalled) {
    return;
  }
  const hermes = (globalThis as { HermesInternal?: HermesInternalLike })
    .HermesInternal;
  if (
    typeof hermes?.enablePromiseRejectionTracker !== "function" ||
    hermes.hasPromise?.() === false
  ) {
    return;
  }

  const defaults = getDefaultRejectionTrackingOptions();
  try {
    hermes.enablePromiseRejectionTracker({
      allRejections: true,
      onUnhandled: (id, rejection) => {
        try {
          captureHandledException(rejection, {
            surface: "unhandled_rejection",
          });
        } catch {
          // Reporting must never stop React Native's own warning.
        }
        defaults?.onUnhandled?.(id, rejection);
      },
      onHandled: (id) => {
        defaults?.onHandled?.(id);
      },
    });
    unhandledRejectionReporterInstalled = true;
  } catch {
    // An unavailable tracker leaves React Native's default in place.
  }
}

/**
 * Sign-out hook for exception telemetry identity. PostHog, the only exception
 * sink, carries the member identity through the analytics bus, and
 * `AnalyticsIdentityBridge` resets it when the session ends. No other sink
 * holds a member identity, so there is nothing further to clear here; logout
 * keeps calling this so any future sink resets at the same point.
 */
export function resetObservabilityIdentity(): void {}

/** Log a handled failure for diagnostics while showing canonical user copy. */
export function captureHandledException(
  error: unknown,
  context?: Record<string, unknown>,
): void {
  emitExceptionTelemetry(
    error instanceof Error ? error : new Error(String(error)),
    context,
  );
}

/**
 * PostHog Error Tracking via the PH adapter's SDK captureException. PostHog is
 * the only exception sink, for handled failures and API stacks alike.
 */
function emitExceptionTelemetry(
  rawError: Error,
  context?: Record<string, unknown>,
): void {
  try {
    // PostHog serializes the message, stack and cause as they are, so they are
    // masked before capture just like the forwarded context below.
    const error = redactTelemetryError(rawError);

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

    // Damping. A suppressed duplicate is not sent anywhere: it is counted only
    // by the budget and rides the next emit for the same key as
    // `suppressed_count`, the same contract `api_request_failed` already uses.
    // The first occurrence of every key always emits, so no failure goes dark;
    // after the per-key session cap, later duplicates are dropped unreported.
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
    // null on every event and per-reason grouping never reached PostHog. It is
    // redacted first so the zero-secret-leak contract holds; the derived fields
    // below still win on key collision.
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
    });
  } catch {
    // Telemetry must never break the caller's error handling.
  }
}

/**
 * Masks secrets and personal data in a telemetry payload before it leaves the
 * device: sensitive keys (in any casing or separator style) become
 * `[Filtered]`, and free-text strings lose bearer tokens, token query
 * parameters, email addresses, Thai phone numbers and digit runs of 10 or more.
 * Arrays and nested objects are walked recursively.
 */
export function redactTelemetryValue(value: unknown, key = ""): unknown {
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
    return redactTelemetryString(value);
  }

  return value;
}

/** Cause chains deeper than this are dropped rather than walked. */
const MAX_REDACTED_CAUSE_DEPTH = 3;

/**
 * Masks an error's message, stack and cause chain with the same free-text
 * rules as `redactTelemetryValue`. Returns the error itself when there is
 * nothing to mask, and otherwise a copy with the same name, so the caller's
 * error is never modified.
 */
function redactTelemetryError(error: Error, depth = 0): Error {
  const message = redactTelemetryString(String(error.message));
  const stack =
    typeof error.stack === "string"
      ? redactTelemetryString(error.stack)
      : error.stack;
  const cause =
    error.cause === undefined || depth >= MAX_REDACTED_CAUSE_DEPTH
      ? undefined
      : error.cause instanceof Error
        ? redactTelemetryError(error.cause, depth + 1)
        : redactTelemetryValue(error.cause);

  if (
    message === error.message &&
    stack === error.stack &&
    cause === error.cause
  ) {
    return error;
  }

  const redacted = new Error(message);
  redacted.name = error.name;
  redacted.stack = stack;
  if (cause !== undefined) {
    redacted.cause = cause;
  }
  return redacted;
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
