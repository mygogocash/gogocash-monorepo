/**
 * Seed the App Store / Play review demo account.
 *
 * ## Why this script exists and why it is not `seed-local-customer`
 *
 * Apple rejected 1.0 (20) under guideline 2.1(a): the reviewer could not access
 * the app and asked for a demo account "with pre-populated content". Every other
 * customer seed in this directory is guarded by `assertLocalMongoUri` and refuses
 * to run anywhere but localhost, by design. A review account is the one case that
 * has to exist in PRODUCTION, because the reviewer signs in on a real device
 * against the live API.
 *
 * ## The part that is not this script's job
 *
 * `POST /auth/sign-in` — the legacy email+password endpoint — is retired and
 * always returns 401. The live path is `POST /auth/log-in`, which takes Firebase
 * evidence, so the email and password the reviewer types are verified by
 * **Firebase Authentication**, not by this database.
 *
 * A Mongo row alone therefore CANNOT be signed into, and seeding one without the
 * matching Firebase user would produce an account that looks correct in the
 * database and fails at the login screen — which is the exact rejection this is
 * meant to clear. Create the Firebase user FIRST (Firebase console → Auth → Add
 * user, email + password), then pass its UID here.
 *
 * ## Safety posture
 *
 * Dry run by default; `--apply` writes. Every document it creates carries
 * `DEMO_MARKER`, it only ever matches on the demo UID, and it will not modify a
 * user it did not create. Re-running is idempotent: conversions are upserted on a
 * deterministic `conversion_id`, so a second run repairs rather than duplicates.
 *
 * Usage:
 *   APP_REVIEW_DEMO_FIREBASE_UID=... APP_REVIEW_DEMO_EMAIL=... \
 *     node -r ./scripts/register-swc-runtime.cjs scripts/seed-app-review-demo.ts
 *   ... same, with --apply, to write.
 *
 * Credentials are read from the environment, never from argv, so the UID and
 * email never land in shell history or a process listing.
 */

import 'dotenv/config';
import mongoose, { Model } from 'mongoose';

import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/** Stamped on every document this script creates, so it is greppable and reversible. */
const DEMO_MARKER = 'app-review-demo';

/**
 * The demo account is placed in the home market deliberately.
 *
 * The offer catalogue is filtered by market. A reviewer on a device outside
 * Thailand sees a materially smaller catalogue, and an almost-empty Home tab is
 * indistinguishable from a broken app — a second plausible cause of the same
 * 2.1(a) rejection. Pinning the account to TH removes that variable.
 */
const DEMO_MARKET = 'TH';

/**
 * Conversion IDs are derived from this base rather than generated, so a re-run
 * upserts the same five rows instead of appending five more. Chosen far above the
 * provider ID range so a demo row can never collide with a real one.
 */
const DEMO_CONVERSION_ID_BASE = 990_000_001;

type DemoConversion = {
  offset: number;
  offer_name: string;
  conversion_status: 'paid' | 'approved' | 'pending';
  sale_amount: number;
  payout: number;
  daysAgo: number;
};

/**
 * Mixed states on purpose. Apple asks to verify "all the features"; a wallet
 * showing only one status cannot demonstrate the cashback lifecycle the app is
 * built around. `paid` and `approved` give a non-zero balance to withdraw
 * against, `pending` shows the tracking state most real cashback sits in.
 */
const DEMO_CONVERSIONS: DemoConversion[] = [
  {
    offset: 0,
    offer_name: 'Demo Store — Electronics',
    conversion_status: 'paid',
    sale_amount: 2500,
    payout: 125,
    daysAgo: 45,
  },
  {
    offset: 1,
    offer_name: 'Demo Store — Fashion',
    conversion_status: 'approved',
    sale_amount: 1800,
    payout: 90,
    daysAgo: 21,
  },
  {
    offset: 2,
    offer_name: 'Demo Store — Groceries',
    conversion_status: 'approved',
    sale_amount: 950,
    payout: 47,
    daysAgo: 12,
  },
  {
    offset: 3,
    offer_name: 'Demo Store — Travel',
    conversion_status: 'pending',
    sale_amount: 6400,
    payout: 320,
    daysAgo: 5,
  },
  {
    offset: 4,
    offer_name: 'Demo Store — Beauty',
    conversion_status: 'pending',
    sale_amount: 700,
    payout: 35,
    daysAgo: 2,
  },
];

export type SeedAppReviewDemoOptions = {
  apply: boolean;
  firebaseUid: string;
  email: string;
  /** Injected so the seeded history is deterministic and testable. */
  now: Date;
};

export function parseSeedAppReviewDemoOptions(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  now: Date,
): SeedAppReviewDemoOptions {
  // `--dry-run` beats `--apply`: an operator passing both is contradicting
  // themselves, and ambiguity must not resolve to the writing reading. Same rule
  // as every other production script here.
  const apply = argv.includes('--apply') && !argv.includes('--dry-run');

  const firebaseUid = env.APP_REVIEW_DEMO_FIREBASE_UID?.trim();
  const email = env.APP_REVIEW_DEMO_EMAIL?.trim();

  if (!firebaseUid) {
    throw new Error(
      'APP_REVIEW_DEMO_FIREBASE_UID is required. Create the user in Firebase ' +
        'Authentication first — the app signs in through Firebase, so a Mongo ' +
        'row alone cannot be logged into.',
    );
  }
  if (!email) {
    throw new Error('APP_REVIEW_DEMO_EMAIL is required.');
  }

  return { apply, firebaseUid, email, now };
}

/** What the run will do, resolved before anything is written. */
export type SeedAppReviewDemoPlan = {
  user: {
    action: 'insert' | 'update';
    email: string;
    market: string;
  };
  conversions: {
    conversion_id: number;
    offer_name: string;
    conversion_status: string;
    payout: number;
  }[];
  /** Sum of payouts that will read as spendable balance. */
  withdrawableTotal: number;
};

export function planAppReviewDemo(
  options: SeedAppReviewDemoOptions,
  userExists: boolean,
): SeedAppReviewDemoPlan {
  return {
    user: {
      action: userExists ? 'update' : 'insert',
      email: options.email,
      market: DEMO_MARKET,
    },
    conversions: DEMO_CONVERSIONS.map((row) => ({
      conversion_id: DEMO_CONVERSION_ID_BASE + row.offset,
      offer_name: row.offer_name,
      conversion_status: row.conversion_status,
      payout: row.payout,
    })),
    withdrawableTotal: DEMO_CONVERSIONS.filter(
      (row) =>
        row.conversion_status === 'paid' ||
        row.conversion_status === 'approved',
    ).reduce((sum, row) => sum + row.payout, 0),
  };
}

async function main(): Promise<void> {
  const options = parseSeedAppReviewDemoOptions(
    process.argv.slice(2),
    process.env,
    new Date(),
  );

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    throw new Error('MONGO_URI is required');
  }

  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('seed-app-review-demo'),
  );
  const UserModel = (mongoose.models[User.name] ||
    mongoose.model(User.name, UserSchema)) as Model<User>;
  const ConversionModel = (mongoose.models[Conversion.name] ||
    mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;

  try {
    const existing = await UserModel.findOne({
      id_firebase: options.firebaseUid,
    }).lean();

    // Refuse to adopt an account this script did not create. Without this, a
    // mistyped UID would rewrite a real member's market and mint conversions
    // against their wallet.
    if (
      existing &&
      (existing as { provider?: string }).provider !== DEMO_MARKER
    ) {
      throw new Error(
        `Refusing to modify existing user ${String(
          (existing as { _id?: unknown })._id,
        )}: it was not created by this script (provider is not "${DEMO_MARKER}"). ` +
          'Check APP_REVIEW_DEMO_FIREBASE_UID.',
      );
    }

    const plan = planAppReviewDemo(options, Boolean(existing));

    console.log('[seed-app-review-demo] plan');
    console.log(`  mode              ${options.apply ? 'APPLY' : 'DRY RUN'}`);
    console.log(`  user              ${plan.user.action} ${plan.user.email}`);
    console.log(`  market            ${plan.user.market}`);
    console.log(`  conversions       ${plan.conversions.length}`);
    for (const row of plan.conversions) {
      console.log(
        `    ${row.conversion_id}  ${row.conversion_status.padEnd(8)} ` +
          `${String(row.payout).padStart(5)}  ${row.offer_name}`,
      );
    }
    console.log(`  withdrawable      ${plan.withdrawableTotal} THB`);

    if (!options.apply) {
      console.log('[seed-app-review-demo] dry run — nothing written');
      return;
    }

    const user = await UserModel.findOneAndUpdate(
      { id_firebase: options.firebaseUid },
      {
        $set: {
          id_firebase: options.firebaseUid,
          email: options.email,
          username: 'App Review',
          provider: DEMO_MARKER,
          country: DEMO_MARKET,
          market: DEMO_MARKET,
          // Registration terms evidence. The sign-in screen requires both
          // consents before its button enables; recording them here means the
          // reviewer is not bounced back into a re-acceptance flow.
          terms_version_accepted: '2.2',
          terms_accepted_at: options.now,
        },
      },
      { upsert: true, returnDocument: 'after' },
    );

    if (!user) {
      throw new Error('User upsert returned nothing');
    }

    const userId = user._id;

    for (const row of DEMO_CONVERSIONS) {
      const conversionId = DEMO_CONVERSION_ID_BASE + row.offset;
      const occurredAt = new Date(
        options.now.getTime() - row.daysAgo * 24 * 60 * 60 * 1000,
      );

      await ConversionModel.updateOne(
        { conversion_id: conversionId },
        {
          $set: {
            conversion_id: conversionId,
            user_id: userId,
            // Attribution key. The reconciliation reads this, so a demo row that
            // omits it would sit unattributed and never reach the wallet.
            aff_sub1: `user_id:${userId.toString()}`,
            offer_id: 0,
            offer_name: row.offer_name,
            merchant_id: 0,
            source: DEMO_MARKER,
            market: DEMO_MARKET,
            currency: 'THB',
            conversion_status: row.conversion_status,
            sale_amount: row.sale_amount,
            payout: row.payout,
            base_payout: row.payout,
            bonus_payout: 0,
            datetime_conversion: occurredAt,
            affiliate_remarks: 'App Store / Play review demo data',
          },
        },
        { upsert: true },
      );
    }

    console.log(
      `[seed-app-review-demo] applied — user ${userId.toString()}, ` +
        `${DEMO_CONVERSIONS.length} conversions, ` +
        `${plan.withdrawableTotal} THB withdrawable`,
    );
  } finally {
    await mongoose.disconnect();
  }
}

// Only run when invoked directly, so the exported planners stay unit-testable.
if (require.main === module) {
  main().catch((error: unknown) => {
    console.error('[seed-app-review-demo]', error);
    process.exitCode = 1;
  });
}
