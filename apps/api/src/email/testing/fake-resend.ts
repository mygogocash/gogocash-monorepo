import { EmailService } from '../email.service';
import { BrandedEmailRenderer } from '../branded-email.renderer';
import type { ResendLike } from '../resend.provider';

type ResendSend = ResendLike['emails']['send'];
type ResendAnswer = Awaited<ReturnType<ResendSend>>;

/** One request the fake Resend was asked to send. */
export type FakeResendRequest = Parameters<ResendSend>[0];

/**
 * #5722 slice 1.3b: how the fake Resend behaves, for specs only.
 *
 * - `accepts-then-times-out`: Resend takes every request (each is recorded in
 *   `requests`, so a test can read the code or link the email carried) but
 *   no answer comes back inside the attempt's time limit. The send ends
 *   `network`, while the reader most likely has the email: the case #5747's
 *   review (L3) found.
 * - `refuses`: Resend answers with that refusal, so the email was certainly
 *   not sent (a 400, a used-up quota, a missing key).
 */
export type FakeResendBehaviour =
  'accepts-then-times-out' | { refuses: { statusCode: number; name: string } };

/**
 * The real EmailService (retries, time limits, idempotency key, rendering)
 * in front of a fake Resend client that behaves as asked.
 */
export function emailServiceWithFakeResend(behaviour: FakeResendBehaviour): {
  emailService: EmailService;
  requests: FakeResendRequest[];
} {
  const requests: FakeResendRequest[] = [];
  const send: ResendSend = (payload) => {
    requests.push(payload);
    if (behaviour === 'accepts-then-times-out') {
      return new Promise<ResendAnswer>(() => undefined);
    }
    return Promise.resolve({
      data: null,
      error: { ...behaviour.refuses, message: 'Resend refused the email' },
      headers: {},
    });
  };
  const emailService = new EmailService(
    { emails: { send } },
    { get: () => undefined } as never,
    new BrandedEmailRenderer({
      get: () => 'https://logo.test/gogocash-logo.png',
    } as never),
  );
  return { emailService, requests };
}

/** The 6-digit code in a code email's plain text. */
export function codeInEmail(request: FakeResendRequest | undefined): string {
  const code = /\b(\d{6})\b/.exec(request?.text ?? '')?.[1];
  if (!code) throw new Error('No 6-digit code in the email text.');
  return code;
}

/** The `token` query value of the link in an email's plain text. */
export function tokenInEmail(request: FakeResendRequest | undefined): string {
  const token = /[?&]token=([^&\s)]+)/.exec(request?.text ?? '')?.[1];
  if (!token) throw new Error('No token link in the email text.');
  return decodeURIComponent(token);
}

/** How long a run may take in real time before the helper gives up. */
const REAL_TIME_LIMIT_MS = 20_000;

/**
 * Run `work` on a fake clock until it settles, and return what it settled
 * to. Fake timers move only while a timer is waiting; otherwise the helper
 * yields to the real event loop, so bcrypt (which finishes on libuv's thread
 * pool) and other real I/O can complete in between. `Date` is faked with the
 * timers, so the send's 10-second budget runs on the same clock.
 *
 * `nextTick` and `queueMicrotask` stay real: a faked one queues a job the
 * fake clock counts as waiting but never runs while no timer is due.
 */
export async function settleOnFakeClock<T>(
  work: () => Promise<T>,
): Promise<{ value?: T; error?: unknown }> {
  jest.useFakeTimers({
    doNotFake: [
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'queueMicrotask',
      'hrtime',
    ],
  });
  try {
    let settled: { value?: T; error?: unknown } | undefined;
    work().then(
      (value) => {
        settled = { value };
      },
      (error: unknown) => {
        settled = { error };
      },
    );
    const startedAt = process.hrtime.bigint();
    while (!settled) {
      if (
        Number(process.hrtime.bigint() - startedAt) / 1e6 >
        REAL_TIME_LIMIT_MS
      ) {
        throw new Error('The work did not settle on the fake clock.');
      }
      if (jest.getTimerCount() > 0) {
        await jest.advanceTimersToNextTimerAsync();
      } else {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    }
    return settled;
  } finally {
    jest.useRealTimers();
  }
}
