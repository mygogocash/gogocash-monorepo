export type RevenueCatCustomerCenterErrorCode =
  | "present_failed"
  | "unsupported_platform";

export class RevenueCatCustomerCenterError extends Error {
  constructor(
    public readonly code: RevenueCatCustomerCenterErrorCode,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "RevenueCatCustomerCenterError";
  }
}

export type RevenueCatCustomerCenterClient = {
  /** Whether this platform can present the RevenueCat Customer Center. */
  readonly supportsCustomerCenter: boolean;
  /**
   * Presents the RevenueCat Customer Center modally. The returned promise
   * settles when presentation completes; management outcomes (cancellation,
   * plan change, refund) are reconciled server-side afterwards by the caller.
   */
  presentCustomerCenter(): Promise<void>;
};
