import { Injectable, Logger } from '@nestjs/common';
import { google, type playintegrity_v1 } from 'googleapis';

import { readPlayIntegrityServiceAccount } from './play-integrity-credentials';
import { playIntegrityDecodeTimeoutMs } from './play-integrity-mode';
import { PLAY_INTEGRITY_PACKAGE_NAME } from './play-integrity-verdict';

const PLAY_INTEGRITY_SCOPE = 'https://www.googleapis.com/auth/playintegrity';
const PLAY_INTEGRITY_API_HOST = 'playintegrity.googleapis.com';
const OAUTH_TOKEN_HOST = 'oauth2.googleapis.com';

export type PlayIntegrityDecodeFailure =
  /**
   * The decode call itself answered HTTP 400: Google refused the token, a
   * verdict about the token. A 400 from anywhere else is 'unavailable'.
   */
  | 'token_invalid'
  /** No usable service-account key on this service. */
  | 'unconfigured'
  /** Anything else — our credentials, quota, Google, the network, a timeout. */
  | 'unavailable';

export type PlayIntegrityDecodeResult =
  | { ok: true; payload: Record<string, unknown>; decodeMs: number }
  | { ok: false; failure: PlayIntegrityDecodeFailure; decodeMs?: number };

type ClientState =
  | { kind: 'ready'; client: playintegrity_v1.Playintegrity }
  | { kind: 'unconfigured' };

class DecodeDeadlineError extends Error {
  constructor() {
    super('decode deadline exceeded');
    this.name = 'DecodeDeadlineError';
  }
}

function httpStatusOf(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const candidate = error as {
    status?: unknown;
    response?: { status?: unknown };
    code?: unknown;
  };
  for (const value of [
    candidate.status,
    candidate.response?.status,
    candidate.code,
  ]) {
    if (typeof value === 'number' && Number.isInteger(value)) return value;
    if (typeof value === 'string' && /^\d{3}$/.test(value))
      return Number(value);
  }
  return undefined;
}

/**
 * Which request an HTTP error came from, as a fixed label for logs and for
 * deciding whether a 400 is about the token:
 *   - `decode_call`: the Play Integrity decode request (its host, or — when the
 *     error carries no URL — Google's API error body, `{ error: { status } }`);
 *   - `token_endpoint`: the OAuth access-token exchange that runs first. It
 *     answers 400 when our service-account key is refused, with a string
 *     `error` such as `invalid_grant`;
 *   - `unknown`: anything else.
 * Reads only the host and the shape of the body, never their text.
 */
type HttpErrorSource = 'decode_call' | 'token_endpoint' | 'unknown';

function requestHostOf(error: object): string | undefined {
  const { config, response } = error as {
    config?: { url?: unknown };
    response?: { config?: { url?: unknown } };
  };
  for (const url of [config?.url, response?.config?.url]) {
    if (url instanceof URL) return url.hostname;
    if (typeof url === 'string' && URL.canParse(url)) {
      return new URL(url).hostname;
    }
  }
  return undefined;
}

function httpErrorSourceOf(error: unknown): HttpErrorSource {
  if (!error || typeof error !== 'object') return 'unknown';
  const data = (error as { response?: { data?: unknown } }).response?.data;
  const body =
    data && typeof data === 'object'
      ? (data as { error?: unknown }).error
      : undefined;
  const host = requestHostOf(error);
  if (host === OAUTH_TOKEN_HOST || typeof body === 'string') {
    return 'token_endpoint';
  }
  if (host !== undefined) {
    return host === PLAY_INTEGRITY_API_HOST ? 'decode_call' : 'unknown';
  }
  const apiStatus =
    body && typeof body === 'object'
      ? (body as { status?: unknown }).status
      : undefined;
  return typeof apiStatus === 'string' ? 'decode_call' : 'unknown';
}

/** A class name or a system error code — never a message, which can quote input. */
function safeKind(error: unknown): string {
  if (!error || typeof error !== 'object') return typeof error;
  const { name, code } = error as { name?: unknown; code?: unknown };
  const label = (value: unknown) =>
    typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(value)
      ? value
      : undefined;
  return [label(name), label(code)].filter(Boolean).join('/') || 'unknown';
}

/**
 * Decodes a classic Play Integrity token on Google's servers.
 *
 * Its own injectable so the guard can be tested without Google, and so the
 * key handling lives in one place:
 *   - the Google client is built lazily on first use: a missing or broken key
 *     never stops the API from booting, and the route-inventory boot never
 *     touches it;
 *   - the key is validated before use and never echoed — only a fixed problem
 *     code is logged;
 *   - every call is bounded: googleapis sets no timeout on this POST and never
 *     retries it, and the access-token fetch before it is not covered by the
 *     request timeout, so the whole decode also runs against a deadline.
 *
 * Errors are never logged with their message or config: a GaxiosError carries
 * the request body (the token) and the bearer header.
 */
@Injectable()
export class PlayIntegrityDecoder {
  private readonly logger = new Logger(PlayIntegrityDecoder.name);
  private state: ClientState | null = null;

  isConfigured(): boolean {
    return readPlayIntegrityServiceAccount().ok;
  }

  async decode(integrityToken: string): Promise<PlayIntegrityDecodeResult> {
    const state = this.clientState();
    if (state.kind !== 'ready') return { ok: false, failure: 'unconfigured' };

    const timeoutMs = playIntegrityDecodeTimeoutMs();
    const startedAt = Date.now();
    try {
      const response = await this.withDeadline(
        state.client.v1.decodeIntegrityToken(
          {
            packageName: PLAY_INTEGRITY_PACKAGE_NAME,
            requestBody: { integrityToken },
          },
          { timeout: timeoutMs },
        ),
        timeoutMs,
      );
      const decodeMs = Date.now() - startedAt;
      const payload = response?.data?.tokenPayloadExternal;
      if (!payload || typeof payload !== 'object') {
        this.logger.warn('play-integrity decode returned no payload');
        return { ok: false, failure: 'unavailable', decodeMs };
      }
      return {
        ok: true,
        payload: payload as Record<string, unknown>,
        decodeMs,
      };
    } catch (error) {
      const decodeMs = Date.now() - startedAt;
      const status = httpStatusOf(error);
      const source = httpErrorSourceOf(error);
      this.logger.warn(
        `play-integrity decode failed status=${status ?? 'none'} source=${source} kind=${safeKind(error)} decode_ms=${decodeMs}`,
      );
      return {
        ok: false,
        // Only the decode call's own 400 judges the token. A 400 from the
        // token exchange, or of unknown origin, is an outage on our side.
        failure:
          status === 400 && source === 'decode_call'
            ? 'token_invalid'
            : 'unavailable',
        decodeMs,
      };
    }
  }

  private clientState(): ClientState {
    if (this.state) return this.state;
    const account = readPlayIntegrityServiceAccount();
    if (account.ok === false) {
      if (account.problem !== 'unset') {
        this.logger.error(
          `play-integrity decoder unconfigured problem=${account.problem}`,
        );
      }
      this.state = { kind: 'unconfigured' };
      return this.state;
    }
    const auth = new google.auth.GoogleAuth({
      credentials: account.credentials,
      scopes: [PLAY_INTEGRITY_SCOPE],
    });
    this.state = {
      kind: 'ready',
      client: google.playintegrity({ version: 'v1', auth }),
    };
    return this.state;
  }

  private withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new DecodeDeadlineError()), ms);
      timer.unref?.();
    });
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
  }
}
