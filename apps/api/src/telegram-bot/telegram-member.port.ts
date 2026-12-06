/**
 * TelegramMemberPort: the one member read of the Telegram bot's login
 * (`TelegramBotService.loginUser`), behind the data-access layer (#6399
 * Part 10). `MongoTelegramMemberAdapter` is the MongoDB side, and every
 * adapter runs `telegram-member.port.contract.ts`.
 *
 * The read goes through the schema, as the bot's hydrated read did: a value
 * stored with another type answers cast (an `email` stored as the number
 * 12345 answers the text `'12345'`), and the answer is a plain row, never a
 * database document. The bot reads `_id`, `email` and `mobile` from it.
 *
 * The identifier matches exactly: no case folding, no trimming, no pattern.
 *
 * Failures: a store failure rejects with the store's own error, unchanged.
 * A missing member is null. No method logs.
 */

import type { Types } from 'mongoose';

import type { User } from 'src/user/schemas/user.schema';

/** The member a Telegram login names, as the schema reads it. */
export type TelegramLoginMember = Partial<User> & { _id: Types.ObjectId };

/** Which stored login the identifier is: the address or the mobile number. */
export type TelegramLoginLookup = { email: string } | { mobile: string };

export abstract class TelegramMemberPort {
  /**
   * The first member whose `email` (or `mobile`) is exactly the given text,
   * read through the schema, or null.
   */
  abstract findMemberForLogin(
    lookup: TelegramLoginLookup,
  ): Promise<TelegramLoginMember | null>;
}
