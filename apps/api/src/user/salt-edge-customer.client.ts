const SALT_EDGE_API = 'https://www.saltedge.com/api/v6';

/*
 * Deadline for one Salt Edge call. Without it a silent far side holds the
 * request open indefinitely, and this call runs inside the nightly account
 * erasure, where one stalled socket would hold up every member queued behind.
 */
const SALT_EDGE_TIMEOUT_MS = 15_000;

/**
 * The one Salt Edge call the API still makes (#6834 step 2): removing a
 * member's Salt Edge customer when their account is erased. The bank link,
 * its callback and the transaction import went with the GoGoSpend routes; the
 * member's `spend_bank_connections` rows stay until the founder decides what
 * happens to the Spend data, and each one may still name a customer at Salt
 * Edge, so account erasure keeps revoking them (SpendDataErasureService).
 */
export class SaltEdgeCustomerClient {
  constructor(
    private readonly appId = process.env.SALT_EDGE_APP_ID?.trim() ?? '',
    private readonly secret = process.env.SALT_EDGE_SECRET?.trim() ?? '',
    private readonly timeoutMs = SALT_EDGE_TIMEOUT_MS,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.appId && this.secret);
  }

  /**
   * Revoke the Salt Edge customer and every consent attached to it
   * (`DELETE /customers/{id}`), so an account deletion erases the aggregator's
   * copy of the member's bank data and not just ours (#2232).
   *
   * Returns whether this call is what removed the customer. Two non-deletions
   * are deliberately not thrown:
   *
   *  - **unconfigured**: Salt Edge was never wired up in this environment, so
   *    there is no remote customer to erase. Callers on the deletion path must
   *    not fail because an optional integration is absent.
   *  - **404 CustomerNotFound**: the customer is already gone, which is the
   *    outcome the caller wanted. Throwing here would make a retry of a
   *    half-completed purge permanently red.
   *
   * Every other status still throws, `406 CustomerLocked` above all: that one
   * means a human locked the customer in the Salt Edge dashboard and the
   * erasure genuinely did not happen.
   */
  async deleteCustomer(customerId: string): Promise<boolean> {
    if (!this.isConfigured() || !customerId.trim()) return false;
    try {
      const body = await this.request<{
        data?: { deleted?: boolean };
      }>(`/customers/${encodeURIComponent(customerId)}`);
      return body.data?.deleted !== false;
    } catch (error) {
      if (error instanceof Error && error.message === 'saltedge_404') {
        return false;
      }
      throw error;
    }
  }

  /** A `DELETE`, sent with no body, as the full client sent it. */
  private async request<T>(path: string): Promise<T> {
    const response = await fetch(`${SALT_EDGE_API}${path}`, {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        'App-id': this.appId,
        Secret: this.secret,
      },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`saltedge_${response.status}`);
    }
    return (await response.json()) as T;
  }
}
