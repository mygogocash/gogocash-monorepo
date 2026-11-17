import { optionalLocalMongoUri } from 'src/test-support/local-mongo-uri';

import { XTRA_CLICK_SOURCE } from './schemas/deeplink.schema';
import {
  OTHER,
  USER,
  USER2,
  oid,
  plus,
  type Row,
  type World,
} from './testing/conversion-ingest-recording';
import {
  useAdminRig,
  type AdminOptions,
} from './testing/conversion-ingest-admin';

// The exchange-rate lookup is the one call that leaves the process (an
// exchange-rate website). It is replaced by a stand-in whose calls are
// recorded; everything else in `utils/helper` is the real module.
const mockFxToUsd = jest.fn();
jest.mock('src/utils/helper', () => ({
  ...jest.requireActual('src/utils/helper'),
  convertToUSDWithSource: (...args: unknown[]) => mockFxToUsd(...args),
}));

/**
 * #6466 Part 3, the held click proofs. The commands and the answers of
 * `ConversionIngestService.issuedMintIds` (#5185) and `earliestIssuedMintAt`
 * (SEC-9), the two reads the held screens and the conversion table's Release
 * make about a held order (`readHeldShop`, `held-click-proof-shop.ts`: the
 * links of the member that the hold accepts for the order's shop, and the
 * first of them), recorded on the code before their database calls move behind
 * the data-access layer. Each step runs on a real MongoDB replica set
 * (`npm run test:mongo`; skipped unless QA_LOCAL_MONGO_URI is a loopback URI)
 * and is compared with a file under
 * `src/test-support/recorded/conversion-ingest-admin-held-click/`. The release,
 * the keep and the claim attach have a spec each; the harness is shared
 * (`./testing/`).
 *
 * CALLER. `readHeldShop` asks both reads for one member and shop (the order's
 * offer, its network and its merchant) and runs them together, so the order
 * of their commands is not fixed; a step here runs one of them. Both are read
 * only: every step records no row change. The release spec runs the two reads
 * one after the other inside the table's Release (the click proof).
 *
 * WORLD. Every step starts from a world of its own links (`dropMints`): the
 * links of the shop under test and, stored before them so that a read which
 * lost a clause would pick them first, a decoy that differs from the wanted
 * links in that one clause alone: another member, another offer, another
 * merchant, another source. A link the real code stores comes from a mint
 * (`involve.service.ts`), which is a stand-in-free write of another module, so
 * the links are seeded rows with fixed ids. STUBBED, with every call recorded:
 * the stand-ins of the shared harness (none is called by these reads).
 *
 * `hasIssuedMint`, the third read of the same rule, is recorded by the
 * postback and pull suites (Parts 1 and 2), which call it as the ingest does.
 *
 * INJECTED, not real: a failure injected before the driver (`fail`) sends no
 * command of its own, so a recording shows it by its error and by the commands
 * that ran before it. The step's recorded call carries an `injected` line.
 *
 * A step's clock is 12:00 on 17 Nov 2026 in Bangkok plus its own number in
 * minutes (a letter suffix shares its number's clock). Every id is synthetic,
 * and the clock and the environment variables are set per step and restored in
 * `finally`. A failed step does not stop the later steps of its test: every
 * failure is listed when the test ends.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const describeLocalMongo = baseMongoUri ? describe : describe.skip;

/**
 * A link row: the wanted shop of USER unless the step says otherwise. Its id is
 * set by its place in the step's world (`world`), so the ids of a step do not
 * depend on the steps before it.
 */
const link = (over: Row = {}): Row => ({
  source: 'involve',
  user_id: USER,
  offer_id: 10,
  merchant_id: 77,
  createdAt: new Date('2026-11-03T05:00:00.000Z'),
  ...over,
});
const day = (n: number) =>
  new Date(`2026-10-${String(n).padStart(2, '0')}T05:00:00.000Z`);

type ProofArgs = {
  user?: typeof USER;
  offer?: number;
  source?: string;
  merchant?: number;
};

describeLocalMongo(
  'conversion ingest held click proofs, recorded before the layer list (#6466 Part 3)',
  () => {
    jest.setTimeout(240_000);

    const { rig, run } = useAdminRig({
      recordedDir: `${__dirname}/../test-support/recorded/conversion-ingest-admin-held-click`,
      databasePrefix: 'recorded_ingest_click',
      baseMongoUri: baseMongoUri!,
      fxToUsd: mockFxToUsd,
    });
    const { pick } = rig;

    /** A world with only the links and offer cards the step names. */
    const world = (links: Row[], offers: Row[] = []): World =>
      plus({
        dropMints: true,
        mints: links.map((row, place) => ({
          ...row,
          _id: oid('d2', place + 1),
        })),
        offers,
      });

    const proof = (
      method: 'issuedMintIds' | 'earliestIssuedMintAt',
      name: string,
      note: string,
      args: ProofArgs,
      options: AdminOptions,
    ) => {
      const user = args.user ?? USER;
      const offer = args.offer ?? 10;
      const source = args.source ?? 'involve';
      const merchant = args.merchant ?? 77;
      return run(
        name,
        {
          method,
          note,
          args: {
            userId: user.toHexString(),
            offerId: offer,
            source,
            merchantId: merchant,
          },
        },
        async () => {
          const answer = await pick(options.kind ?? 'legacy')[method](
            user.toHexString(),
            offer,
            source,
            merchant,
          );
          // A recording is JSON, which writes an invalid Date as null, the same
          // as no time at all. Show it as text, so the two can be told apart.
          return answer instanceof Date && Number.isNaN(answer.getTime())
            ? 'Invalid Date'
            : answer;
        },
        options,
      );
    };
    const ids = (
      name: string,
      note: string,
      args: ProofArgs,
      options: AdminOptions,
    ) => proof('issuedMintIds', name, note, args, options);
    const first = (
      name: string,
      note: string,
      args: ProofArgs,
      options: AdminOptions,
    ) => proof('earliestIssuedMintAt', name, note, args, options);

    // ---------------------------------------------------------------- the ids

    it('records the links the hold accepts for a member and shop', async () => {
      // The three entries of the Involve source rule, each with its own link;
      // the four decoys come first (older), each unlike the wanted shop in one
      // field.
      const decoys = (): Row[] => [
        link({ user_id: USER2, createdAt: day(1) }),
        link({ offer_id: 11, createdAt: day(2) }),
        link({ merchant_id: 78, createdAt: day(3) }),
        link({ source: 'accesstrade', createdAt: day(4) }),
      ];
      const involveLinks = (): Row[] => [
        ...decoys(),
        link({ createdAt: new Date('2026-11-03T05:00:00.000Z') }),
        (() => {
          const legacy = link({
            createdAt: new Date('2026-11-01T05:00:00.000Z'),
          });
          delete legacy.source;
          return legacy;
        })(),
        link({
          source: XTRA_CLICK_SOURCE,
          createdAt: new Date('2026-11-05T05:00:00.000Z'),
        }),
      ];
      await ids(
        '01-involve-links-are-listed-through-each-entry-of-the-source-rule',
        'a link with source involve, one with no source and one from the Xtra click each match through their own entry; another member, offer, merchant and source are left out',
        {},
        { world: world(involveLinks()) },
      );
      await ids(
        '01a-optimise-links-are-listed-by-their-source',
        "source optimise: the member's optimise link, not an Involve link of the same shop nor another member's optimise link",
        { offer: 5201, source: 'optimise', merchant: 5200 },
        {
          world: world([
            link({ offer_id: 5201, merchant_id: 5200, createdAt: day(1) }),
            link({
              source: 'optimise',
              user_id: USER2,
              offer_id: 5201,
              merchant_id: 5200,
              createdAt: day(2),
            }),
            link({ source: 'optimise', offer_id: 5201, merchant_id: 5200 }),
          ]),
        },
      );
      await ids(
        '01b-accesstrade-links-are-listed-by-their-source',
        "source accesstrade: the member's accesstrade link; an Involve link of the same shop and another member's accesstrade link are left out",
        { offer: 5101, source: 'accesstrade', merchant: 5101 },
        {
          world: world([
            link({ offer_id: 5101, merchant_id: 5101, createdAt: day(1) }),
            link({
              source: 'accesstrade',
              user_id: USER2,
              offer_id: 5101,
              merchant_id: 5101,
              createdAt: day(2),
            }),
            link({ source: 'accesstrade', offer_id: 5101, merchant_id: 5101 }),
          ]),
        },
      );
      await ids(
        '01c-impact-links-are-listed-by-their-source',
        "source impact: the member's impact link; an Involve link of the same shop and another member's impact link are left out",
        { offer: 5301, source: 'impact', merchant: 5301 },
        {
          world: world([
            link({ offer_id: 5301, merchant_id: 5301, createdAt: day(1) }),
            link({
              source: 'impact',
              user_id: USER2,
              offer_id: 5301,
              merchant_id: 5301,
              createdAt: day(2),
            }),
            link({ source: 'impact', offer_id: 5301, merchant_id: 5301 }),
          ]),
        },
      );
      await ids(
        '02-member-with-no-link-for-the-shop-gets-an-empty-list',
        'two reads (the card lookup, the links), nothing found',
        { user: OTHER },
        { world: world(involveLinks()) },
      );
      await ids(
        '02a-source-nobody-mints-for-reads-nothing',
        'shopify: no command',
        { source: 'shopify' },
        { world: world(involveLinks()) },
      );
      await ids(
        '02b-merchant-id-that-is-not-positive-reads-nothing',
        'merchant 0: no command',
        { merchant: 0 },
        { world: world(involveLinks()) },
      );
      await ids(
        '02c-merchant-id-that-is-not-an-integer-reads-nothing',
        'merchant 77.5: no command',
        { merchant: 77.5 },
        { world: world(involveLinks()) },
      );

      // The relinked card (#4390): Involve retargeted tracking, so the link of a
      // card is stored under the catalogue's own offer and merchant. The order
      // asks for provider offer 21 and merchant 99.
      const card = (over: Row = {}): Row => ({
        source: 'involve',
        offer_id: 20,
        merchant_id: 88,
        provider_offer_id: 21,
        currency: 'THB',
        ...over,
      });
      const direct = (over: Row = {}) =>
        link({ offer_id: 21, merchant_id: 99, createdAt: day(10), ...over });
      const relinked = (over: Row = {}) =>
        link({ offer_id: 20, merchant_id: 88, createdAt: day(11), ...over });
      await ids(
        '03-link-under-the-relinked-card-is-listed-with-the-direct-one',
        "provider offer 21 is card 20 of merchant 88: both identities are asked for, the other member's link on the card is left out",
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked(), relinked({ user_id: USER2 })],
            [card()],
          ),
        },
      );
      await ids(
        '03a-card-found-through-its-provider-merchant-id-is-a-relink-too',
        "the order's offer id 21 is the card's provider_merchant_id (the second entry of the card lookup): its link is listed with the direct one",
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked({ offer_id: 30, merchant_id: 98 })],
            [
              card({
                offer_id: 30,
                merchant_id: 98,
                provider_offer_id: 25,
                provider_merchant_id: 21,
              }),
            ],
          ),
        },
      );
      await ids(
        '03b-card-with-the-same-identity-adds-no-second-one',
        "the card is the order's own offer and merchant: one identity is asked for, and the link under offer 20 and merchant 88 is left out",
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked()],
            [card({ offer_id: 21, merchant_id: 99, provider_offer_id: 21 })],
          ),
        },
      );
      await ids(
        '03c-card-with-no-readable-merchant-adds-no-second-identity',
        'the card has no merchant id: nothing to relink to',
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked()],
            [
              (() => {
                const c = card();
                delete c.merchant_id;
                return c;
              })(),
            ],
          ),
        },
      );
      await ids(
        '03d-card-of-another-network-is-not-a-relink',
        'a card of source accesstrade with provider offer 21 is left out of the card lookup',
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked()],
            [card({ source: 'accesstrade' })],
          ),
        },
      );
      await ids(
        '03e-card-with-no-source-is-a-relink',
        'a legacy card has no source: the card lookup asks for involve or none',
        { offer: 21, merchant: 99 },
        {
          world: world(
            [direct(), relinked()],
            [
              (() => {
                const c = card();
                delete c.source;
                return c;
              })(),
            ],
          ),
        },
      );
      await ids(
        '03f-other-networks-do-not-look-for-a-relinked-card',
        'source optimise: only the optimise identity is asked for, no card lookup',
        { offer: 21, source: 'optimise', merchant: 99 },
        {
          world: world(
            [
              link({ source: 'optimise', offer_id: 21, merchant_id: 99 }),
              relinked({ source: 'optimise' }),
            ],
            [card()],
          ),
        },
      );
      await ids(
        '04-links-read-fails-and-the-error-reaches-the-caller',
        'the card lookup ran; the links read rejects (injected)',
        {},
        {
          world: world(involveLinks()),
          fail: { collection: 'deeplinks', op: 'find' },
          injected: 'the links read (find on deeplinks) rejects',
        },
      );
      await ids(
        '04a-card-lookup-fails-and-the-error-reaches-the-caller',
        'the first command rejects (injected): the links are never read',
        {},
        {
          world: world(involveLinks()),
          fail: { collection: 'offers', op: 'findOne' },
          injected: 'the card lookup (findOne on offers) rejects',
        },
      );

      // ---------------------------------------------------------- the first
      const firstLinks = (): Row[] => [
        ...decoys(),
        link({ createdAt: new Date('2026-11-03T05:00:00.000Z') }),
        link({ createdAt: new Date('2026-11-01T05:00:00.000Z') }),
        link({
          source: XTRA_CLICK_SOURCE,
          createdAt: new Date('2026-11-05T05:00:00.000Z'),
        }),
      ];
      await first(
        '10-first-link-is-the-oldest-of-the-members-links-for-the-shop',
        'sorted by createdAt: 1 Nov, older than the links of 3 and 5 Nov; the older links of another member, offer, merchant and source are left out',
        {},
        { world: world(firstLinks()) },
      );
      await first(
        '10a-first-link-with-no-time-reads-as-none',
        'a legacy link stores no createdAt',
        {},
        {
          world: world([
            (() => {
              const l = link();
              delete l.createdAt;
              return l;
            })(),
          ]),
        },
      );
      await first(
        '10b-first-link-time-stored-as-text-is-read-as-a-date',
        'an ISO text is converted',
        {},
        { world: world([link({ createdAt: '2026-11-02T05:00:00.000Z' })]) },
      );
      await first(
        '10c-first-link-time-that-is-not-a-date-reads-as-none',
        'text that is no date',
        {},
        { world: world([link({ createdAt: 'last tuesday' })]) },
      );
      await first(
        '10d-member-with-no-link-reads-as-none',
        'the direct read and the card lookup find nothing',
        { user: OTHER },
        { world: world(firstLinks()) },
      );
      await first(
        '10e-source-nobody-mints-for-reads-nothing',
        'shopify: no command',
        { source: 'shopify' },
        { world: world(firstLinks()) },
      );
      await first(
        '10f-merchant-id-that-is-not-positive-reads-nothing',
        'merchant -1: no command',
        { merchant: -1 },
        { world: world(firstLinks()) },
      );
      await first(
        '10g-merchant-id-that-is-not-an-integer-reads-nothing',
        'merchant 77.5: no command',
        { merchant: 77.5 },
        { world: world(firstLinks()) },
      );
      await first(
        '11-direct-link-is-read-and-the-card-is-not-looked-up',
        "the member has a link for the order's own identity: the answer comes from it, no card lookup",
        { offer: 21, merchant: 99 },
        { world: world([direct(), relinked({ createdAt: day(5) })], [card()]) },
      );
      await first(
        '11a-link-under-the-relinked-card-is-read-when-there-is-no-direct-one',
        'no link for offer 21 and merchant 99: the card is looked up and its link is the first',
        { offer: 21, merchant: 99 },
        { world: world([relinked()], [card()]) },
      );
      await first(
        '11b-card-with-the-same-identity-gives-no-second-read',
        "the card is the order's own identity: nothing more to read, none",
        { offer: 21, merchant: 99 },
        {
          world: world(
            [relinked()],
            [card({ offer_id: 21, merchant_id: 99, provider_offer_id: 21 })],
          ),
        },
      );
      await first(
        '11c-other-networks-do-not-look-for-a-relinked-card',
        'source optimise with no link: no card lookup, none',
        { offer: 21, source: 'optimise', merchant: 99 },
        { world: world([relinked()], [card()]) },
      );
      await first(
        '12-first-link-read-fails-and-the-error-reaches-the-caller',
        'the direct read rejects (injected): nothing else is read',
        {},
        {
          world: world(firstLinks()),
          fail: { collection: 'deeplinks', op: 'findOne' },
          injected: 'the first link read (findOne on deeplinks) rejects',
        },
      );
      await first(
        '12a-card-lookup-fails-and-the-error-reaches-the-caller',
        'no direct link: the card lookup rejects (injected)',
        { offer: 21, merchant: 99 },
        {
          world: world([relinked()], [card()]),
          fail: { collection: 'offers', op: 'findOne' },
          injected: 'the card lookup (findOne on offers) rejects',
        },
      );
      await first(
        '12b-relinked-link-read-fails-and-the-error-reaches-the-caller',
        'no direct link: the card is found and the read of its link rejects (the second read of deeplinks, injected)',
        { offer: 21, merchant: 99 },
        {
          world: world([relinked()], [card()]),
          fail: { collection: 'deeplinks', op: 'findOne', nth: 2 },
          injected: 'the second link read (findOne on deeplinks) rejects',
        },
      );
    });
  },
);
