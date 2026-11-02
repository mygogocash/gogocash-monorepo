import { ADMIN_V2_MEMBER_MERGE_PATH } from '@gogocash/contracts';
import { ServiceUnavailableException } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  json,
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
 * limit at once, counted from the gate to the end of the response. Merges are
 * rare Super Admin actions, so two is plenty; a third is refused with 503
 * before any byte of its body is read.
 */
export const MEMBER_MERGE_MAX_CONCURRENT_PARSES = 2;
const MEMBER_MERGE_BUSY_RETRY_AFTER_SECONDS = 5;
const MEMBER_MERGE_BUSY_MESSAGE =
  'The server is busy receiving another account merge. Try again in a few seconds.';

/** In-flight 6 MiB parses on the merge path, one counter per app. */
export interface MemberMergeParseSlots {
  readonly inFlight: number;
  /** A release that frees the slot once, or null when every slot is taken. */
  tryAcquire(): (() => void) | null;
}

export function memberMergeParseSlots(
  max: number = MEMBER_MERGE_MAX_CONCURRENT_PARSES,
): MemberMergeParseSlots {
  let inFlight = 0;
  return {
    get inFlight() {
      return inFlight;
    },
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
 *   literal `1` turns it on. Read on every request, so unsetting it also
 *   stops the large parse at once.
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

function memberMergeJsonParser(slots: MemberMergeParseSlots): RequestHandler {
  // No rawBody here: nothing on this route verifies a signature, and keeping
  // a copy would double the memory each request holds.
  const parse = json({
    limit: MEMBER_MERGE_JSON_LIMIT_BYTES,
    inflate: false,
  });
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
        String(MEMBER_MERGE_BUSY_RETRY_AFTER_SECONDS),
      );
      next(new ServiceUnavailableException(MEMBER_MERGE_BUSY_MESSAGE));
      return;
    }
    // 'close' follows 'finish' on a completed answer and also fires when the
    // client aborts, so success, refusal and abort all free the slot. The
    // release is one-shot.
    res.once('finish', release);
    res.once('close', release);
    // A body read here is finished, so the global parser below skips it. A
    // refusal (413, 415, 400) goes to SanitisedExceptionFilter like theirs.
    parse(req, res, next);
  };
}

/**
 * Register through Nest so its rawBody option supplies the verify callback.
 * Calling express.json() directly before app.init() consumes the stream first.
 * The member-merge parser is the one exception, on purpose: it reads only its
 * own route, which verifies no signature, so that route has no rawBody.
 */
export function registerApiBodyParsers(
  app: BodyParserRegistrar,
  memberMergeSlots: MemberMergeParseSlots = memberMergeParseSlots(),
): void {
  // #5129: before the global parser, so the merge write is read once at its
  // own limit. Every other request passes straight through.
  app.use(memberMergeJsonParser(memberMergeSlots));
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
