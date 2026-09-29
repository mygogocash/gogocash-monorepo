import {
  BadGatewayException,
  HttpException,
  UnprocessableEntityException,
} from '@nestjs/common';

import type { AffiliateMintReservationFailureCode } from './schemas/affiliate-mint-reservation.schema';

/**
 * Pure classifiers for Involve provider / Mongo failures. Moved verbatim from
 * `InvolveService`; status sets, failure codes, messages and Retry-After bounds
 * are unchanged.
 */

export function sanitizedIndexErrorContext(error: unknown): string {
  const candidate =
    typeof error === 'object' && error !== null
      ? (error as { code?: unknown; codeName?: unknown; name?: unknown })
      : {};
  const name =
    typeof candidate.name === 'string' && candidate.name.trim()
      ? candidate.name.trim()
      : 'unknown';
  const code =
    typeof candidate.code === 'number' || typeof candidate.code === 'string'
      ? String(candidate.code)
      : 'unknown';
  const codeName =
    typeof candidate.codeName === 'string' && candidate.codeName.trim()
      ? candidate.codeName.trim()
      : 'unknown';
  return `name=${name} code=${code} codeName=${codeName}`;
}

export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

/**
 * Involve HTTP status from an axios-shaped failure.
 * Prefers the transport status; falls back to Involve's body `status_code`.
 */
export function providerHttpStatus(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const response = (
    error as {
      response?: { status?: unknown; data?: { status_code?: unknown } };
    }
  ).response;
  if (typeof response?.status === 'number' && response.status > 0) {
    return response.status;
  }
  if (
    typeof response?.data?.status_code === 'number' &&
    response.data.status_code > 0
  ) {
    return response.data.status_code;
  }
  return null;
}

/**
 * Definitive provider rejections where Involve could not have minted a link.
 *
 * Only response codes with an established no-mint meaning are reclaimable.
 * Ambiguous 4xx responses such as 408/409, timeouts, 5xx, and network drops
 * stay uncertain (`provider_started` fenced) because the provider may have
 * acted. Lazada CPS 422 "Program is not available in Involve Asia" is the
 * production recovery case for #1232.
 *
 * 429 belongs here for the same reason (#1243): the provider refused the
 * request at its cap BEFORE generating a deeplink, so no mint can have
 * occurred and reclaiming cannot double-spend the 1,000-unique/30-day
 * `/deeplink/generate` budget. Omitting it had two costs — the reservation
 * stayed `provider_started` forever, so every later Shop Now for that
 * user×offer hard-503'd (the stuck state 2b6bf6a6 fixed for the other
 * definitive 4xx codes), and the error left as a plain axios Error that the
 * global filter rendered as 500, so a provider cap reached error tracking as
 * `affiliate_mint_fallback:server_error` instead of a triageable
 * `:rate_limited:provider`. `providerRejectionFailureCode` and
 * `providerRejectionException` already had their 429 branches written; both
 * were unreachable purely because of this omission.
 */
export function isDefinitiveProviderRejection(error: unknown): boolean {
  const status = providerHttpStatus(error);
  return status === 400 || status === 404 || status === 422 || status === 429;
}

export function providerRejectionFailureCode(
  status: number,
): AffiliateMintReservationFailureCode {
  if (status === 422) return 'provider_program_unavailable';
  if (status === 404) return 'provider_offer_not_found';
  if (status === 429) return 'provider_rate_limited';
  return 'provider_rejected';
}

export function providerRejectionException(
  status: number,
  error: unknown,
): HttpException {
  const messageFromBody = (() => {
    if (typeof error !== 'object' || error === null) return undefined;
    const message = (error as { response?: { data?: { message?: unknown } } })
      .response?.data?.message;
    return typeof message === 'string' && message.trim()
      ? message.trim()
      : undefined;
  })();
  if (status === 422) {
    return new UnprocessableEntityException({
      message:
        messageFromBody ||
        'This cashback program is not available right now. Please try another shop.',
      code: 'PROVIDER_PROGRAM_UNAVAILABLE',
    });
  }
  if (status === 429) {
    return new HttpException(
      {
        message:
          'Cashback tracking is busy right now. Please try again in a moment.',
        code: 'PROVIDER_RATE_LIMITED',
      },
      429,
    );
  }
  return new BadGatewayException({
    message:
      messageFromBody ||
      "We couldn't start cashback tracking for this shop. Please try again later.",
    code: 'PROVIDER_REJECTED',
    upstreamStatusCode: status,
  });
}

export function parseRetryAfterMs(
  value: unknown,
  nowMs = Date.now(),
): number | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first === 'number' && Number.isFinite(first)) {
    return boundedRetryAfterMs(first * 1_000);
  }
  if (typeof first !== 'string' || !first.trim()) return undefined;
  const seconds = Number(first);
  if (Number.isFinite(seconds)) {
    return boundedRetryAfterMs(seconds * 1_000);
  }
  const at = Date.parse(first);
  return Number.isNaN(at)
    ? undefined
    : boundedRetryAfterMs(Math.max(0, at - nowMs));
}

function boundedRetryAfterMs(value: number): number {
  return Math.min(24 * 60 * 60 * 1_000, Math.max(1_000, Math.ceil(value)));
}
