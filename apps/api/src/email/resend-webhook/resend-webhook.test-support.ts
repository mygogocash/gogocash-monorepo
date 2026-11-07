import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Test-only helpers for the Resend webhook specs (#5724 slice 3.1).
 *
 * The secret is built from a plain sentence at run time, so no secret-shaped
 * literal sits in the source. It is the same key the signed fixture in
 * `__fixtures__/email-bounced.signed.json` was signed with.
 */
export const TEST_RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from(
  'gogocash resend webhook unit test secret, not real',
).toString('base64')}`;

export type SignedResendWebhook = {
  headers: {
    'svix-id': string;
    'svix-timestamp': string;
    'svix-signature': string;
  };
  body: string;
};

/**
 * The signed fixture: an `email.bounced` event whose body is pretty-printed
 * on purpose (re-serialising it would break the signature) and carries the
 * recipient's address in `to`, `bounce.message` and `bounce.diagnosticCode`,
 * so the specs can prove the address is never stored or logged.
 */
export function signedBounceFixture(): SignedResendWebhook {
  const raw = readFileSync(
    path.resolve(__dirname, '__fixtures__/email-bounced.signed.json'),
    'utf8',
  );
  const parsed = JSON.parse(raw) as SignedResendWebhook;
  return { headers: parsed.headers, body: parsed.body };
}

/** The fixture's signing time, in milliseconds. */
export function fixtureSignedAtMs(fixture: SignedResendWebhook): number {
  return Number(fixture.headers['svix-timestamp']) * 1000;
}

export const FIXTURE_EMAIL_ID = '4ef9a417-02e9-4d39-ad75-9611e0fcc33c';
export const FIXTURE_ADDRESS = 'bounced.member@example.com';

/**
 * Signs a body the way Resend does (Standard Webhooks: HMAC-SHA256 over
 * `${id}.${timestamp}.${body}` with the base64 key after `whsec_`).
 */
export function signResendWebhook(
  body: string,
  options: { id: string; timestampSeconds: number; secret?: string },
): SignedResendWebhook {
  const secret = options.secret ?? TEST_RESEND_WEBHOOK_SECRET;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key)
    .update(`${options.id}.${options.timestampSeconds}.${body}`)
    .digest('base64');
  return {
    headers: {
      'svix-id': options.id,
      'svix-timestamp': String(options.timestampSeconds),
      'svix-signature': `v1,${signature}`,
    },
    body,
  };
}

/** An email event body in Resend's shape, addressed to `FIXTURE_ADDRESS`. */
export function resendEmailEventBody(
  type: string,
  options: {
    emailId?: string | null;
    createdAt?: string;
    data?: Record<string, unknown>;
  } = {},
): string {
  const emailId =
    options.emailId === undefined ? FIXTURE_EMAIL_ID : options.emailId;
  return JSON.stringify({
    type,
    created_at: options.createdAt ?? '2026-11-07T01:02:00.000Z',
    data: {
      created_at: '2026-11-07T01:01:30.000Z',
      ...(emailId === null ? {} : { email_id: emailId }),
      from: 'GoGoCash <noreply@gogocash.co>',
      to: [FIXTURE_ADDRESS],
      subject: 'We paid out your 25.00 USDT withdrawal',
      tags: { event: 'withdrawal-paid', category: 'money' },
      ...options.data,
    },
  });
}
