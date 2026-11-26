import { Types } from 'mongoose';

import type { TransactionToken } from 'src/data-access/transaction.port';
import { exact } from 'src/offer/testing/exact-command-log';

import type { BrandJoinPort, NewJoin } from '../brand-join.port';
import { IN_THE_RUN, type FakeJoinCall } from './fake-brand-join-models';

/**
 * Every call `MongoBrandJoinAdapter` sends, method by method, as the fake
 * store logs it (#6402 Part 38): the model, the method, the arguments as
 * exact JSON text in their key order (so the filter, update, projection,
 * limit and options are pinned, and so is the number of arguments, an
 * absent options argument included), and the chain (`select`, `limit`,
 * `session`, `lean`, `exec` or an awaited `then`) in the order it was built.
 * Each entry is the call `BrandJoinService` sent before the move (the line of
 * `brand-join.service.ts` on main `da17cd55fa` is named on each).
 *
 * `inRun` is whether the call was given a transaction token: its `.session()`
 * step and its options then name the run's session, and without one they say
 * "no session" (`.session(null)`, and no options at all).
 *
 * Shared by `brand-join.mongo.adapter.spec.ts` (the exact calls) and
 * `brand-join.wiring.spec.ts` (which model each method reaches).
 */
export type JoinAdapterCase = {
  name: string;
  /** Whether the method takes a transaction token (it is run once with one, once without). */
  takesToken: boolean;
  run: (port: BrandJoinPort, tx: TransactionToken | null) => Promise<unknown>;
  /** The calls it sends, in order. */
  calls: (inRun: boolean) => FakeJoinCall[];
};

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
const offerHex = (n: number) => hexOf('6438a1', n);
const brandHex = (n: number) => hexOf('6438b2', n);
const joinHex = (n: number) => hexOf('6438c3', n);
const oid = (hex: string) => new Types.ObjectId(hex);

/** The time the clock is frozen at for these calls. */
export const FROZEN_AT = new Date('2026-11-21T05:00:00.000Z');
const AT = new Date('2026-11-20T05:00:00.000Z');

const text = (...args: unknown[]) => JSON.stringify(exact(args));
type Step = [string, ...unknown[]];
const call = (
  model: FakeJoinCall['model'],
  method: string,
  args: unknown[],
  chain: Step[] = [],
): FakeJoinCall => ({ model, method, text: text(...args), chain });

const awaited: Step[] = [['lean'], ['then']];
const session = (inRun: boolean): Step => [
  'session',
  inRun ? IN_THE_RUN : null,
];
const options = (inRun: boolean) =>
  inRun ? { session: IN_THE_RUN } : undefined;

const CAMPAIGN_FIELDS =
  'source offer_id offer_name offer_name_display brand_id countries countries_iso is_global status disabled';
const BRAND_FIELDS =
  'brand_name is_global default_country disabled switched_off';
const PROGRAM_FIELDS =
  'brand_id status disabled countries countries_iso is_global';

const AS_READ = {
  status: 'pending_review',
  disabled: true,
  countries_iso: ['TH', 'SG'],
  countries: 'Thailand, Singapore',
  is_global: false,
};
const NEW_JOIN: NewJoin = {
  request_id: 'join-new-1',
  payload_hash: 'hash-new-1',
  partner: 'involve',
  campaign_id: '8001',
  program_id: offerHex(5),
  brand_id: brandHex(5),
  brand_name: 'Synthetic Brand 5',
  countries: ['TH', 'SG'],
  program_before: { brand_id: null, status: 'pending_review', disabled: true },
  status: 'joined',
  joined_by: { id: 'admin-1', label: 'ops@example.invalid' },
  joined_at: AT,
};
const BY = { id: 'admin-2', label: 'lead@example.invalid' };

export const JOIN_ADAPTER_CASES: readonly JoinAdapterCase[] = [
  {
    // :667-669 (findByRequest)
    name: 'joinByRequest',
    takesToken: false,
    run: (port) => port.joinByRequest('join-req-1'),
    calls: () => [
      call('BrandJoin', 'findOne', [{ request_id: 'join-req-1' }], awaited),
    ],
  },
  {
    // :442-444 and :600-602 (the same query)
    name: 'joinById',
    takesToken: false,
    run: (port) => port.joinById(joinHex(5)),
    calls: () => [call('BrandJoin', 'findById', [oid(joinHex(5))], awaited)],
  },
  {
    // :621-629, Involve: its synced rows and a legacy row with no source
    name: 'campaignRows (Involve)',
    takesToken: false,
    run: (port) => port.campaignRows('involve', 8001),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ source: { $in: ['involve', null] }, offer_id: 8001 }],
        [['select', CAMPAIGN_FIELDS], ['limit', 2], ['lean'], ['exec']],
      ),
    ],
  },
  {
    // :621-629, any other partner: its own rows
    name: 'campaignRows (another partner)',
    takesToken: false,
    run: (port) => port.campaignRows('accesstrade', 8001),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ source: 'accesstrade', offer_id: 8001 }],
        [['select', CAMPAIGN_FIELDS], ['limit', 2], ['lean'], ['exec']],
      ),
    ],
  },
  {
    // :640-644 (readBrand)
    name: 'brandById',
    takesToken: false,
    run: (port) => port.brandById(brandHex(5)),
    calls: () => [
      call(
        'Brand',
        'findById',
        [oid(brandHex(5))],
        [['select', BRAND_FIELDS], ['lean'], ['exec']],
      ),
    ],
  },
  {
    // :653-657 (assertBrandMutableBy)
    name: 'programsOfBrand',
    takesToken: false,
    run: (port) => port.programsOfBrand(brandHex(5)),
    calls: () => [
      call(
        'Offer',
        'find',
        [{ brand_id: oid(brandHex(5)) }],
        [['select', 'countries countries_iso'], ['lean'], ['exec']],
      ),
    ],
  },
  {
    // :457-461 (Undo's program read)
    name: 'programById',
    takesToken: false,
    run: (port) => port.programById(offerHex(5)),
    calls: () => [
      call(
        'Offer',
        'findById',
        [oid(offerHex(5))],
        [['select', PROGRAM_FIELDS], ['lean'], ['exec']],
      ),
    ],
  },
  {
    // :476-482
    name: 'countRoutesToProgram',
    takesToken: true,
    run: (port, tx) => port.countRoutesToProgram(brandHex(5), offerHex(5), tx),
    calls: (inRun) => [
      call(
        'BrandRoute',
        'countDocuments',
        [{ brand_id: oid(brandHex(5)), integration_id: oid(offerHex(5)) }],
        [session(inRun), ['exec']],
      ),
    ],
  },
  {
    // :508-513
    name: 'programState',
    takesToken: true,
    run: (port, tx) => port.programState(offerHex(5), tx),
    calls: (inRun) => [
      call(
        'Offer',
        'findById',
        [oid(offerHex(5))],
        [
          ['select', 'brand_id status disabled'],
          session(inRun),
          ['lean'],
          ['exec'],
        ],
      ),
    ],
  },
  {
    // :318-330
    name: 'claimProgram',
    takesToken: true,
    run: (port, tx) => port.claimProgram(offerHex(5), brandHex(9), AS_READ, tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(5)), brand_id: null, ...AS_READ },
        { $set: { brand_id: oid(brandHex(9)) } },
        options(inRun),
      ]),
    ],
  },
  {
    // :318-330 with a program read with no countries, codes or worldwide flag
    name: 'claimProgram (fields read as none)',
    takesToken: true,
    run: (port, tx) =>
      port.claimProgram(
        offerHex(5),
        brandHex(9),
        { status: null, disabled: null },
        tx,
      ),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        {
          _id: oid(offerHex(5)),
          brand_id: null,
          status: null,
          disabled: null,
          countries_iso: null,
          countries: null,
          is_global: null,
        },
        { $set: { brand_id: oid(brandHex(9)) } },
        options(inRun),
      ]),
    ],
  },
  {
    // :361-365
    name: 'holdCampaignRow',
    takesToken: true,
    run: (port, tx) => port.holdCampaignRow(offerHex(6), tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(6)), brand_id: null },
        { $set: { updatedAt: FROZEN_AT } },
        options(inRun),
      ]),
    ],
  },
  {
    // :376-380
    name: 'touchLiveBrand',
    takesToken: true,
    run: (port, tx) => port.touchLiveBrand(brandHex(5), tx),
    calls: (inRun) => [
      call('Brand', 'updateOne', [
        { _id: oid(brandHex(5)), disabled: { $ne: true } },
        { $set: { updatedAt: FROZEN_AT } },
        options(inRun),
      ]),
    ],
  },
  {
    // :387
    name: 'createJoin',
    takesToken: true,
    run: (port, tx) => port.createJoin(NEW_JOIN, tx),
    calls: (inRun) => [
      call('BrandJoin', 'create', [
        [
          {
            request_id: NEW_JOIN.request_id,
            payload_hash: NEW_JOIN.payload_hash,
            partner: NEW_JOIN.partner,
            campaign_id: NEW_JOIN.campaign_id,
            program_id: oid(offerHex(5)),
            brand_id: oid(brandHex(5)),
            brand_name: NEW_JOIN.brand_name,
            countries: ['TH', 'SG'],
            program_before: NEW_JOIN.program_before,
            status: 'joined',
            joined_by: NEW_JOIN.joined_by,
            joined_at: AT,
          },
        ],
        options(inRun),
      ]),
    ],
  },
  {
    // :494-506
    name: 'releaseProgram',
    takesToken: true,
    run: (port, tx) =>
      port.releaseProgram(offerHex(5), brandHex(3), AS_READ, tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(5)), brand_id: oid(brandHex(3)), ...AS_READ },
        { $unset: { brand_id: 1 } },
        options(inRun),
      ]),
    ],
  },
  {
    // :494-506 for a program Undo found gone, from a record with no state
    name: 'releaseProgram (fields read as none)',
    takesToken: true,
    run: (port, tx) => port.releaseProgram(offerHex(5), brandHex(3), {}, tx),
    calls: (inRun) => [
      call('Offer', 'updateOne', [
        {
          _id: oid(offerHex(5)),
          brand_id: oid(brandHex(3)),
          status: null,
          disabled: null,
          countries_iso: null,
          countries: null,
          is_global: null,
        },
        { $unset: { brand_id: 1 } },
        options(inRun),
      ]),
    ],
  },
  {
    // :552-564
    name: 'markJoinUndone',
    takesToken: true,
    run: (port, tx) => port.markJoinUndone(joinHex(5), BY, AT, tx),
    calls: (inRun) => [
      call(
        'BrandJoin',
        'findOneAndUpdate',
        [
          { _id: oid(joinHex(5)), status: 'joined' },
          { $set: { status: 'undone', undone_by: BY, undone_at: AT } },
          inRun
            ? { session: IN_THE_RUN, returnDocument: 'after' }
            : { returnDocument: 'after' },
        ],
        awaited,
      ),
    ],
  },
  {
    // :343-351 (the join's put-back)
    name: 'unclaimProgram',
    takesToken: false,
    run: (port) =>
      port.unclaimProgram(offerHex(5), brandHex(3), {
        status: 'pending_review',
        disabled: true,
      }),
    calls: () => [
      call('Offer', 'updateOne', [
        {
          _id: oid(offerHex(5)),
          brand_id: oid(brandHex(3)),
          status: 'pending_review',
          disabled: true,
        },
        { $unset: { brand_id: 1 } },
      ]),
    ],
  },
  {
    // :389 (the join's put-back)
    name: 'discardJoin',
    takesToken: false,
    run: (port) => port.discardJoin(joinHex(5)),
    calls: () => [call('BrandJoin', 'deleteOne', [{ _id: oid(joinHex(5)) }])],
  },
  {
    // :530-538 (Undo's put-back), from a record with no state
    name: 'reclaimProgram',
    takesToken: false,
    run: (port) => port.reclaimProgram(offerHex(5), brandHex(3), {}),
    calls: () => [
      call('Offer', 'updateOne', [
        { _id: oid(offerHex(5)), brand_id: null, status: null, disabled: null },
        { $set: { brand_id: oid(brandHex(3)) } },
      ]),
    ],
  },
  {
    // :540-546 (Undo's put-back)
    name: 'reopenJoin',
    takesToken: false,
    run: (port) => port.reopenJoin(joinHex(5)),
    calls: () => [
      call('BrandJoin', 'updateOne', [
        { _id: oid(joinHex(5)) },
        { $set: { status: 'joined' }, $unset: { undone_by: 1, undone_at: 1 } },
      ]),
    ],
  },
];
