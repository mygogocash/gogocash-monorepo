/**
 * S14 (T3): the Customer Inbox polls — the thread list every 15s and the open
 * thread every 5s (D-19) — so logging every request would write thousands of
 * identical access-log rows per staff member per day, each kept for a year.
 *
 * This window keeps the access log's meaning ("admin X viewed member Y's
 * thread at about time T") with at most one row per admin, read action,
 * thread and set of members every 5 minutes. A read that shows a member not
 * in the last logged set is logged at once. A key is remembered only after
 * its row was written, so a failed write is retried on the next poll.
 *
 * Per process: each replica logs on its own, which only adds rows.
 *
 * Owner-pending (plan D-12, T3): the plan says every inbox read is audited;
 * this window is kept until the owner confirms it or asks for every read.
 */
const SUPPORT_READ_AUDIT_WINDOW_MS = 5 * 60 * 1000;
const SUPPORT_READ_AUDIT_MAX_KEYS = 5_000;

export class SupportReadAuditWindow {
  private readonly lastLogged = new Map<string, number>();

  constructor(
    private readonly windowMs = SUPPORT_READ_AUDIT_WINDOW_MS,
    private readonly maxKeys = SUPPORT_READ_AUDIT_MAX_KEYS,
  ) {}

  isDue(key: string, now: number): boolean {
    const last = this.lastLogged.get(key);
    return last === undefined || now - last >= this.windowMs;
  }

  remember(key: string, now: number): void {
    // Re-insert so Map order stays oldest-first for eviction.
    this.lastLogged.delete(key);
    this.lastLogged.set(key, now);
    // Evicting early only means one extra row later, never a missing one.
    while (this.lastLogged.size > this.maxKeys) {
      const oldest = this.lastLogged.keys().next().value;
      if (oldest === undefined) break;
      this.lastLogged.delete(oldest);
    }
  }
}
