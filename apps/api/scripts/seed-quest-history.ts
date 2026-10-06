import 'dotenv/config';
import mongoose, { Model, Schema, Types } from 'mongoose';

import { assertLocalMongoUri } from './seed-local-admin';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/**
 * Local demo data for the /quest/history screen.
 *
 * WHY THIS EXISTS: the screen renders three things — a leaderboard, the signed-in member's
 * rank, and a per-round points chart — and a fresh local database has none of the records
 * any of them read. Every panel falls back to its empty state, so the layout cannot be
 * reviewed at all. This fills the database, NOT the app: no fixture or mock branch is added
 * to product code, matching how the missing-order claims were seeded.
 *
 * The numbers are invented for layout review. Nothing here should be read as real.
 *
 * WHAT THE SCREEN ACTUALLY NEEDS, and why seeding Points alone is not enough:
 *
 *  - Leaderboard (`GET /point/check-points/:start/:end`) aggregates Points and `$lookup`s
 *    the `conversions` collection, then `$unwind`s WITHOUT `preserveNullAndEmptyArrays` —
 *    so a Point with no matching Conversion is DROPPED. Every leaderboard point seeded
 *    here therefore gets a Conversion whose `datetime_conversion` falls inside the round.
 *  - My rank comes from the same rows, so the signed-in member needs points of their own or
 *    they rank nowhere while everyone else is listed.
 *  - The chart (`GET /point/get-my-point-sum-all-month`) iterates over QUESTS, one bar per
 *    round — not per calendar month. One quest document means one bar, which is why past
 *    rounds are seeded too.
 *
 * Safe by construction: `assertLocalMongoUri` refuses any non-localhost MONGO_URI unless
 * --force is passed, and every write is tagged `SEED_TAG` so --clear can remove exactly
 * what this created and nothing else.
 */

/** Stamped on every document written here, so --clear is surgical. */
const SEED_TAG = 'seed-quest-history';

/** Conversion ids live in a private band, well clear of anything a provider would send. */
const CONVERSION_ID_BASE = 990_000_000;

const SHOPPERS: readonly { username: string; points: readonly number[] }[] = [
  { username: 'Nattapong S.', points: [420, 260, 180] },
  { username: 'Kanya P.', points: [380, 210] },
  { username: 'Somchai T.', points: [300, 155, 90] },
  { username: 'Preeya W.', points: [275, 120] },
  { username: 'Anong K.', points: [190, 85] },
  { username: 'Thanakorn R.', points: [160] },
  { username: 'Malee C.', points: [95, 40] },
  { username: 'Wichai L.', points: [60] },
];

/** The signed-in local customer's own points, so My Rank lands mid-table rather than 1st. */
const CUSTOMER_ROUND_POINTS: readonly number[] = [140, 75, 30];

type LooseDoc = Record<string, unknown>;

function looseModel(name: string, collection: string): Model<LooseDoc> {
  return (mongoose.models[name] ??
    mongoose.model(
      name,
      new Schema({}, { strict: false, collection, timestamps: true }),
    )) as Model<LooseDoc>;
}

/** UTC midnight `days` after `from`, kept inside the round by the caller. */
function dayInside(from: Date, days: number): Date {
  return new Date(from.getTime() + days * 24 * 60 * 60 * 1000);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const force = argv.includes('--force');
  const clearOnly = argv.includes('--clear');
  const mongoUri = process.env.MONGO_URI;

  if (!mongoUri) {
    throw new Error('MONGO_URI is required');
  }
  assertLocalMongoUri(mongoUri, force);

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('seed-quest-history'),
  );

  const Users = looseModel('SeedUser', 'users');
  const Points = looseModel('SeedPoint', 'points');
  const Conversions = looseModel('SeedConversion', 'conversions');
  const Quests = looseModel('SeedQuest', 'quests');

  try {
    // Always clear first: re-running must not stack a second set of rows on top of the
    // first, which would silently double every score on the board.
    const removed = {
      points: (await Points.deleteMany({ seed_tag: SEED_TAG })).deletedCount,
      conversions: (await Conversions.deleteMany({ seed_tag: SEED_TAG }))
        .deletedCount,
      users: (await Users.deleteMany({ seed_tag: SEED_TAG })).deletedCount,
      quests: (await Quests.deleteMany({ seed_tag: SEED_TAG })).deletedCount,
    };

    if (clearOnly) {
      console.log(JSON.stringify({ ok: true, cleared: removed }, null, 2));
      return;
    }

    const liveQuest = await Quests.findOne({ status: 'open' })
      .sort({ start_date: -1 })
      .lean<{ _id: unknown; start_date: Date; end_date: Date } | null>();
    if (!liveQuest) {
      throw new Error(
        'No open quest found. Seed or open a quest round first — this script fills an existing round, it does not invent the live one.',
      );
    }

    const roundStart = new Date(liveQuest.start_date);
    const roundEnd = new Date(liveQuest.end_date);

    // The signed-in local customer. Seeded by `seed:local-customer`; this script only
    // adds points to whoever is already there rather than creating a second account.
    const customer = await Users.findOne({
      email: 'e2e.customer@gogocash.co',
    }).lean<{ _id: Types.ObjectId } | null>();
    if (!customer) {
      throw new Error(
        'Local customer not found. Run `npm run seed:local-customer` first — My Rank has to belong to the account you sign in as.',
      );
    }

    let conversionId = CONVERSION_ID_BASE;
    const pointDocs: LooseDoc[] = [];
    const conversionDocs: LooseDoc[] = [];

    /** One scored purchase: a Point plus the Conversion the leaderboard joins it to. */
    const award = (userId: Types.ObjectId, point: number, when: Date) => {
      conversionId += 1;
      conversionDocs.push({
        conversion_id: conversionId,
        offer_id: 9001,
        offer_name: 'Demo Partner',
        merchant_id: 9001,
        conversion_status: 'approved',
        datetime_conversion: when,
        currency: 'THB',
        sale_amount: point * 10,
        payout: point,
        user_id: userId,
        seed_tag: SEED_TAG,
      });
      pointDocs.push({
        user_id: userId,
        conversion_id: conversionId,
        point,
        type: 'add',
        action: 'purchase',
        createdAt: when,
        updatedAt: when,
        seed_tag: SEED_TAG,
      });
    };

    // --- Shoppers on the live leaderboard -----------------------------------------
    const shopperUsers = await Users.insertMany(
      SHOPPERS.map((shopper, index) => ({
        email: `demo.shopper.${index + 1}@gogocash.local`,
        username: shopper.username,
        // Firebase ids are unique per account; a demo-only prefix keeps these clear of
        // anything a real sign-in could produce.
        id_firebase: `${SEED_TAG}-${index + 1}`,
        provider: SEED_TAG,
        country: 'TH',
        seed_tag: SEED_TAG,
      })),
    );

    shopperUsers.forEach((user, index) => {
      SHOPPERS[index].points.forEach((point, order) => {
        award(user._id as Types.ObjectId, point, dayInside(roundStart, order + 1));
      });
    });

    CUSTOMER_ROUND_POINTS.forEach((point, order) => {
      award(customer._id, point, dayInside(roundStart, order + 2));
    });

    // --- Past rounds, so the chart has more than one bar --------------------------
    // The chart draws one bar per QUEST, and the month chips query calendar windows that
    // need a covering quest to resolve against. Three closed rounds give both.
    const pastRounds = [0, 1, 2].map((back) => {
      const start = new Date(roundStart);
      start.setUTCMonth(start.getUTCMonth() - (back + 1));
      start.setUTCDate(1);
      const end = new Date(start);
      end.setUTCMonth(end.getUTCMonth() + 1);
      end.setUTCDate(0);
      return { start, end };
    });

    const pastQuests = await Quests.insertMany(
      pastRounds.map((round) => ({
        status: 'close',
        start_date: round.start,
        end_date: round.end,
        tasks: [],
        seed_tag: SEED_TAG,
      })),
    );

    // The customer's own history, one bar per closed round. Descending so the chart shows
    // a shape rather than a flat row of equal bars.
    [610, 430, 240].forEach((point, index) => {
      award(customer._id, point, dayInside(pastRounds[index].start, 3));
    });

    await Conversions.insertMany(conversionDocs);
    await Points.insertMany(pointDocs);

    console.log(
      JSON.stringify(
        {
          ok: true,
          cleared: removed,
          seeded: {
            shoppers: shopperUsers.length,
            pastRounds: pastQuests.length,
            points: pointDocs.length,
            conversions: conversionDocs.length,
          },
          liveRound: {
            start: roundStart.toISOString().slice(0, 10),
            end: roundEnd.toISOString().slice(0, 10),
          },
          note: 'Local demo data for layout review. Remove with --clear.',
        },
        null,
        2,
      ),
    );
  } finally {
    await mongoose.disconnect();
  }
}

void main().catch((error: unknown) => {
  console.error(
    JSON.stringify({
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  process.exitCode = 1;
});
