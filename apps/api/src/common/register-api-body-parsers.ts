import type { NextFunction, Request, Response } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';

type BodyParserRegistrar = Pick<
  NestExpressApplication,
  'useBodyParser' | 'use'
>;

/**
 * body-parser reports malformed JSON as a SyntaxError, and Nest rewraps any
 * SyntaxError as `BadRequestException(error.message)`
 * (`ExpressAdapter.mapException`). That message quotes the start of the
 * request body (`Unexpected token 's', "secret-tok"... is not valid JSON`),
 * so it would reach the client. Re-raised as a plain http-errors 400 (same
 * status, message and `type`), it reaches SanitisedExceptionFilter like every
 * other body-parser refusal: fixed client text, and a log line with the
 * status and `type` only (never the message or stack).
 */
function reraiseJsonSyntaxError(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (
    error instanceof SyntaxError &&
    (error as { type?: unknown }).type === 'entity.parse.failed'
  ) {
    next(
      Object.assign(new Error(error.message), {
        status: 400,
        statusCode: 400,
        expose: true,
        type: 'entity.parse.failed',
      }),
    );
    return;
  }
  next(error);
}

/**
 * Register through Nest so its rawBody option supplies the verify callback.
 * Calling express.json() directly before app.init() consumes the stream first.
 */
export function registerApiBodyParsers(app: BodyParserRegistrar): void {
  app.useBodyParser('json', { limit: '256kb' });
  app.useBodyParser('urlencoded', { extended: true, limit: '256kb' });
  // After the parsers, so it sees their errors.
  app.use(reraiseJsonSyntaxError);
}
