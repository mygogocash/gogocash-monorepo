import mongoose, { Model } from 'mongoose';
import {
  TelegramAuthReplay,
  TelegramAuthReplaySchema,
} from '../src/auth/schemas/telegram-auth-replay.schema';

/**
 * Integration test for the Telegram single-use ledger against a REAL MongoDB
 * (#620B).
 *
 * The claim this PR makes is that redeeming a verified Telegram callback is
 * ATOMIC: one conditional write, no read-then-write window. A mock cannot prove
 * that — it can only replay whatever sequencing the test author imagined. Two
 * things need a real server:
 *   1. `findOneAndUpdate` with `upsert: true` + `returnDocument: 'before'`
 *      returns `null` exactly once for a given key, and the stored document
 *      every time after.
 *   2. Under genuine concurrency on one key, exactly ONE caller sees `null` and
 *      exactly ONE document exists — the rest either see the pre-image or lose
 *      on the unique index with E11000. Either way they are refused.
 *
 * Runs only when MONGO_URI is set (locally: `npm run e2e:up` then
 * `MONGO_URI=mongodb://localhost:27017/inttest npm run test:e2e`). Uses its own
 * collection so it never touches another suite's data.
 */
const MONGO_URI = process.env.MONGO_URI;
const suite = MONGO_URI ? describe : describe.skip;

suite('telegram auth replay ledger — real Mongo (#620B)', () => {
  let connection: mongoose.Connection;
  let replayModel: Model<TelegramAuthReplay>;
  let digestSeq = 0;

  function nextDigest(): string {
    digestSeq += 1;
    return `digest-${Date.now()}-${digestSeq}`;
  }

  /** Exactly the call `AuthService.consumeTelegramSignature` makes. */
  function redeem(signature_digest: string) {
    return replayModel
      .findOneAndUpdate(
        { signature_digest },
        {
          $setOnInsert: {
            signature_digest,
            expires_at: new Date(Date.now() + 600_000),
          },
        },
        { upsert: true, returnDocument: 'before' },
      )
      .exec();
  }

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(MONGO_URI as string)
      .asPromise();
    replayModel = connection.model(
      TelegramAuthReplay.name,
      TelegramAuthReplaySchema,
      'telegram_auth_replays_int',
    );
    await replayModel.collection.drop().catch(() => undefined);
    await replayModel.syncIndexes();
  });

  afterAll(async () => {
    await replayModel?.collection.drop().catch(() => undefined);
    await connection?.close();
  });

  it('builds the unique digest index and the TTL index from the schema', async () => {
    const indexes = await replayModel.collection.indexes();

    // The unique index is the guarantee, not an optimisation: it is what makes
    // two racing inserts resolve to one winner.
    expect(
      indexes.find(
        (index) => index.unique && index.key?.signature_digest === 1,
      ),
    ).toBeDefined();
    // `expireAfterSeconds: 0` on an explicit date — each writer sets that date
    // PAST the end of its payload's acceptance window, so a row can never expire
    // while the payload it guards is still redeemable.
    expect(
      indexes.find(
        (index) =>
          index.name === 'ttl_telegram_auth_replay' &&
          index.expireAfterSeconds === 0,
      ),
    ).toBeDefined();
  });

  it('returns null on the first redemption and the stored row on every replay', async () => {
    const digest = nextDigest();

    await expect(redeem(digest)).resolves.toBeNull();
    await expect(redeem(digest)).resolves.toMatchObject({
      signature_digest: digest,
    });
    await expect(redeem(digest)).resolves.toMatchObject({
      signature_digest: digest,
    });
    expect(await replayModel.countDocuments({ signature_digest: digest })).toBe(
      1,
    );
  });

  it('keeps distinct payloads independent', async () => {
    // A genuine second login carries a new auth_date and therefore a new hash.
    // Burning one must not burn the other.
    await expect(redeem(nextDigest())).resolves.toBeNull();
    await expect(redeem(nextDigest())).resolves.toBeNull();
  });

  it('admits exactly one winner when the same payload is redeemed concurrently', async () => {
    // The race a read-then-write guard loses: N concurrent submissions of one
    // captured payload. Only the caller that gets `null` mints a session.
    const digest = nextDigest();

    const outcomes = await Promise.allSettled(
      Array.from({ length: 25 }, () => redeem(digest)),
    );

    const winners = outcomes.filter(
      (outcome) => outcome.status === 'fulfilled' && outcome.value === null,
    );
    const refused = outcomes.filter(
      (outcome) =>
        (outcome.status === 'fulfilled' && outcome.value !== null) ||
        (outcome.status === 'rejected' &&
          (outcome.reason as { code?: number })?.code === 11000),
    );

    expect(winners).toHaveLength(1);
    expect(refused).toHaveLength(24);
    expect(await replayModel.countDocuments({ signature_digest: digest })).toBe(
      1,
    );
  });
});
