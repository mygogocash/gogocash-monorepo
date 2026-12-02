import {
  SupportAiStorePort,
  type NewSupportAiDraft,
  type StoredSupportAiDraft,
} from './support-ai-store.port';
import { describeSupportAiStorePortContract } from './support-ai-store.port.contract';

/**
 * The contract on an in-memory store, so it runs in every CI job. The real
 * stores run it in the `.mongo.spec` and `.postgres.spec` files.
 */
/** A copy in this realm (structuredClone's objects fail expectPlainRow under Jest). */
function copy(d: NewSupportAiDraft): NewSupportAiDraft {
  return {
    ...d,
    bubbles: [...d.bubbles],
    recheck: [...d.recheck],
    lookups_used: [...d.lookups_used],
    created_at: new Date(d.created_at),
    expire_at: new Date(d.expire_at),
  };
}

class FakeSupportAiStore extends SupportAiStorePort {
  drafts: NewSupportAiDraft[] = [];
  spend = new Map<string, number>();
  constructor(private readonly broken = false) {
    super();
  }
  private check() {
    if (this.broken) throw new Error('store down');
  }
  async recordDraft(d: NewSupportAiDraft): Promise<'stored' | 'duplicate'> {
    this.check();
    if (
      this.drafts.some(
        (x) => x.thread_id === d.thread_id && x.message_id === d.message_id,
      )
    ) {
      return 'duplicate';
    }
    this.drafts.push(copy(d));
    return 'stored';
  }
  async latestDraft(
    threadId: string,
    now: Date,
  ): Promise<StoredSupportAiDraft | null> {
    this.check();
    const live = this.drafts
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => d.thread_id === threadId && d.expire_at > now)
      .sort(
        (a, b) =>
          b.d.created_at.getTime() - a.d.created_at.getTime() || b.i - a.i,
      );
    return live[0] ? copy(live[0].d) : null;
  }
  async deleteExpiredDrafts(now: Date): Promise<number> {
    this.check();
    const before = this.drafts.length;
    this.drafts = this.drafts.filter((d) => d.expire_at > now);
    return before - this.drafts.length;
  }
  async monthSpendMicros(month: string): Promise<number> {
    this.check();
    return this.spend.get(month) ?? 0;
  }
  async addSpendMicros(month: string, micros: number): Promise<void> {
    this.check();
    this.spend.set(month, (this.spend.get(month) ?? 0) + micros);
  }
}

let store = new FakeSupportAiStore();

describeSupportAiStorePortContract('in-memory fake', () => ({
  port: () => store,
  reset: async () => {
    store = new FakeSupportAiStore();
  },
  storedDraftKeys: async () =>
    store.drafts.map(({ thread_id, message_id }) => ({
      thread_id,
      message_id,
    })),
  brokenPort: () => new FakeSupportAiStore(true),
}));
