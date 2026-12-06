/** How a redemption of a signed sign-in payload ended. */
export type TelegramAuthReplayRedemption = 'first' | 'replayed';

/** One signed payload to redeem, by the digest the service computed. */
export type TelegramAuthReplayRedeem = {
  /** SHA-256 of `"<scope>:<signature>"`; never the signature itself. */
  digest: string;
  /** When the store may forget the digest; after the payload stops being fresh. */
  expiresAt: Date;
};

/**
 * The single-use ledger of verified Telegram and LINE sign-in payloads
 * (#6399 Part 11). The service keeps the digest, the expiry and every HTTP
 * answer.
 */
export abstract class TelegramAuthReplayPort {
  /**
   * Redeems the digest once, in one atomic write: stores it with its expiry
   * when no row holds it, and answers `'first'`. A digest already stored, or
   * stored by a concurrent redemption that won the race, answers
   * `'replayed'` and writes nothing. A stored digest past its expiry is still
   * `'replayed'` until the store removes it. Of concurrent redemptions of one
   * digest, exactly one answers `'first'`. Any other store failure
   * propagates; it is never read as either answer.
   */
  abstract redeemOnce(
    redemption: TelegramAuthReplayRedeem,
  ): Promise<TelegramAuthReplayRedemption>;
}
