import { ADMIN_V2_MEMBER_MERGE_PATH } from '@gogocash/contracts';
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
 */
export const MEMBER_MERGE_JSON_LIMIT_BYTES = 6 * 1024 * 1024;

/**
 * True only for the merge write coming from the admin server. The exact path
 * and method: the preview, a trailing slash, other methods and every other
 * route keep the 256 KB limit, which fails closed (413) rather than open.
 *
 * Guards run after the body is parsed, so this check is what stops a caller
 * on the open internet from making the API read and parse 6 MB. The admin
 * server checks the staff session before it reads the body, then forwards
 * every call with `x-admin-forwarder`; a deployed API has the secret (admin
 * sign-in already requires it). Without the secret, the larger limit applies
 * only where the secret may be unset (local development, unit tests); a
 * deployed API without it fails closed, like AdminForwarderGuard.
 */
export function memberMergeJsonLimitApplies(
  req: Pick<Request, 'method' | 'path' | 'headers'>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (req.method !== 'POST' || req.path !== ADMIN_V2_MEMBER_MERGE_PATH) {
    return false;
  }
  if (env.ADMIN_FORWARDER_SECRET?.trim()) {
    return presentsAdminForwarderSecret(req.headers, env);
  }
  return adminForwarderSecretProblem(env) === null;
}

function memberMergeJsonParser(): RequestHandler {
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
export function registerApiBodyParsers(app: BodyParserRegistrar): void {
  // #5129: before the global parser, so the merge write is read once at its
  // own limit. Every other request passes straight through.
  app.use(memberMergeJsonParser());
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
