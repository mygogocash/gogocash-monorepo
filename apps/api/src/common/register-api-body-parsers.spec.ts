import { gzipSync } from 'node:zlib';
import express from 'express';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { registerApiBodyParsers } from './register-api-body-parsers';

describe('registerApiBodyParsers', () => {
  it('preserves the exact JSON bytes when registered before Nest init', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers({
      useBodyParser: (type, options) => {
        adapter.useBodyParser(type, true, options);
        return undefined as never;
      },
    });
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

  it('refuses compressed request bodies instead of inflating them (CVE-2026-111181)', async () => {
    // body-parser 2.3.0 can be crashed by a malformed gzip stream. No client
    // or provider sends compressed request bodies, so the API never inflates.
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers({
      useBodyParser: (type, options) => {
        adapter.useBodyParser(type, true, options);
        return undefined as never;
      },
    });
    expressApp.post('/json', (_req, res) => res.sendStatus(204));

    await request(expressApp)
      .post('/json')
      .set('content-type', 'application/json')
      .set('content-encoding', 'gzip')
      .send(gzipSync(JSON.stringify({ value: 1 })))
      .expect(415);
  });

  it('retains the API 256kb JSON limit', async () => {
    const expressApp = express();
    const adapter = new ExpressAdapter(expressApp);
    registerApiBodyParsers({
      useBodyParser: (type, options) => {
        adapter.useBodyParser(type, true, options);
        return undefined as never;
      },
    });
    expressApp.post('/json', (_req, res) => res.sendStatus(204));

    await request(expressApp)
      .post('/json')
      .set('content-type', 'application/json')
      .send(JSON.stringify({ value: 'x'.repeat(257 * 1024) }))
      .expect(413);
  });
});
