/**
 * The maintenance refusal: what the API, and the edge rule in front of it,
 * answer while a maintenance window refuses writes (#3040 server, #3041 app).
 *
 * The app side ships first. An installed app only learns this contract through
 * an OTA update, and OTA adoption takes weeks, so the code and the statuses are
 * fixed here before anything emits them.
 *
 * The code is SCREAMING_SNAKE on purpose. The customer app keeps a body `code`
 * only when it matches `/^[A-Z][A-Z0-9_]{0,63}$/`, and the API's
 * SanitisedExceptionFilter drops any code it does not allowlist, so a lowercase
 * `maintenance` would never reach a screen.
 */
export const MAINTENANCE_ERROR_CODE = "MAINTENANCE";

/** Status of a refused write. The response also carries `Retry-After`. */
export const MAINTENANCE_HTTP_STATUS = 503;

/**
 * Status of a refused mint or click-out: `POST /affiliate/tracking-link`,
 * `POST /affiliate/tracking-link/status`, `POST /involve/xtra-click` and
 * `POST /involve/manual-click`.
 *
 * Never 503. Installed apps that predate this contract read a mint 503 as the
 * permanent `provider_started` reservation fence and send the member home with
 * a "not offering cashback" toast. A 504 lands in their retryable `provider`
 * bucket instead.
 */
export const MAINTENANCE_CLICKOUT_HTTP_STATUS = 504;

/** Largest `retry_after_seconds` the body carries; the app clamps to it too. */
export const MAINTENANCE_RETRY_AFTER_MAX_SECONDS = 3600;

/** The JSON body of a maintenance refusal, after SanitisedExceptionFilter. */
export type MaintenanceErrorBody = {
  statusCode:
    typeof MAINTENANCE_HTTP_STATUS | typeof MAINTENANCE_CLICKOUT_HTTP_STATUS;
  /** Fixed English. Clients show their own translated copy, never this. */
  message: string;
  code: typeof MAINTENANCE_ERROR_CODE;
  /** 1 to MAINTENANCE_RETRY_AFTER_MAX_SECONDS; equal to `Retry-After`. */
  retry_after_seconds: number;
  timestamp: string;
  path: string;
};

/**
 * Whether a failed response is a maintenance refusal.
 *
 * Any 5xx carrying the code counts, not only the two documented statuses, so a
 * client stays correct whichever 5xx the edge rule ends up emitting. The code
 * alone is not enough: outside 5xx it is not this contract.
 */
export function isMaintenanceRefusal(status: number, code: unknown): boolean {
  return (
    Number.isInteger(status) &&
    status >= 500 &&
    status <= 599 &&
    code === MAINTENANCE_ERROR_CODE
  );
}
