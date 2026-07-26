import { createHash } from 'crypto';

import { HttpException } from '@nestjs/common';

type Window = {
  count: number;
  expiresAt: number;
};

/**
 * A small, credential-scoped abuse boundary for Learn's server-to-server
 * endpoints. It deliberately never keys on the caller IP because every request
 * from the Next.js Learn service can share one egress address.
 *
 * Only failed credentials consume the pre-database budget. Valid sessions are
 * charged to a separate post-authentication budget keyed by their session id.
 * Raw codes and session tokens are never retained.
 */
export class LearnCredentialLimiter {
  private static readonly MAX_ENTRIES = 4_096;
  private readonly failed = new Map<string, Window>();
  private readonly authenticated = new Map<string, Window>();

  constructor(
    private readonly options: {
      failureMax: number;
      failureWindowMs: number;
      sessionMax: number;
      sessionWindowMs: number;
    },
  ) {}

  assertCredentialAllowed(credential: string, scope: string): void {
    const key = this.credentialKey(credential, scope);
    const entry = this.live(this.failed, key, Date.now());
    if (entry && entry.count >= this.options.failureMax) {
      this.tooManyRequests();
    }
  }

  recordCredentialFailure(credential: string, scope: string): void {
    this.consume(
      this.failed,
      this.credentialKey(credential, scope),
      this.options.failureWindowMs,
      Number.POSITIVE_INFINITY,
    );
  }

  clearCredentialFailures(credential: string, scope: string): void {
    this.failed.delete(this.credentialKey(credential, scope));
  }

  consumeAuthenticated(sessionId: string, scope: string): void {
    this.consume(
      this.authenticated,
      `${scope}:${this.digest(sessionId)}`,
      this.options.sessionWindowMs,
      this.options.sessionMax,
    );
  }

  private consume(
    store: Map<string, Window>,
    key: string,
    windowMs: number,
    max: number,
  ): void {
    const now = Date.now();
    const current = this.live(store, key, now);
    if (current && current.count >= max) {
      this.tooManyRequests();
    }

    if (!store.has(key) && store.size >= LearnCredentialLimiter.MAX_ENTRIES) {
      const oldest = store.keys().next().value as string | undefined;
      if (oldest) store.delete(oldest);
    }
    store.set(key, {
      count: (current?.count ?? 0) + 1,
      expiresAt: current?.expiresAt ?? now + windowMs,
    });
    this.prune(store, now);
  }

  private live(
    store: Map<string, Window>,
    key: string,
    now: number,
  ): Window | undefined {
    const entry = store.get(key);
    if (entry && entry.expiresAt > now) return entry;
    if (entry) store.delete(key);
    return undefined;
  }

  private prune(store: Map<string, Window>, now: number): void {
    if (store.size <= LearnCredentialLimiter.MAX_ENTRIES) return;
    for (const [key, value] of store) {
      if (value.expiresAt <= now) store.delete(key);
    }
  }

  private credentialKey(credential: string, scope: string): string {
    // A digest prefix is enough to partition an in-memory budget without
    // retaining a reusable credential. 128 bits keeps accidental collisions
    // negligible while bounding key size.
    return `${scope}:${this.digest(credential).slice(0, 32)}`;
  }

  private digest(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private tooManyRequests(): never {
    throw new HttpException(
      {
        message:
          "You're making Learn Center requests too quickly. Please wait a moment and try again.",
      },
      429,
    );
  }
}
