// Counts the HTTP handlers that are still running, so a shutdown can wait for
// them before MongoDB closes under them (#4193).
export class InflightRequests {
  private running = 0;
  private readonly idleWaiters = new Set<() => void>();

  get count(): number {
    return this.running;
  }

  // Counts one request until the returned function is called. Calling it again
  // does nothing, so a request is never counted down twice.
  begin(): () => void {
    this.running += 1;
    let ended = false;
    return () => {
      if (ended) {
        return;
      }
      ended = true;
      this.running -= 1;
      if (this.running === 0) {
        const waiters = [...this.idleWaiters];
        this.idleWaiters.clear();
        for (const onIdle of waiters) {
          onIdle();
        }
      }
    };
  }

  // Resolves drained as soon as nothing is running, or with the number still
  // running once timeoutMs has passed. The timer is unref'd, so waiting alone
  // never keeps the process alive.
  drain(timeoutMs: number): Promise<{ drained: boolean; remaining: number }> {
    if (this.running === 0) {
      return Promise.resolve({ drained: true, remaining: 0 });
    }
    return new Promise((resolve) => {
      const onIdle = () => {
        clearTimeout(timer);
        resolve({ drained: true, remaining: 0 });
      };
      const timer = setTimeout(() => {
        this.idleWaiters.delete(onIdle);
        resolve({ drained: false, remaining: this.running });
      }, timeoutMs);
      timer.unref();
      this.idleWaiters.add(onIdle);
    });
  }
}
