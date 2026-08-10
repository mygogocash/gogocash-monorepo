import type { NestExpressApplication } from '@nestjs/platform-express';

type BodyParserRegistrar = Pick<NestExpressApplication, 'useBodyParser'>;

/**
 * Register through Nest so its rawBody option supplies the verify callback.
 * Calling express.json() directly before app.init() consumes the stream first.
 */
export function registerApiBodyParsers(app: BodyParserRegistrar): void {
  app.useBodyParser('json', { limit: '256kb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '256kb' });
}
