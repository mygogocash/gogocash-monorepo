import { once } from 'node:events';
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import { BrandedEmailRenderer } from './branded-email.renderer';
import { emailFailureKind } from './email-delivery-error';
import { EmailService } from './email.service';
import type { ResendLike } from './resend.provider';

/**
 * #5722 review round 1 (Finding 5): the real Resend SDK from the lockfile,
 * pointed at a local HTTP server that answers like Resend. The other email
 * specs use a fake client, so they assume what the SDK does with our options
 * and with Resend's answers. This spec checks those assumptions against the
 * SDK itself:
 *
 * - one `Idempotency-Key` header value on every attempt of one send;
 * - how an answer it cannot read (an HTML 503 or 413) reaches the classifier;
 * - that it honours the abort signal, and reports an aborted request as
 *   `application_error` with a null status and no headers (our `network`).
 *
 * It cannot prove what Resend's servers do with a repeated key. That needs
 * one controlled non-production send, which the PR records.
 */
describe('EmailService over the real Resend SDK (local server)', () => {
  type Handler = (res: ServerResponse) => void;
  type Seen = { path: string; idempotencyKey?: string; body: string };

  let server: Server;
  let baseUrl: string;
  let handlers: Handler[] = [];
  let seen: Seen[] = [];
  const sockets = new Set<Socket>();

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let body = '';
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        const header = req.headers['idempotency-key'];
        seen.push({
          path: req.url ?? '',
          idempotencyKey: typeof header === 'string' ? header : undefined,
          body,
        });
        handlers[Math.min(seen.length - 1, handlers.length - 1)](res);
      });
    });
    server.on('connection', (socket: Socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    await once(server, 'close');
  });

  beforeEach(() => {
    seen = [];
    handlers = [];
    // The SDK prints every error body outside production; keep the run quiet.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const json =
    (status: number, body: unknown, headers: Record<string, string> = {}) =>
    (res: ServerResponse) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
  const html = (status: number) => (res: ServerResponse) => {
    res.writeHead(status, { 'content-type': 'text/html' });
    res.end('<html><body>Bad gateway</body></html>');
  };
  /** Takes the request and never answers. */
  const silent = () => undefined;

  const client = () =>
    new Resend('re_local_contract_only', { baseUrl }) as unknown as ResendLike;

  const service = () =>
    new EmailService(
      client(),
      { get: () => undefined } as unknown as ConfigService,
      new BrandedEmailRenderer({
        get: () => 'https://logo.test/gogocash-logo.png',
      } as never),
    );

  const sendOne = () =>
    service().sendEmail({
      to: 'delivered@resend.dev',
      subject: 'Contract check',
      html: '<p>contract</p>',
      text: 'contract',
      tags: { event: 'withdrawal.paid', category: 'money' },
      idempotencyKey: 'withdrawal.paid:email:contract-1',
    });

  it('given a 503 service_unavailable then a 200 > then both requests carry one Idempotency-Key and the same body, and the send returns the id', async () => {
    handlers = [
      json(503, {
        statusCode: 503,
        name: 'service_unavailable',
        message: 'The API is temporarily unavailable.',
      }),
      json(200, { id: 'email_real_sdk' }),
    ];

    await expect(sendOne()).resolves.toEqual({
      providerMessageId: 'email_real_sdk',
    });

    expect(seen).toHaveLength(2);
    expect(seen[0].path).toBe('/emails');
    expect(seen[0].idempotencyKey).toMatch(/^gogocash-email\/[0-9a-f]{64}$/);
    expect(seen[1].idempotencyKey).toBe(seen[0].idempotencyKey);
    expect(seen[1].body).toBe(seen[0].body);
  });

  it('given a 429 whose body has a name and no statusCode > then it is still retried', async () => {
    handlers = [
      json(429, {
        name: 'rate_limit_exceeded',
        message: 'Too many requests.',
      }),
      json(200, { id: 'email_after_429' }),
    ];

    await expect(sendOne()).resolves.toEqual({
      providerMessageId: 'email_after_429',
    });
    expect(seen).toHaveLength(2);
  });

  it('given a 503 with an HTML body > then the SDK reports its status and the send retries it', async () => {
    handlers = [html(503), json(200, { id: 'email_after_html_503' })];

    await expect(sendOne()).resolves.toEqual({
      providerMessageId: 'email_after_html_503',
    });
    expect(seen).toHaveLength(2);
  });

  it('given an HTML 413 > then the SDK labels it application_error with status 413, and the send does not retry it', async () => {
    handlers = [html(413)];

    const error = await sendOne().catch((caught: unknown) => caught);

    expect(emailFailureKind(error)).toBe('rejected');
    expect(seen).toHaveLength(1);
  });

  it('given a server that never answers > then the SDK honours the abort signal and reports application_error with a null status and no headers', async () => {
    handlers = [silent];
    const controller = new AbortController();
    const startedAt = Date.now();
    setTimeout(() => controller.abort(), 100);

    const result = await client().emails.send(
      {
        from: 'GoGoCash <noreply@gogocash.co>',
        to: 'delivered@resend.dev',
        subject: 'Contract check',
        html: '<p>contract</p>',
      },
      { idempotencyKey: 'gogocash-email/contract', signal: controller.signal },
    );

    expect(result.data).toBeNull();
    expect(result.error).toMatchObject({
      name: 'application_error',
      statusCode: null,
    });
    expect(result.headers ?? null).toBeNull();
    // Dropped at the abort, not at undici's 300-second header timeout.
    expect(Date.now() - startedAt).toBeLessThan(3_000);
    expect(seen).toHaveLength(1);
  });
});
