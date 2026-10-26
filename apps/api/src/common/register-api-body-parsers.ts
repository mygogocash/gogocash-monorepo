import type { NestExpressApplication } from '@nestjs/platform-express';

type BodyParserRegistrar = Pick<NestExpressApplication, 'useBodyParser'>;

/**
 * Register through Nest so its rawBody option supplies the verify callback.
 * Calling express.json() directly before app.init() consumes the stream first.
 */
export function registerApiBodyParsers(app: BodyParserRegistrar): void {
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
