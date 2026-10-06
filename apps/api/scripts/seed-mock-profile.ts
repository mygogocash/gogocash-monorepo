import 'dotenv/config';
import mongoose, { Model, Types } from 'mongoose';
import { User, UserSchema } from '../src/user/schemas/user.schema';
import {
  Conversion,
  ConversionSchema,
} from '../src/withdraw/schemas/conversion.schema';
import { assertLocalMongoUri } from './seed-local-admin';
import { E2E_CUSTOMER_FIREBASE_ID } from './seed-local-customer';
import { scriptMongoAppNameOption } from '../src/common/mongo-app-name';

/**
 * Fills the local mock customer with a complete, realistic profile so the
 * customer app's account screens render populated instead of blank.
 *
 * Deliberately SEPARATE from `seed-local-customer.ts`: that script is part of
 * the `seed:e2e` chain the cross-system specs run against, and widening the
 * fixture there would change the data those specs assert on. This script only
 * ever touches the one mock user, so running it cannot affect a test fixture
 * that has not opted in by running it.
 *
 * Local-only: `assertLocalMongoUri` refuses any non-loopback MONGO_URI.
 */

/** Marks the conversions this script owns so re-runs replace, never duplicate. */
export const MOCK_PROFILE_CONVERSION_TAG = 'seed-mock-profile';

/** Offer the seeded cashback is attributed to (created by `seed:e2e-fixtures`). */
const MOCK_PROFILE_OFFER_ID = 900_001;

export const MOCK_PROFILE_FIELDS = {
  username: 'E2E Customer',
  mobile: '+66812345678',
  birthdate: '1994-03-18',
  gender: 'female',
  legal_address: '199/42 Sukhumvit Soi 24, Khlong Tan',
  address: '199/42 Sukhumvit Soi 24, Khlong Tan',
  city: 'Khlong Toei',
  state: 'Bangkok',
  zip: '10110',
  country: 'TH',
  email_verified: true,
  referral_code: 'GGCE2E24',
  // credit_score / credit_tier are deliberately NOT seeded. The customer
  // "My Rating Score" screen derives its number from the points ledger, while
  // the admin credit-score page reads these fields against tier bands that no
  // local config document defines — writing a value here would invent a
  // score/tier pairing that contradicts what the app already shows.
} as const;

/**
 * Cashback history behind the wallet balance. Payouts are gross; the wallet
 * shows them net of the seeded 5% system fee (see `seed:e2e-fixtures`).
 */
export const MOCK_PROFILE_CONVERSIONS = [
  { offer_name: 'Lazada TH', payout: 1_250, sale_amount: 25_000, daysAgo: 4 },
  { offer_name: 'Shopee TH', payout: 890, sale_amount: 17_800, daysAgo: 12 },
  { offer_name: 'Agoda', payout: 640, sale_amount: 12_800, daysAgo: 31 },
  {
    offer_name: 'Central Online',
    payout: 375,
    sale_amount: 7_500,
    daysAgo: 58,
  },
] as const;

function daysAgoDate(days: number): Date {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/** Brands the generated history is spread across, so the list reads plausibly. */
const BULK_BRANDS = [
  'Lazada TH',
  'Shopee TH',
  'Agoda',
  'Central Online',
  'JD Central',
  'Booking.com',
  'AliExpress',
  'Watsons',
  'Klook',
  'Foodpanda',
  'NocNoc',
  'Power Buy',
] as const;

/**
 * A long cashback history, for judging the transaction list at volume.
 *
 * The wallet pages at 15 rows and hides its pager below that (`WALLET_TX_PAGE_SIZE`),
 * so a four-row account cannot show the paging at all — which is exactly what the
 * founder needed to see. Opt-in via `--conversions=N`, because the default fixture is
 * deliberately small enough to read at a glance.
 *
 * Deterministic rather than random: a seeded account that reshuffles on every run
 * cannot be compared against a screenshot from ten minutes ago.
 */
function buildBulkConversions(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const brand = BULK_BRANDS[index % BULK_BRANDS.length];
    // Roughly every 3rd day going back, so ~200 rows span about 18 months.
    const daysAgo = 3 + index * 3;
    // 40–1,240 THB in a repeating but non-uniform spread, so amounts do not read as
    // generated and the column has varied widths to lay out.
    const payout = 40 + ((index * 137) % 1_200);
    return {
      offer_name: brand,
      payout,
      sale_amount: payout * 20,
      daysAgo,
    };
  });
}

export type SeedMockProfileResult = {
  userId: string;
  conversionsSeeded: number;
  grossPayoutTHB: number;
};

export async function seedMockProfile(
  mongoUri: string,
  force = false,
  conversionCount?: number,
): Promise<SeedMockProfileResult> {
  assertLocalMongoUri(mongoUri, force);
  await mongoose.connect(
    mongoUri,
    scriptMongoAppNameOption('seed-mock-profile'),
  );

  const UserModel = (mongoose.models[User.name] ||
    mongoose.model(User.name, UserSchema)) as Model<User>;
  const ConversionModel = (mongoose.models[Conversion.name] ||
    mongoose.model(Conversion.name, ConversionSchema)) as Model<Conversion>;

  try {
    const user = await UserModel.findOneAndUpdate(
      { id_firebase: E2E_CUSTOMER_FIREBASE_ID },
      { $set: { ...MOCK_PROFILE_FIELDS } },
      { returnDocument: 'after' },
    );
    if (!user) {
      throw new Error(
        'Mock customer not found. Run `npm run seed:local-customer -w gogocash-api` first.',
      );
    }

    const userId = user._id.toString();

    // Replace rather than append: a second run must not double the balance.
    await ConversionModel.deleteMany({
      user_id: user._id,
      affiliate_remarks: MOCK_PROFILE_CONVERSION_TAG,
    });

    const conversions =
      conversionCount && conversionCount > 0
        ? buildBulkConversions(conversionCount)
        : MOCK_PROFILE_CONVERSIONS;

    await ConversionModel.insertMany(
      conversions.map((entry, index) => ({
        conversion_id: 950_000 + index,
        offer_id: MOCK_PROFILE_OFFER_ID,
        offer_name: entry.offer_name,
        merchant_id: MOCK_PROFILE_OFFER_ID,
        source: 'involve',
        aff_sub1: `user_id:${userId}`,
        user_id: new Types.ObjectId(userId),
        conversion_status: 'approved',
        currency: 'THB',
        payout: entry.payout,
        sale_amount: entry.sale_amount,
        datetime_conversion: daysAgoDate(entry.daysAgo),
        affiliate_remarks: MOCK_PROFILE_CONVERSION_TAG,
      })),
    );

    const grossPayoutTHB = conversions.reduce(
      (total: number, entry) => total + entry.payout,
      0,
    );

    console.log(
      `[seed-mock-profile] filled ${user.email} (${userId}) + ${conversions.length} cashback rows (${grossPayoutTHB} THB gross)`,
    );

    return {
      userId,
      conversionsSeeded: conversions.length,
      grossPayoutTHB,
    };
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error('[seed-mock-profile] MONGO_URI is required');
    process.exit(1);
  }
  const countArg = process.argv
    .find((value) => value.startsWith('--conversions='))
    ?.slice('--conversions='.length);
  seedMockProfile(
    mongoUri,
    process.argv.includes('--force'),
    countArg ? Number(countArg) : undefined,
  ).catch(
    (error: Error) => {
      console.error('[seed-mock-profile]', error.message);
      process.exit(1);
    },
  );
}
