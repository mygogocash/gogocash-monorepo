import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { ArgumentsHost } from '@nestjs/common';
import { Logger } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { registerApiBodyParsers } from './register-api-body-parsers';
import { SanitisedExceptionFilter } from './sanitised-exception.filter';

/** The app's registration against a bare Express app (as main.ts does before init). */
function registerOn(expressApp: express.Express, adapter: ExpressAdapter) {
  registerApiBodyParsers({
    useBodyParser: (type, options) => {
      adapter.useBodyParser(type, true, options);
      return undefined as never;
    },
    use: (...handlers: unknown[]) => {
      expressApp.use(...(handlers as [express.ErrorRequestHandler]));
      return undefined as never;
    },
  });
}

describe('registerApiBodyParsers', () => {
  it('preserves the exact JSON bytes when registered before Nest init', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerOn(expressApp, adapter);
    // Mirrors NestApplication.init(). A correct custom parser has the same
    // middleware name, so the adapter does not install a second consumer.
    adapter.registerParserMiddleware('', true);
    expressApp.post('/signed-json', (req, res) => {
      const rawBody = (req as typeof req & { rawBody?: Buffer }).rawBody;
      res.json({
        parsed: req.body,
        rawBody: Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : null,
      });
    });

    const raw = '{"event":{"id":"event-1"},"spacing":true}';
    await request(expressApp)
      .post('/signed-json')
      .set('content-type', 'application/json')
      .send(raw)
      .expect(200)
      .expect({
        parsed: { event: { id: 'event-1' }, spacing: true },
        rawBody: raw,
      });
  });

  // Nest rewraps any SyntaxError as BadRequestException(error.message)
  // (ExpressAdapter.mapException), and body-parser's JSON syntax message
  // quotes the start of the body: `Unexpected token 's', "secret-tok"...`.
  it('re-raises malformed JSON as a plain 400 the exception filter answers with fixed text', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerOn(expressApp, adapter);
    expressApp.post('/json', (_req, res) => res.sendStatus(204));
    let seen: unknown;
    expressApp.use(
      (error: unknown, req: Request, res: Response, _next: NextFunction) => {
        seen = error;
        // What Nest's exception layer does next, then the global filter.
        const mapped = adapter.mapException(error);
        const host = {
          switchToHttp: () => ({
            getResponse: () => res,
            getRequest: () => req,
          }),
        } as unknown as ArgumentsHost;
        new SanitisedExceptionFilter().catch(mapped, host);
      },
    );
    const errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      const res = await request(expressApp)
        .post('/json')
        .set('content-type', 'application/json')
        .send('secret-token')
        .expect(400);
      expect(res.body.message).toBe('Malformed request body.');
      expect(JSON.stringify(res.body)).not.toContain('secret');
      expect(seen).not.toBeInstanceOf(SyntaxError);
      expect(seen).toMatchObject({ status: 400, expose: true });
      // The server log names the status and parser type, never the parser's
      // message or stack (both quote the body).
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(String(errorLog.mock.calls[0]?.[0])).toBe(
        'POST /json → 400 (entity.parse.failed)',
      );
      expect(JSON.stringify(errorLog.mock.calls)).not.toContain('secret');
    } finally {
      errorLog.mockRestore();
    }
  });

  it('retains the API 256kb JSON limit', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerOn(expressApp, adapter);
    expressApp.post('/json', (_req, res) => res.sendStatus(204));

    await request(expressApp)
      .post('/json')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(257 * 1024) }))
      .expect(413);
  });
});
