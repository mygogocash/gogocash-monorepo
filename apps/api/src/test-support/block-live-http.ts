import http from 'node:http';
import type { ClientRequest, RequestOptions } from 'node:http';
import https from 'node:https';
import net from 'node:net';

function isLoopbackHost(host: string | undefined): boolean {
  if (!host) return false;
  const name = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function requestHost(input: unknown, options: unknown): string {
  if (typeof input === 'string') {
    try {
      return new URL(input).host;
    } catch {
      return input;
    }
  }
  if (input instanceof URL) return input.host;
  const record =
    input && typeof input === 'object'
      ? (input as RequestOptions & { href?: string })
      : undefined;
  const fromOptions =
    options && typeof options === 'object'
      ? (options as RequestOptions).hostname || (options as RequestOptions).host
      : undefined;
  return (
    record?.hostname ||
    record?.host ||
    (typeof record?.href === 'string' ? new URL(record.href).host : '') ||
    fromOptions ||
    ''
  );
}

function requestLabel(input: unknown, options: unknown): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  const record = (input ?? {}) as RequestOptions & { href?: string };
  const protocol = record.protocol ?? 'https:';
  const host = requestHost(input, options) || 'unknown';
  const path = record.path ?? '/';
  return `${protocol}//${host}${path}`;
}

/**
 * Count and refuse any HTTP that is not loopback. Mongo stays on
 * `127.0.0.1`. A hop probe that forgets its mock increments `targets` and
 * never opens a socket. The caller owns `targets`.
 */
export function blockLiveHttp(targets: string[]): () => void {
  const originalHttp = http.request;
  const originalHttps = https.request;
  const originalFetch = globalThis.fetch;
  const wrap = (protocol: 'http' | 'https', original: typeof http.request) =>
    function blockedRequest(
      this: unknown,
      input: string | URL | RequestOptions,
      options?: RequestOptions | ((res: http.IncomingMessage) => void),
      callback?: (res: http.IncomingMessage) => void,
    ): ClientRequest {
      const host = requestHost(input, options);
      if (isLoopbackHost(host)) {
        return original.apply(this, [input, options, callback] as never);
      }
      const label = requestLabel(input, options);
      targets.push(`${protocol} ${label}`);
      const Agent = protocol === 'https' ? https.Agent : http.Agent;
      const agent = new Agent();
      agent.createConnection = ((_opts, cb) => {
        const error = Object.assign(new Error(`live HTTP blocked: ${label}`), {
          code: 'ENETUNREACH',
        });
        const socket = new net.Socket();
        if (typeof cb === 'function') {
          process.nextTick(() => cb(error, socket));
        }
        return socket;
      }) as typeof agent.createConnection;
      if (typeof input === 'string' || input instanceof URL) {
        const opts = {
          ...(typeof options === 'object' && options ? options : {}),
          agent,
        };
        const cb = typeof options === 'function' ? options : callback;
        return original.call(this, input, opts, cb);
      }
      return original.call(
        this,
        { ...input, agent },
        typeof options === 'function' ? options : callback,
      );
    };
  http.request = wrap('http', originalHttp) as typeof http.request;
  https.request = wrap('https', originalHttps) as typeof https.request;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    let host = '';
    try {
      host = new URL(url).host;
    } catch {
      host = url;
    }
    if (!isLoopbackHost(host)) {
      targets.push(`fetch ${url}`);
      throw new Error(`live HTTP blocked: ${url}`);
    }
    return originalFetch(input, init);
  }) as typeof fetch;
  return () => {
    http.request = originalHttp;
    https.request = originalHttps;
    globalThis.fetch = originalFetch;
  };
}
