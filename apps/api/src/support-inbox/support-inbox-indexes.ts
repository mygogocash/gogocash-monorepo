import { Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * G1 (plan 2026-09-27 §5.8): the support collections are declared with
 * `autoIndex: false`, so nothing built their indexes — including the unique
 * `(channel, channel_user_id)` and `(channel, provider_message_id)` fences the
 * webhook idempotency relies on.
 *
 * This is the single list of support indexes. The schemas declare it (so
 * tooling sees the same shape) and `SupportIndexBootstrap` builds it lazily,
 * once per process, before the first support write. `createIndex` is
 * idempotent for an identical key + options pair.
 *
 * Names are left to MongoDB's default (`<field>_<dir>_...`) so a bootstrap
 * build and a later `syncIndexes` agree on identity.
 */

export type SupportIndexSpec = Readonly<{
  keys: Readonly<Record<string, 1 | -1>>;
  options?: Readonly<{ unique?: boolean }>;
}>;

export const SUPPORT_THREAD_INDEXES: readonly SupportIndexSpec[] = [
  { keys: { channel: 1, channel_user_id: 1 }, options: { unique: true } },
  { keys: { last_message_at: -1, _id: -1 } },
  { keys: { status: 1, last_message_at: -1 } },
  { keys: { gogocash_user_id: 1 } },
  // The retention sweep pages on the `(retain_until, _id)` keyset: the
  // compound key returns each page in order (no in-memory sort) and still
  // serves every `retain_until`-only query as its prefix.
  { keys: { retain_until: 1, _id: 1 } },
];

export const SUPPORT_MESSAGE_INDEXES: readonly SupportIndexSpec[] = [
  { keys: { channel: 1, provider_message_id: 1 }, options: { unique: true } },
  { keys: { thread_id: 1, createdAt: 1, _id: 1 } },
];

/**
 * #4273 slice 2: notes for admins, read per member newest first on a unique
 * tail; the PDPA export and erasure select by its `user_id` prefix.
 */
export const SUPPORT_MEMBER_NOTE_INDEXES: readonly SupportIndexSpec[] = [
  { keys: { user_id: 1, createdAt: -1, _id: -1 } },
];

const SUPPORT_INDEX_BUILD_FAILED = 'SUPPORT_INDEX_BUILD_FAILED';
const SUPPORT_STORAGE_NOT_READY = 'SUPPORT_STORAGE_NOT_READY';

/** A failed build is retried at most this often, not on every webhook. */
const SUPPORT_INDEX_RETRY_COOLDOWN_MS = 5 * 60 * 1000;

type IndexableCollection = {
  createIndex(
    keys: Record<string, 1 | -1>,
    options?: { unique?: boolean },
  ): Promise<unknown>;
};

export type SupportIndexTarget = {
  name: 'support_threads' | 'support_messages' | 'support_member_notes';
  collection: IndexableCollection | undefined;
  specs: readonly SupportIndexSpec[];
};

function supportIndexName(keys: SupportIndexSpec['keys']): string {
  return Object.entries(keys)
    .map(([field, direction]) => `${field}_${direction}`)
    .join('_');
}

/**
 * The only thing logged about a failure. A duplicate-key error message embeds
 * the offending key values (LINE/Messenger user ids), so the message text is
 * never read.
 */
function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number' || typeof code === 'string') {
      return String(code);
    }
  }
  return 'unknown';
}

type BootstrapState = 'idle' | 'ready' | 'failed';

/**
 * Lazy, once-per-process index build (the `push-dispatcher.service.ts`
 * pattern) that never throws into the caller.
 *
 * - LINE/Messenger ingest and staff sends only `ensure()` and carry on either
 *   way: a missing index must not take the existing inbox down.
 * - New writes (the in-app member routes, S10) call `assertReady()` and fail
 *   closed with 503 `SUPPORT_STORAGE_NOT_READY` until every index exists.
 */
export class SupportIndexBootstrap {
  private state: BootstrapState = 'idle';
  private inflight?: Promise<void>;
  private failedAt = 0;

  constructor(
    private readonly targets: () => SupportIndexTarget[],
    private readonly logger: Logger,
    private readonly now: () => number = () => Date.now(),
  ) {}

  isReady(): boolean {
    return this.state === 'ready';
  }

  ensure(): Promise<void> {
    if (this.state === 'ready') return Promise.resolve();
    if (this.inflight) return this.inflight;
    if (
      this.state === 'failed' &&
      this.now() - this.failedAt < SUPPORT_INDEX_RETRY_COOLDOWN_MS
    ) {
      return Promise.resolve();
    }
    this.inflight = this.build().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  async assertReady(): Promise<void> {
    await this.ensure();
    if (this.state !== 'ready') {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: SUPPORT_STORAGE_NOT_READY,
        message: 'Support storage is not ready. Try again shortly.',
      });
    }
  }

  private async build(): Promise<void> {
    let failed = 0;
    for (const target of this.targets()) {
      if (!target.collection) {
        failed += target.specs.length;
        this.logger.error(
          `${SUPPORT_INDEX_BUILD_FAILED} collection=${target.name} index=* code=NO_COLLECTION`,
        );
        continue;
      }
      for (const spec of target.specs) {
        try {
          await target.collection.createIndex(
            { ...spec.keys },
            spec.options ? { ...spec.options } : undefined,
          );
        } catch (error) {
          failed += 1;
          this.logger.error(
            `${SUPPORT_INDEX_BUILD_FAILED} collection=${target.name} index=${supportIndexName(spec.keys)} code=${errorCode(error)}`,
          );
        }
      }
    }
    if (failed === 0) {
      this.state = 'ready';
      this.logger.log('support.index_bootstrap result=ok');
      return;
    }
    this.state = 'failed';
    this.failedAt = this.now();
    this.logger.warn(`support.index_bootstrap result=failed failed=${failed}`);
  }
}
