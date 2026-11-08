import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { REQUEST_ID_HEADER, normalizeRequestId } from '@gogocash/contracts';
import type { NextFunction, Request, Response } from 'express';

/**
 * The correlation id (#5710 E2): every API answer carries `x-request-id`,
 * and the log lines for that request carry the same id, so a problem an
 * admin reports ("Ref: <id>") can be matched to the server's log.
 *
 * - A UUID the caller sent is reused (the admin proxy passes one through);
 *   anything else is dropped and a new random UUID is made
 *   (`normalizeRequestId` in `@gogocash/contracts`). So the id never carries
 *   a line break, markup or free text into a log line, and is never a name,
 *   an email address or a phone number.
 * - `SanitisedExceptionFilter` writes it on its error and warn lines
 *   (`request_id=<id>`), and the PostHog log export adds it as the
 *   `request_id` attribute of every line written while the request's work
 *   runs (`currentRequestId`).
 *
 * Wiring (main.ts): `assignRequestId` before any other middleware, so a
 * body-parser refusal, a static file and an unknown route carry the id too.
 * The context it opens reaches the guards, the handler and the filter, a
 * JSON body that arrives in parts after the request began included
 * (request-id.spec.ts pins both).
 */

const REQUEST_ID_KEY = Symbol('gogocash.requestId');

type WithRequestId = { [REQUEST_ID_KEY]?: string };

const requestContext = new AsyncLocalStorage<string>();

/** The id `assignRequestId` gave this request, or undefined when it never ran. */
export function requestIdOf(req: unknown): string | undefined {
  if (typeof req !== 'object' || req === null) return undefined;
  const id = (req as WithRequestId)[REQUEST_ID_KEY];
  return typeof id === 'string' ? id : undefined;
}

/** The id of the request whose work is running now; undefined outside one. */
export function currentRequestId(): string | undefined {
  return requestContext.getStore();
}

/** Reuse a UUID the caller sent once (a header sent twice is a list), else a new one. */
function idFor(req: Request): string {
  const sent = req.headers[REQUEST_ID_HEADER];
  return (
    normalizeRequestId(typeof sent === 'string' ? sent : undefined) ??
    randomUUID()
  );
}

/** First middleware: the id on the request, on the answer, and around what runs next. */
export function assignRequestId(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const id = idFor(req);
  (req as WithRequestId)[REQUEST_ID_KEY] = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  requestContext.run(id, next);
}
