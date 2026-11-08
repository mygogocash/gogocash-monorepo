import {
  ADMIN_V2_MEMBER_MERGE_BUSY_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PATH,
  ADMIN_V2_MEMBER_MERGE_RETRY_AFTER_SECONDS,
} from '@gogocash/contracts';
import { ServiceUnavailableException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  json,
  raw,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';

import {
  adminForwarderSecretProblem,
  presentsAdminForwarderSecret,
} from '../auth/admin-forwarder.guard';

type BodyParserRegistrar = Pick<
  NestExpressApplication,
  'useBodyParser' | 'use'
>;

/**
 * #5129: the JSON limit for `POST /admin/member-merges` only. The merge
 * contract (`packages/contracts/src/admin-v2-member-merge.ts`) allows four
 * pictures of up to 1 MiB each, sent as base64 in the JSON body. Base64 of
 * 1 MiB is 1,398,104 characters, so four are 5,592,416 bytes (5.33 MiB). The
 * other fields (two ids, a 500-character reason, a 128-character mergeId,
 * four 120-character file names) stay under 16 KB even if every character
 * were \u-escaped. 6 MiB leaves about 680 KB of room above that worst case
 * and matches the contract's own "under about 6 MB on the wire".
 *
 * The cost of a parse depends on the body's shape, not only its size: four
 * pictures parse in about 2 ms into about 5 MB of heap, but 6 MiB of `[{},..]`
 * holds about 128 MB and blocks the event loop for 110 to 200 ms. That is why
 * this limit is off until merging is switched on, applies only to the admin
 * server, and is capped at MEMBER_MERGE_MAX_CONCURRENT_PARSES at a time.
 */
export const MEMBER_MERGE_JSON_LIMIT_BYTES = 6 * 1024 * 1024;

/**
 * At most this many requests on the merge path may be read at the 6 MiB
 * limit at once, counted from the gate until both the parse and the response
 * have ended. Merges are rare Super Admin actions, so two is plenty; a third
 * is refused with 503 before any byte of its body is read.
 */
export const MEMBER_MERGE_MAX_CONCURRENT_PARSES = 2;

/**
 * #4336 slice B1 (#5139 review L2): the longest a slot is held, counted from
 * the gate, so it covers the body still arriving, the guards and the answer.
 * A held slot is freed at this limit and its connection closed, so a
 * connection that never lets its answer finish (a pipelined request behind
 * an unread one, a stalled client, a body trickled in) cannot hold a slot
 * for ever. A merge write may still be running when its connection is cut
 * (the driver's `withTransaction` retries a transient error for up to 120 s),
 * and it may still finish; the page keeps its `mergeId` after a network
 * error, and a retry gets the replay or the 503 "still running" (contract
 * rules 2 and 4).
 */
export const MEMBER_MERGE_PARSE_SLOT_LIMIT_MS = 60_000;

/** In-flight 6 MiB parses on the merge path, one counter per app. */
export interface MemberMergeParseSlots {
  readonly inFlight: number;
  readonly holdLimitMs: number;
  /** A release that frees the slot once, or null when every slot is taken. */
  tryAcquire(): (() => void) | null;
}

export function memberMergeParseSlots(
  max: number = MEMBER_MERGE_MAX_CONCURRENT_PARSES,
  holdLimitMs: number = MEMBER_MERGE_PARSE_SLOT_LIMIT_MS,
): MemberMergeParseSlots {
  let inFlight = 0;
  return {
    get inFlight() {
      return inFlight;
    },
    holdLimitMs,
    tryAcquire() {
      if (inFlight >= max) return null;
      inFlight += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        inFlight -= 1;
      };
    },
  };
}

/**
 * True only for the merge write, while merging is switched on, coming from
 * the admin server. Anything else keeps the 256 KB limit, which fails closed
 * (413) rather than open.
 *
 * - The exact path and method: the preview, a trailing slash, another case,
 *   other methods and every other route are not widened.
 * - The contract's switch (`ADMIN_V2_MEMBER_MERGE_SWITCH`, D9): only the
 *   literal `1` turns it on. Read on every request, so unsetting it stops
 *   the large parse as soon as the redeploy that drops the variable is live
 *   (an environment change takes effect only on the next deploy).
 * - Guards run after the body is parsed, so this check is what stops a caller
 *   on the open internet from making the API read and parse 6 MiB. The admin
 *   server sends `x-admin-forwarder` on every call it proxies, after checking
 *   only that the browser's admin cookie holds a token (not its expiry, its
 *   revocation or its role; the API's guards check those after the parse). A
 *   deployed API has the secret (admin sign-in already requires it). Without
 *   it, the larger limit applies only where the secret may be unset (local
 *   development, unit tests); a deployed API without it fails closed, like
 *   AdminForwarderGuard.
 */
export function memberMergeJsonLimitApplies(
  req: Pick<Request, 'method' | 'path' | 'headers'>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (req.method !== 'POST' || req.path !== ADMIN_V2_MEMBER_MERGE_PATH) {
    return false;
  }
  // The literal name, so audit/kill-switch-inventory.spec.ts sees the read.
  if (env.MEMBER_MERGE_ENABLED !== '1') return false;
  if (env.ADMIN_FORWARDER_SECRET?.trim()) {
    return presentsAdminForwarderSecret(req.headers, env);
  }
  return adminForwarderSecretProblem(env) === null;
}

export function memberMergeJsonParser(
  slots: MemberMergeParseSlots,
  // No rawBody here: nothing on this route verifies a signature, and keeping
  // a copy would double the memory each request holds.
  parse: RequestHandler = json({
    limit: MEMBER_MERGE_JSON_LIMIT_BYTES,
    inflate: false,
  }),
): RequestHandler {
  // Not "jsonParser": Nest's registerParserMiddleware looks for that name,
  // and it must keep finding the global parser below.
  return function memberMergeJsonParser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!memberMergeJsonLimitApplies(req)) {
      next();
      return;
    }
    const release = slots.tryAcquire();
    if (!release) {
      // Decided before any byte of the body is read. Node discards the unread
      // body after the answer; nothing is buffered or parsed.
      res.setHeader(
        'Retry-After',
        String(ADMIN_V2_MEMBER_MERGE_RETRY_AFTER_SECONDS),
      );
      next(new ServiceUnavailableException(ADMIN_V2_MEMBER_MERGE_BUSY_MESSAGE));
      return;
    }
    parseInSlot(release, slots.holdLimitMs, parse, req, res, next);
  };
}

/**
 * #4336 slice B1 (#5139 prerequisite 1; review L1 and L2 on #5139): how long
 * one acquired slot is held.
 *
 * - Freed only when both the parse and the response have ended. 'close'
 *   follows 'finish' on an answered request and also fires when the client
 *   goes, so success, refusal and abort all end the response.
 * - A client that has gone loses its body: dropped from the request at once,
 *   so a pipeline still in its guards (AuthAdminGuard's admin lookup) hands
 *   the handler nothing, and the next 6 MiB body is never parsed while this
 *   one is still held. If the client went before the parse ended, nothing
 *   after the parse runs.
 * - A time limit (`holdLimitMs`), started at the gate, frees the slot, drops
 *   the body, marks the response ended and closes the connection, whatever
 *   else is still waiting (a body still arriving included). It closes the
 *   socket itself and sets `ended` itself (#5199 security review S1): for a
 *   pipelined write whose answer is queued behind an earlier one, `res` has
 *   no socket yet, and `res.destroy()` emits no 'close' on Node 24 and 26.0
 *   (only 26.1 and later emit it), so a body that finished after the limit
 *   would otherwise reach the guards and the handler with no slot.
 * The release is one-shot, so the three paths can never free two slots.
 */
function parseInSlot(
  release: () => void,
  holdLimitMs: number,
  parse: RequestHandler,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  let parsed = false;
  let ended = false;
  const free = (): void => {
    clearTimeout(limit);
    release();
  };
  const dropBodyIfClientGone = (): void => {
    if (!res.writableFinished) req.body = undefined;
  };
  const limit = setTimeout(() => {
    // Not left to Node's 'close' (see above): a parse that ends after this
    // drops its body and runs nothing.
    ended = true;
    req.body = undefined;
    free();
    req.socket?.destroy();
    res.destroy();
  }, holdLimitMs);
  limit.unref();
  const responseEnded = (): void => {
    ended = true;
    dropBodyIfClientGone();
    if (parsed) free();
  };
  res.once('finish', responseEnded);
  res.once('close', responseEnded);
  // A body read here is finished, so the global parser below skips it. A
  // refusal (413, 415, 400) goes to SanitisedExceptionFilter like theirs.
  parse(req, res, (error?: unknown) => {
    parsed = true;
    if (ended) {
      dropBodyIfClientGone();
      free();
      // The client is gone: no guard, pipe or handler runs for it.
      if (!res.writableFinished) return;
    }
    next(error);
  });
}

/**
 * #5862 W-4: the most `POST /webhooks/resend` reads. A Resend delivery event
 * (ids, a time, two tags, the recipients, a bounce reason) is a few KB; 64 KiB
 * leaves wide room and caps the HMAC the signature check runs per request at
 * a quarter of the 256 KB every other JSON route allows.
 */
export const RESEND_WEBHOOK_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Every spelling Express routes to the Resend webhook: its router ignores case
 * and a trailing slash, so the cap must too, or `/Webhooks/Resend/` would be
 * read at the 256 KB limit.
 */
const RESEND_WEBHOOK_PATH = /^\/webhooks\/resend\/?$/i;

export function resendWebhookBodyLimitApplies(
  req: Pick<Request, 'method' | 'path'>,
): boolean {
  return req.method === 'POST' && RESEND_WEBHOOK_PATH.test(req.path);
}

/**
 * The same callback Nest's `rawBody: true` gives its own parsers: the exact
 * bytes on `req.rawBody`, which the Standard Webhooks signature is checked
 * over.
 */
function keepRawBody(req: Request, _res: Response, buffer: Buffer): void {
  if (Buffer.isBuffer(buffer)) {
    (req as Request & { rawBody?: Buffer }).rawBody = buffer;
  }
}

/**
 * #5862 W-4: reads the Resend webhook's body as raw bytes, at most
 * `RESEND_WEBHOOK_BODY_LIMIT_BYTES` and of any content type, before the
 * 256 KB parsers below, which then skip it. A larger body is refused with 413
 * before the signature check runs (Svix sends a refused event again). The
 * route reads only `req.rawBody`; `resend.webhooks.verify` parses the JSON
 * itself once the signature matches, so nothing parses it before then.
 */
export function resendWebhookBodyParser(
  parse: RequestHandler = raw({
    type: () => true,
    limit: RESEND_WEBHOOK_BODY_LIMIT_BYTES,
    inflate: false,
    verify: keepRawBody,
  }),
): RequestHandler {
  return function resendWebhookBodyParser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): void {
    if (!resendWebhookBodyLimitApplies(req)) {
      next();
      return;
    }
    parse(req, res, next);
  };
}

/**
 * Register through Nest so its rawBody option supplies the verify callback.
 * Calling express.json() directly before app.init() consumes the stream first.
 * The member-merge parser is one exception, on purpose: it reads only its
 * own route, which verifies no signature, so that route has no rawBody. The
 * Resend webhook's parser is the other: it reads only its own route and sets
 * rawBody itself, with the callback Nest would supply (`keepRawBody`).
 */
export function registerApiBodyParsers(
  app: BodyParserRegistrar,
  memberMergeSlots: MemberMergeParseSlots = memberMergeParseSlots(),
): void {
  // #5129: before the global parser, so the merge write is read once at its
  // own limit. Every other request passes straight through.
  app.use(memberMergeJsonParser(memberMergeSlots));
  // #5862 W-4: the Resend webhook's body, capped at 64 KiB, with its raw bytes.
  app.use(resendWebhookBodyParser());
  // inflate: false refuses Content-Encoding gzip/deflate bodies with 415. No
  // client or provider compresses request bodies, and body-parser's inflate
  // path is where CVE-2026-111181 (crash on a malformed stream) lives. Clients
  // get that 415, and the 413 for an over-limit body, through
  // SanitisedExceptionFilter, which main.ts installs after this call. A bare
  // Express app has no filter, so body-parser-errors.e2e-like.spec.ts builds
  // the real Nest wiring to pin the client response.
  app.useBodyParser('json', { limit: '256kb', inflate: false });
  app.useBodyParser('urlencoded', {
    extended: true,
    limit: '256kb',
    inflate: false,
  });
}
