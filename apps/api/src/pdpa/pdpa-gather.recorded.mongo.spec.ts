import { HttpException } from '@nestjs/common';
import mongoose, { Types, type Connection, type Model } from 'mongoose';
import path from 'node:path';
import { inspect } from 'node:util';

import {
  Membership,
  MembershipSchema,
} from 'src/admin/membership/schemas/membership.schema';
import {
  CommerceOrder,
  CommerceOrderSchema,
} from 'src/catalog/schemas/order.schema';
import {
  GoGoPassEnrollmentPermit,
  GoGoPassEnrollmentPermitSchema,
} from 'src/customer-billing/schemas/gogopass-enrollment-permit.schema';
import {
  GototrackActivationEvent,
  GototrackActivationEventSchema,
} from 'src/gototrack/schemas/gototrack-activation-event.schema';
import {
  GototrackUserSettings,
  GototrackUserSettingsSchema,
} from 'src/gototrack/schemas/gototrack-user-settings.schema';
import {
  AffiliateMintReservation,
  AffiliateMintReservationSchema,
} from 'src/involve/schemas/affiliate-mint-reservation.schema';
import { Deeplink, DeeplinkSchema } from 'src/involve/schemas/deeplink.schema';
import {
  TermsAcceptance,
  TermsAcceptanceSchema,
} from 'src/legal-documents/schemas/terms-acceptance.schema';
import {
  TermsDecision,
  TermsDecisionSchema,
} from 'src/legal-documents/schemas/terms-decision.schema';
import {
  FavoriteOffer,
  FavoriteOfferSchema,
} from 'src/offer/schemas/favorite-offer.schema';
import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { Point, PointSchema } from 'src/point/schemas/point.schema';
import {
  SocialReward,
  SocialRewardSchema,
} from 'src/point/schemas/social-reward.schema';
import {
  SpendCategory,
  SpendCategorySchema,
} from 'src/spend-data/schemas/spend-category.schema';
import { SpendTx, SpendTxSchema } from 'src/spend-data/schemas/spend-tx.schema';
import {
  SpendWallet,
  SpendWalletSchema,
} from 'src/spend-data/schemas/spend-wallet.schema';
import { captureEveryLog } from 'src/test-support/capture-every-log';
import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';
import { createFailingView } from 'src/test-support/mongo-port-contract';
import { pdpaMongoCommands } from 'src/test-support/pdpa-recorded-commands';
import { callLog, type EffectSource } from 'src/test-support/recorded-response';
import { recordedServiceCalls } from 'src/test-support/recorded-service-call';
import { pdpaStoredWithdraw } from 'src/test-support/stored-withdraw';
import {
  UserMyCashback,
  UserMyCashbackSchema,
} from 'src/user/schemas/user-my-cashback.schema';
import { User, UserSchema } from 'src/user/schemas/user.schema';
import {
  WithdrawMethod,
  WithdrawMethodSchema,
} from 'src/withdraw/schemas/withdrawMethod.schema';
import { Withdraw, WithdrawSchema } from 'src/withdraw/schemas/withdraw.schema';

import { MongoPdpaGatherAdapter } from './pdpa-gather.mongo.adapter';
import { PdpaGatherService } from './pdpa-gather.service';

/**
 * #6399 Part 4. `PdpaGatherService.gatherForUser`, the s.30 data export's
 * gather, recorded on the code before its 20 reads move behind the
 * data-access layer: the call, the bundle or the rejection, every log call,
 * the member-data services' calls, and the driver commands on the 20
 * collections. The rows are synthetic. Every filter has a decoy row: another
 * member's row, a member id stored as the other type (text where the read
 * sends an ObjectId, an ObjectId where it sends text), and for the manual
 * activations a row of another source.
 *
 * The bundle is recorded as JSON, the form the export writes to `data.json`.
 * The commands are recorded twice: summarised (`commands`) and whole
 * (`commandTexts`, every field the driver sent but `$db`, `lsid`,
 * `$clusterTime` and `txnNumber`, as JSON text, so a changed key order, a
 * projection, a limit, a sort or an added `maxTimeMS` fails). The reads run
 * at once, so their start order is not a promise of the service: each step's
 * commands are sorted by collection.
 *
 * The eight member-data services of other modules are stand-ins that record
 * their arguments, so a step shows each one still gets the member id, and the
 * campaign inbox the member's own locale. Step 02 leaves them out, as a
 * module without them would.
 *
 * Not recorded here: a store failure on one of the 19 section reads. They run
 * in one `Promise.all`, so the failure rejects while the other reads are still
 * in flight and the command list would depend on timing. The unit spec, the
 * port contract and the old-versus-new probe of #6399 Part 4 cover it.
 */
const MEMBER = '665f0c0ffee0000000006399';
const OTHER = '665f0c0ffee0000000006398';
const M = new Types.ObjectId(MEMBER);
const O = new Types.ObjectId(OTHER);
const id = (n: number) =>
  new Types.ObjectId(`665f0c0ffee00000000${String(n).padStart(5, '0')}`);
const day = (d: number) => new Date(Date.UTC(2026, 9, d, 3, 0, 0));

const COLLECTIONS = [
  'users',
  'usermycashbacks',
  'withdrawmethods',
  'withdraws',
  'favoriteoffers',
  'missionorders',
  'points',
  'socialrewards',
  'deeplinks',
  'affiliate_mint_reservations',
  'gogosense_activation_events',
  'gogosense_user_settings',
  'terms_acceptances',
  'terms_decisions',
  'memberships',
  'gogopass_enrollment_permits',
  'spend_wallets',
  'spend_categories',
  'spend_txs',
  'commerce_orders',
  'users_failing',
] as const;
const DROPPED_FIELDS = new Set(['$db', 'lsid', '$clusterTime', 'txnNumber']);

const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

const memberDataCalls = callLog();

type Models = {
  user: Model<User>;
  myCashback: Model<UserMyCashback>;
  withdrawMethod: Model<WithdrawMethod>;
  withdraw: Model<Withdraw>;
  favoriteOffer: Model<FavoriteOffer>;
  missionOrder: Model<MissionOrder>;
  point: Model<Point>;
  socialReward: Model<SocialReward>;
  deeplink: Model<Deeplink>;
  affiliateMintReservation: Model<AffiliateMintReservation>;
  gototrackActivationEvent: Model<GototrackActivationEvent>;
  gototrackSettings: Model<GototrackUserSettings>;
  termsAcceptance: Model<TermsAcceptance>;
  termsDecision: Model<TermsDecision>;
  membership: Model<Membership>;
  enrollmentPermit: Model<GoGoPassEnrollmentPermit>;
  spendWallet: Model<SpendWallet>;
  spendCategory: Model<SpendCategory>;
  spendTx: Model<SpendTx>;
  commerceOrder: Model<CommerceOrder>;
};

/** The eight member-data services, each recording what it was asked. */
function memberDataStandIns() {
  const section =
    (name: string, answer: Record<string, unknown>) =>
    async (...args: unknown[]) => {
      memberDataCalls.record(name, ...args);
      return answer;
    };
  return {
    supportInbox: {
      gatherForUser: section('supportInbox', {
        supportThreads: [{ standIn: 'support thread' }],
        supportMessages: [{ standIn: 'support message' }],
      }),
    },
    playIntegrity: {
      gatherForUser: section('playIntegrity', {
        playIntegrityChallenges: [{ standIn: 'challenge' }],
        playIntegrityVerdicts: [{ standIn: 'verdict' }],
      }),
    },
    savedItems: {
      gatherForUser: section('savedItems', {
        savedItems: [{ standIn: 'saved item' }],
      }),
    },
    campaignInbox: {
      gatherForUser: section('campaignInbox', {
        campaignUpdates: [{ standIn: 'campaign update' }],
        campaignUpdatesReadState: { standIn: 'read state' },
      }),
    },
    dailyCheckin: {
      gatherForUser: section('dailyCheckin', {
        dailyCheckins: [{ standIn: 'check-in' }],
      }),
    },
    trackingTap: {
      gatherForUser: section('trackingTap', {
        trackingTaps: [{ standIn: 'tap' }],
      }),
    },
    goGoPassBilling: {
      gatherForUser: section('goGoPassBilling', {
        goGoPassBilling: [{ standIn: 'billing event' }],
      }),
    },
    memberSignIns: {
      gatherForUser: section('memberSignIns', {
        signIns: [{ standIn: 'sign-in' }],
      }),
    },
  };
}

/**
 * The service over the models: the one place the move edits. `standIns`
 * false builds it without the member-data services.
 */
function gatherService(models: Models, standIns = true): PdpaGatherService {
  const data = standIns ? memberDataStandIns() : undefined;
  return new PdpaGatherService(
    new MongoPdpaGatherAdapter(
      models.user as never,
      models.myCashback as never,
      models.withdrawMethod as never,
      models.withdraw as never,
      models.favoriteOffer as never,
      models.missionOrder as never,
      models.point as never,
      models.socialReward as never,
      models.deeplink as never,
      models.affiliateMintReservation as never,
      models.gototrackActivationEvent as never,
      models.gototrackSettings as never,
      models.termsAcceptance as never,
      models.termsDecision as never,
      models.membership as never,
      models.enrollmentPermit as never,
      models.spendWallet as never,
      models.spendCategory as never,
      models.spendTx as never,
      models.commerceOrder as never,
    ),
    data?.supportInbox as never,
    data?.playIntegrity as never,
    data?.savedItems as never,
    data?.campaignInbox as never,
    data?.dailyCheckin as never,
    data?.trackingTap as never,
    data?.goGoPassBilling as never,
    data?.memberSignIns as never,
  );
}

function rejectionOf(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  const err = error as { name?: string; code?: unknown };
  return {
    name: err.name ?? 'Error',
    code: typeof err.code === 'number' ? err.code : null,
  };
}

async function settle(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { resolved: await run() };
  } catch (error) {
    return { rejected: rejectionOf(error) };
  }
}

/** The rows a source collected, sorted by collection, then by their text. */
function sortedByCollection(source: EffectSource): EffectSource {
  const key = (row: unknown): string =>
    typeof row === 'string'
      ? row
      : `${String((row as { collection?: unknown }).collection)} ${JSON.stringify(row)}`;
  return {
    begin: () => source.begin(),
    end: async () => {
      const rows = (await source.end()) as unknown[];
      return [...rows].sort((a, b) => (key(a) < key(b) ? -1 : 1));
    },
  };
}

/** The command as it went out, minus the fields that change on every run. */
function commandText(command: Record<string, unknown>): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(command)) {
    if (DROPPED_FIELDS.has(key)) continue;
    kept[key] = value instanceof Map ? Object.fromEntries(value) : value;
  }
  return JSON.stringify(kept, function (this: unknown, key, value: unknown) {
    const raw = (this as Record<string, unknown>)[key];
    if (raw instanceof Date) return { $date: raw.toISOString() };
    if (raw instanceof Map) return Object.fromEntries(raw);
    if (raw instanceof RegExp) return { $regex: raw.source, $flags: raw.flags };
    if ((raw as { _bsontype?: string } | null)?._bsontype === 'ObjectId') {
      return { $oid: String(raw) };
    }
    return value;
  });
}

/**
 * Every command on the recorded collections as JSON text. The collection is
 * the value of the command's own name (`find: 'withdraws'`), so a write or a
 * count on one of them is caught too.
 */
function wholeCommands(connection: () => Connection): EffectSource {
  const seen: string[] = [];
  const names = new Set<string>(COLLECTIONS);
  let listener:
    | ((event: {
        commandName: string;
        command: Record<string, unknown>;
      }) => void)
    | undefined;
  return {
    begin() {
      seen.length = 0;
      const client = connection().getClient();
      if (listener) client.off('commandStarted', listener);
      listener = (event) => {
        const target = event.command[event.commandName];
        if (typeof target === 'string' && names.has(target)) {
          seen.push(commandText(event.command));
        }
      };
      client.on('commandStarted', listener);
    },
    end() {
      if (listener) {
        connection().getClient().off('commandStarted', listener);
        listener = undefined;
      }
      return seen.splice(0);
    },
  };
}

/** Every Nest level and `console` call during a step, dumped at depth 10. */
function everyLogCall(): EffectSource {
  let capture: ReturnType<typeof captureEveryLog> | undefined;
  return {
    begin() {
      capture?.restore();
      capture = captureEveryLog();
    },
    end() {
      const calls = (capture?.calls ?? []).map((call) => ({
        via: call.via,
        args: call.args.map((arg) => inspect(arg, { depth: 10 })),
      }));
      capture?.restore();
      capture = undefined;
      return calls;
    },
  };
}

describeLocalMongo(
  'PDPA gather, recorded calls before its reads move (#6399 Part 4)',
  () => {
    jest.setTimeout(120_000);
    let connection: Connection;
    let models: Models;
    let userDown: Model<User>;

    const conn = () => connection;
    const replay = recordedServiceCalls(
      path.join(__dirname, '../test-support/recorded/pdpa-gather'),
      {
        effects: {
          logs: everyLogCall(),
          memberData: memberDataCalls.source,
          commands: sortedByCollection(pdpaMongoCommands(conn, COLLECTIONS)),
          commandTexts: sortedByCollection(wholeCommands(conn)),
        },
      },
    );

    const store = (name: string, rows: Record<string, unknown>[]) =>
      connection.collection(name).insertMany(rows as never);

    async function clear(): Promise<void> {
      for (const name of COLLECTIONS) {
        if (name === 'users_failing') continue;
        await connection.collection(name).deleteMany({});
      }
    }

    /** The member, another member, and a row of each kind in every section. */
    async function storeEverySection(): Promise<void> {
      await store('users', [
        {
          _id: O,
          email: 'other@example.test',
          username: 'other',
          mycashback_linked_ids: [id(903)],
          locale: 'en',
          createdAt: day(1),
          updatedAt: day(1),
          __v: 0,
        },
        {
          _id: M,
          email: 'seeker@example.test',
          username: 'seeker',
          mobile: '+66000000001',
          address: '1 Example Road',
          birthdate: '1990-01-01',
          gender: 'F',
          country: 'TH',
          id_card: 'legacy-card-recorded',
          passport: 'legacy-passport-recorded',
          legal_address: '2 Example Road',
          state: 'Bangkok',
          city: 'Bangkok',
          zip: '10110',
          email_mcb: 'mcb@example.test',
          avatar_url: 'https://cdn.example.test/avatar.png',
          id_firebase: 'firebase-recorded',
          id_twitter: '',
          id_telegram: 'telegram-recorded',
          id_line: 'line-recorded',
          id_crossmint: '',
          consent: { marketing_communications: true },
          wallet_frozen: true,
          wallet_frozen_at: day(2),
          credit_score: 10,
          credit_tier: 'none',
          privilege: 'standard',
          referral_code: 'REFREC1',
          referred_by: O,
          revenuecat_app_user_id: '00000000-0000-4000-8000-000000006399',
          provider: 'password',
          email_verified: true,
          email_undeliverable_at: day(3),
          email_undeliverable_reason: 'hard_bounce',
          email_undeliverable_fingerprint: 'must-not-export',
          email_undeliverable_cleared_at: day(4),
          locale: 'th',
          mycashback_linked_ids: [id(901), id(902).toHexString()],
          withdraw_lock_seq: 7,
          createdAt: day(1),
          updatedAt: day(5),
          __v: 3,
        },
      ]);
      await store('usermycashbacks', [
        {
          _id: id(903),
          buyerId: 'buyer-other',
          email: 'other@example.test',
        },
        {
          _id: id(901),
          buyerId: 'buyer-a',
          buyerToken: 'SECRET-TOKEN-A',
          withdrawalPassword: 'SECRET-PASSWORD-A',
          email: 'seeker@example.test',
          phoneNumber: '+66000000001',
          balance: [{ amount: 10, currency: 'THB' }],
        },
        {
          _id: id(902),
          buyerId: 'buyer-b',
          buyerToken: 'SECRET-TOKEN-B',
          email: 'seeker-b@example.test',
        },
      ]);
      // Text member ids first: a read that sent text would find them first.
      const owned = (n: number, extra: Record<string, unknown>) => [
        { _id: id(n), user_id: MEMBER, ...extra, decoy: 'member id as text' },
        { _id: id(n + 1), user_id: O, ...extra, decoy: 'another member' },
        {
          _id: id(n + 2),
          user_id: M,
          ...extra,
          createdAt: day(6),
          updatedAt: day(7),
          __v: 0,
        },
      ];
      await store(
        'withdrawmethods',
        owned(1000, {
          bank_name: 'SCB',
          account_no: '000-0-00001-0',
          account_name: 'Seeker Example',
          sort_code: 'none',
        }),
      );
      await store('withdraws', [
        pdpaStoredWithdraw({ _id: id(1100), user_id: MEMBER }),
        pdpaStoredWithdraw({ _id: id(1101), user_id: O }),
        pdpaStoredWithdraw({ _id: id(1102), user_id: M }),
      ]);
      await store('favoriteoffers', owned(1200, { offer_id: id(1299) }));
      await store('missionorders', [
        { _id: id(1300), user_id: MEMBER, order_id: 'decoy-text' },
        { _id: id(1301), user_id: O, order_id: 'decoy-other' },
        {
          _id: id(1302),
          user_id: M,
          offer_id: id(1399),
          customer_snapshot: {
            name: 'Claim Seeker',
            email: 'seeker@example.test',
            phone: '+66000000001',
          },
          offer_snapshot: {
            source: 'involve',
            provider_offer_id: 5031,
            name: 'Example Store',
          },
          order_id: 'ord-recorded-1',
          order_amount: 100,
          currency: 'THB',
          purchase_date: day(8),
          remarks: 'Missing conversion',
          evidence_refs: ['private://missing-orders/recorded.jpg'],
          status: 'investigating',
          assigned_to: 'private-admin-id',
          notes: [
            {
              admin_name: 'Ops',
              text: 'Asked the partner',
              created_at: day(9),
            },
          ],
          resolution_note: 'Paid by the partner',
          schema_version: 2,
          createdAt: day(8),
          updatedAt: day(9),
        },
      ]);
      await store('points', owned(1400, { point: 25, type: 'quest' }));
      await store(
        'socialrewards',
        owned(1500, { quest_id: 'quest-recorded', reward: 5 }),
      );
      await store(
        'deeplinks',
        owned(1600, {
          offer_id: 5031,
          deeplink: 'https://track.example.test/d',
        }),
      );
      await store('affiliate_mint_reservations', [
        { _id: 'mint-text', user_id: MEMBER, status: 'committed' },
        { _id: 'mint-other', user_id: O, status: 'committed' },
        {
          _id: 'mint-member',
          source: 'involve',
          user_id: M,
          offer_id: 5031,
          merchant_id: 103877,
          destination_hash: 'secret-internal-hash',
          destination_url: 'https://merchant.example.test/?coupon=SAVE',
          status: 'committed',
          owner_token: 'secret-owner-fence',
          attempt_token: 'secret-attempt-fence',
          tracked_deeplink: 'https://track.example.test/safe',
          provider_started_at: day(10),
          provider_succeeded_at: day(10),
          committed_at: day(10),
          lease_expires_at: day(11),
          created_at: day(10),
          updated_at: day(10),
        },
      ]);
      await store('gogosense_activation_events', [
        {
          _id: id(1700),
          user_id: M,
          source: 'shop_detail_manual',
          decoy: 'member id as an ObjectId',
        },
        {
          _id: id(1701),
          user_id: MEMBER,
          source: 'shop_detail',
          decoy: 'another source',
        },
        {
          _id: id(1702),
          user_id: OTHER,
          source: 'shop_detail_manual',
          decoy: 'another member',
        },
        {
          _id: id(1703),
          user_id: MEMBER,
          offer_id: 116955730846111,
          merchant_id: '116955730846111',
          provider_offer_id: 4648,
          provider_merchant_id: 103494,
          source: 'shop_detail_manual',
          deeplink: 'https://invl.example.test/manual',
          expires_at: day(20),
          createdAt: day(12),
          updatedAt: day(12),
        },
      ]);
      await store('gogosense_user_settings', [
        { _id: id(1800), user_id: M, enabled: false, decoy: 'ObjectId id' },
        { _id: id(1801), user_id: OTHER, enabled: false },
        {
          _id: id(1802),
          user_id: MEMBER,
          enabled: true,
          createdAt: day(13),
          updatedAt: day(13),
          __v: 0,
        },
      ]);
      await store(
        'terms_acceptances',
        owned(1900, {
          version: '2.2',
          content_sha256: 'a'.repeat(64),
          accepted_at: day(14),
          source: 'registration',
          ip_hash: 'not-exported',
        }),
      );
      await store(
        'terms_decisions',
        owned(2000, {
          version: '2.2',
          content_sha256: 'b'.repeat(64),
          decision: 'not_now',
          decided_at: day(15),
          source: 'reauthentication_notice',
        }),
      );
      await store('memberships', [
        { _id: id(2100), user_id: MEMBER, status: 'expired' },
        { _id: id(2101), user_id: O, status: 'active' },
        {
          _id: id(2102),
          user_id: M,
          tier_id: id(2199),
          source: 'revenuecat',
          status: 'active',
          start_date: day(1),
          end_date: day(31),
          original_purchase_at: day(1),
          last_verified_at: day(16),
          provider_app_user_id: '00000000-0000-4000-8000-000000006399',
          provider_entitlement_id: 'gogopass',
          provider_product_id: 'gogopass_monthly_thb',
          provider_store: 'play_store',
          provider_environment: 'production',
          provider_status: 'active',
          provider_management_url:
            'https://play.example.test/store/account/subscriptions',
          provider_snapshot_sha256: 'must-not-export',
          will_renew: true,
          provider_entitlement_periods: [
            {
              tier_id: id(2199),
              entitlement_id: 'gogopass',
              product_id: 'gogopass_monthly_thb',
              environment: 'production',
              start_date: day(1),
              end_date: day(31),
            },
          ],
        },
      ]);
      await store('gogopass_enrollment_permits', [
        { _id: id(2200), user_id: MEMBER, status: 'reserved', slot: 1 },
        { _id: id(2201), user_id: O, status: 'activated', slot: 2 },
        {
          _id: id(2202),
          user_id: M,
          app_user_id: '00000000-0000-4000-8000-000000006399',
          activated_at: day(17),
          purchase_started_at: day(16),
          reservation_attempt_id: 'must-not-export',
          reserved_until: day(18),
          slot: 3,
          status: 'activated',
        },
      ]);
      await store('spend_wallets', owned(2300, { name: 'Cash', balance: 0 }));
      await store(
        'spend_categories',
        owned(2400, { name: 'Food', type: 'expense' }),
      );
      await store(
        'spend_txs',
        owned(2500, { amount_minor: 29000, occurred_on: '2026-10-01' }),
      );
      await store('commerce_orders', [
        { _id: id(2600), user_id: M, order_number: 'GGC-DECOY-ID' },
        { _id: id(2601), user_id: OTHER, order_number: 'GGC-DECOY-OTHER' },
        {
          _id: id(2602),
          order_number: 'GGC-1001',
          user_id: MEMBER,
          items: [
            {
              product_id: id(2699),
              variant_sku: 'SKU-1',
              quantity: 2,
              unit_amount: 250,
              currency: 'THB',
              title: 'Example product',
              image_url: 'https://cdn.example.test/p.png',
            },
          ],
          currency: 'THB',
          subtotal_amount: 500,
          total_amount: 500,
          status: 'fulfilled',
          payment_status: 'paid',
          payment_provider: 'stripe',
          shipping_address: {
            name: 'Order Recipient',
            line1: '99 Delivery Road',
            city: 'Bangkok',
            postal_code: '10110',
            country: 'TH',
          },
          paid_at: day(19),
          checkout_session_id: 'cs_test_private',
          admin_note: 'internal note about this customer',
          createdAt: day(19),
          updatedAt: day(19),
        },
      ]);
    }

    function step(
      name: string,
      call: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): void {
      it(name, () =>
        replay(
          name,
          call,
          () => settle(run),
          async () => {
            await clear();
            if (prepare) await prepare();
          },
        ),
      );
    }

    beforeAll(async () => {
      const database = `recorded_pdpa_gather_${process.pid}_${Date.now()}`;
      connection = await mongoose
        .createConnection(localMongoDatabaseUri(baseMongoUri!, database), {
          autoIndex: false,
          autoCreate: false,
          monitorCommands: true,
        })
        .asPromise();
      models = {
        user: connection.model(User.name, UserSchema),
        myCashback: connection.model(UserMyCashback.name, UserMyCashbackSchema),
        withdrawMethod: connection.model(
          WithdrawMethod.name,
          WithdrawMethodSchema,
        ),
        withdraw: connection.model(Withdraw.name, WithdrawSchema),
        favoriteOffer: connection.model(
          FavoriteOffer.name,
          FavoriteOfferSchema,
        ),
        missionOrder: connection.model(MissionOrder.name, MissionOrderSchema),
        point: connection.model(Point.name, PointSchema),
        socialReward: connection.model(SocialReward.name, SocialRewardSchema),
        deeplink: connection.model(Deeplink.name, DeeplinkSchema),
        affiliateMintReservation: connection.model(
          AffiliateMintReservation.name,
          AffiliateMintReservationSchema,
        ),
        gototrackActivationEvent: connection.model(
          GototrackActivationEvent.name,
          GototrackActivationEventSchema,
        ),
        gototrackSettings: connection.model(
          GototrackUserSettings.name,
          GototrackUserSettingsSchema,
        ),
        termsAcceptance: connection.model(
          TermsAcceptance.name,
          TermsAcceptanceSchema,
        ),
        termsDecision: connection.model(
          TermsDecision.name,
          TermsDecisionSchema,
        ),
        membership: connection.model(Membership.name, MembershipSchema),
        enrollmentPermit: connection.model(
          GoGoPassEnrollmentPermit.name,
          GoGoPassEnrollmentPermitSchema,
        ),
        spendWallet: connection.model(SpendWallet.name, SpendWalletSchema),
        spendCategory: connection.model(
          SpendCategory.name,
          SpendCategorySchema,
        ),
        spendTx: connection.model(SpendTx.name, SpendTxSchema),
        commerceOrder: connection.model(
          CommerceOrder.name,
          CommerceOrderSchema,
        ),
      };
      for (const name of COLLECTIONS) {
        if (name === 'users_failing') continue;
        await connection.createCollection(name);
      }
      await models.membership.createIndexes();
      await models.enrollmentPermit.createIndexes();
      await createFailingView(connection, 'users', 'users_failing');
      userDown = connection.model('UserDown', UserSchema, 'users_failing');
    });

    afterAll(async () => {
      await connection?.dropDatabase().catch(() => undefined);
      await connection?.close();
      const orphans = replay.unreplayed();
      if (orphans.length > 0) {
        throw new Error(`No step replayed ${orphans.join(', ')}`);
      }
    });

    step(
      '01-every-section',
      { method: 'gatherForUser', userId: MEMBER },
      () => gatherService(models).gatherForUser(MEMBER),
      storeEverySection,
    );

    step(
      '02-member-without-rows',
      { method: 'gatherForUser', userId: MEMBER, memberDataServices: false },
      () => gatherService(models, false).gatherForUser(MEMBER),
      () =>
        store('users', [
          {
            _id: M,
            email: 'seeker@example.test',
            createdAt: day(1),
            updatedAt: day(1),
          },
        ]).then(() => undefined),
    );

    step(
      '03-member-missing',
      { method: 'gatherForUser', userId: MEMBER },
      () => gatherService(models).gatherForUser(MEMBER),
      () =>
        store('users', [{ _id: O, email: 'other@example.test' }]).then(
          () => undefined,
        ),
    );

    step(
      '04-member-id-invalid',
      { method: 'gatherForUser', userId: 'not-a-member-id' },
      () => gatherService(models).gatherForUser('not-a-member-id'),
      storeEverySection,
    );

    step(
      '05-member-store-down',
      { method: 'gatherForUser', userId: MEMBER, users: 'failing view' },
      () => gatherService({ ...models, user: userDown }).gatherForUser(MEMBER),
      storeEverySection,
    );

    step(
      '06-linked-mycashback-legacy-values',
      { method: 'gatherForUser', userId: MEMBER },
      () => gatherService(models).gatherForUser(MEMBER),
      async () => {
        await store('users', [
          {
            _id: M,
            email: 'seeker@example.test',
            locale: 7,
            mycashback_linked_ids: [
              id(902).toHexString().toUpperCase(),
              id(902),
              'not-an-id',
              null,
              'aaaaaaaaaaaa',
              id(901),
            ],
          },
        ]);
        await store('usermycashbacks', [
          { _id: id(901), buyerId: 'buyer-a', buyerToken: 'SECRET-TOKEN-A' },
          { _id: id(902), buyerId: 'buyer-b' },
          { _id: id(903), buyerId: 'buyer-other' },
          { _id: id(902).toHexString(), buyerId: 'id stored as text' },
        ]);
      },
    );

    step(
      '07-awkward-rows',
      { method: 'gatherForUser', userId: MEMBER },
      () => gatherService(models).gatherForUser(MEMBER),
      async () => {
        await store('users', [
          {
            _id: M,
            email: 'seeker@example.test',
            consent: JSON.parse(
              '{"__proto__":{"kept":true},"marketing":false}',
            ),
          },
        ]);
        await store('favoriteoffers', [
          {
            _id: id(1200),
            user_id: M,
            offer_id: 'legacy-text-offer',
            meta: JSON.parse('{"__proto__":{"x":1},"ids":[]}'),
          },
        ]);
        await store('points', [{ _id: id(1400), user_id: M }]);
        await store('commerce_orders', [
          {
            _id: id(2602),
            user_id: MEMBER,
            items: [null, 'not-an-item', { title: 'kept', extra: 'dropped' }],
            shipping_address: JSON.parse('{"line1":"A","__proto__":{"x":1}}'),
          },
        ]);
        await store('memberships', [
          {
            _id: id(2102),
            user_id: M,
            provider_entitlement_periods: [{ entitlement_id: 'gogopass' }],
          },
        ]);
        await store('gogopass_enrollment_permits', [
          { _id: id(2202), user_id: M },
        ]);
        await store('missionorders', [{ _id: id(1302), user_id: M }]);
      },
    );
  },
);
