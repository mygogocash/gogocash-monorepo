import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable, of } from 'rxjs';

import { readInboundHoldMode } from './config';
import { createInboundHold, type InboundHold } from './hold';
import { readHoldKeyFile } from './key-file';
import { isHoldListedRoute } from './routes';
import { memoryHoldStore, type InboundHoldStore } from './store';

/**
 * Global interceptor for the inbound hold (#3011 X5). Inert unless
 * `INBOUND_HOLD_ENABLED=1`. When on, hold-listed routes store the request
 * byte-exact and answer 200 without calling the handler.
 *
 * The default store is in-memory so a mis-set switch on a single replica
 * cannot write provider payloads to Mongo without an explicit store inject.
 * Production drain rehearsals pass a durable store. The key is read from
 * `INBOUND_HOLD_KEY_FILE` only when the hold is on.
 */
@Injectable()
export class InboundHoldInterceptor implements NestInterceptor {
  private readonly hold: InboundHold;

  constructor(
    private readonly store: InboundHoldStore = memoryHoldStore(),
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {
    const mode = readInboundHoldMode(this.env);
    const key = mode.enabled
      ? readHoldKeyFile(this.env.INBOUND_HOLD_KEY_FILE)
      : null;
    this.hold = createInboundHold({
      enabled: mode.enabled,
      key,
      store: this.store,
    });
  }

  /** The hold instance for the canary, drain CLI, and monitor inputs. */
  getHold(): InboundHold {
    return this.hold;
  }

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const mode = readInboundHoldMode(this.env);
    if (!mode.enabled) return next.handle();

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();
    const method = (req.method ?? 'GET').toUpperCase();
    const path = normalizeExpressPath(req);
    if (!isHoldListedRoute(method, path)) return next.handle();

    const rawBody = captureRawBytes(req);
    const result = await this.hold.capture({ method, path, rawBody });
    if (!result.held) return next.handle();

    res.status(result.status);
    // Involve and other postback providers expect a plain OK body.
    return of('OK');
  }
}

function normalizeExpressPath(req: Request): string {
  const base = typeof req.baseUrl === 'string' ? req.baseUrl : '';
  const path = typeof req.path === 'string' ? req.path : '';
  const joined = `${base}${path}` || '/';
  if (joined.length > 1 && joined.endsWith('/')) return joined.slice(0, -1);
  return joined.startsWith('/') ? joined : `/${joined}`;
}

/**
 * Prefer the raw body buffer when a webhook middleware left it; otherwise
 * serialize the query (GET postbacks) or JSON body. The bytes are what the
 * drain replays — they must be stable for a given request.
 */
function captureRawBytes(req: Request): Uint8Array {
  const raw = (req as Request & { rawBody?: unknown }).rawBody;
  if (Buffer.isBuffer(raw)) return new Uint8Array(raw);
  if (raw instanceof Uint8Array) return raw;
  if (typeof raw === 'string') return Buffer.from(raw, 'utf8');

  if (req.method === 'GET' || req.method === 'HEAD') {
    const url = req.originalUrl ?? req.url ?? '';
    const q = url.indexOf('?');
    return Buffer.from(q >= 0 ? url.slice(q + 1) : '', 'utf8');
  }
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (Buffer.isBuffer(req.body)) return new Uint8Array(req.body);
  if (req.body === undefined || req.body === null) return new Uint8Array();
  return Buffer.from(JSON.stringify(req.body), 'utf8');
}
