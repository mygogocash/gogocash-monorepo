import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import { BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD } from './brand-mint-circuit';
import type {
  BrandMintHide,
  InvolveClickWritePort,
  ManualActivationReceipt,
  NewDestinationLink,
  TrackingRelink,
  XtraClick,
} from './involve-click-write.port';
import type { ExactDestinationRead } from './involve-read.port';

/**
 * The contract every `InvolveClickWritePort` adapter keeps (#6465 Part 6).
 * The MongoDB adapter runs it now, on an in-memory fake and on a real replica
 * set. A later store runs the same suite.
 *
 * Every filter predicate of every write has its own decoy: a stored row that
 * matches every other condition and differs in that one alone, and that the
 * write must leave exactly as it was. Every write that names one row by id
 * has a second row it must not touch, stored before the wanted one, so a
 * write that lost its id lands on the wrong row and not on the right one by
 * luck. Each branch of a rule that lets a row
 * through (a row with no `status`, a row with no `disabled`) has a row that
 * passes through that branch alone.
 *
 * Where two calls can meet on one row, the contract sends them at once: two
 * taps both land, failures counted at once are all counted and no two callers
 * read the same count, one of two hides wins, and one of two inserts of the
 * same link is answered `'duplicate'`.
 *
 * A store failure throws for every method: the broken port never answers
 * `null`, `false` or `'duplicate'`.
 */

/** A row to store: `id` is 24 hex digits; every other field is stored as given. */
export type SeedRow = { id: string } & Record<string, unknown>;

/**
 * A row read outside the port. Every id in it is 24 hex digits (`_id`, and
 * `user_id` of a link); a date is a date. `__v` is left out.
 */
export type StoredRow = { _id: string } & Record<string, unknown>;

export interface InvolveClickWriteContractHarness {
  port(): InvolveClickWritePort;
  /** A port on a store that refuses every command. */
  brokenPort(): InvolveClickWritePort;
  /** Empties the members, the offers, the links and the receipts. */
  reset(): Promise<void>;
  seedUsers(rows: readonly SeedRow[]): Promise<void>;
  seedOffers(rows: readonly SeedRow[]): Promise<void>;
  /**
   * `user_id` holds a member's id as 24 hex digits; the store keeps it as the
   * id type the links use.
   */
  seedDeeplinks(rows: readonly SeedRow[]): Promise<void>;
  /** Every row, in the order of `_id`. */
  storedOffers(): Promise<StoredRow[]>;
  storedDeeplinks(): Promise<StoredRow[]>;
  storedReceipts(): Promise<StoredRow[]>;
  /**
   * False when `users.email` enforces a unique index (Postgres `users.email_1`).
   */
  supportsDuplicateUserEmail?: boolean;
}

/** 24 hex digits: `0f`, a two-character group, then the number. */
const id = (group: string, n: number): string =>
  `0f${group}${n.toString(16).padStart(20, '0')}`;

/** A row with no `undefined` value: a store keeps that as null. */
function row(fields: SeedRow): SeedRow {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as SeedRow;
}

const MEMBER = id('a1', 1);
const OTHER_MEMBER = id('a1', 2);
const OFFER = 7001;
const MERCHANT = 8001;
const TARGET = 'https://shop.example.test/p/1';
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);
const STAMP = new Date('2026-11-18T05:00:00.000Z');
const NOW = new Date('2026-11-19T05:00:00.000Z');
const LATER = new Date('2026-11-19T05:00:01.000Z');
const EMAIL = 'member@example.test';
const CARD = id('b1', 1);
const OTHER_CARD = id('b1', 2);
const ACTOR = {
  type: 'system' as const,
  id: 'mint-circuit:involve',
  label: 'Involve mint circuit',
};
const HIDE: BrandMintHide = { now: NOW, actor: ACTOR };

const user = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('a1', n),
    id_firebase: `contract-${n}`,
    username: `member${n}`,
    email: EMAIL,
    ...fields,
  });

/** A member's link for one exact destination, with every field a mint stores. */
const exactLink = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('d1', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/contract-${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: TARGET,
    destination_hash: HASH,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

/** A hashless legacy general link: Involve, no destination, no hash. */
const legacyLink = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('d2', n),
    offer_id: OFFER,
    merchant_id: MERCHANT,
    user_id: MEMBER,
    deeplink: `https://invol.co/legacy-${n}`,
    click_date: [STAMP],
    source: 'involve',
    destination_url: '',
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

/** A click row of the Xtra flow: no destination and no hash. */
const xtraRow = (n: number, fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: id('d3', n),
    source: 'involve_xtra_click',
    user_id: MEMBER,
    offer_id: OFFER,
    merchant_id: MERCHANT,
    deeplink: `https://invol.co/xtra-earlier-${n}`,
    click_date: [STAMP],
    createdAt: STAMP,
    updatedAt: STAMP,
    ...fields,
  });

/** A live Involve card. */
const card = (fields: Record<string, unknown> = {}): SeedRow =>
  row({
    id: CARD,
    source: 'involve',
    offer_id: OFFER,
    merchant_id: MERCHANT,
    offer_name: 'Contract Shop',
    offer_name_display: 'Contract Shop Display',
    status: 'approved',
    disabled: false,
    partner_availability: 'available',
    cashback_allowed: true,
    tracking_link: 'https://invol.co/card-7001',
    ...fields,
  });

/** Another live card, which no write on the first may change. */
const otherCard = (fields: Record<string, unknown> = {}): SeedRow =>
  card({
    id: OTHER_CARD,
    offer_id: OFFER + 1,
    merchant_id: MERCHANT + 1,
    offer_name: 'Another Shop',
    offer_name_display: 'Another Shop',
    tracking_link: 'https://invol.co/card-7002',
    consecutive_mint_failures: 9,
    ...fields,
  });

const exactRead = (
  fields: Partial<ExactDestinationRead> = {},
): ExactDestinationRead => ({
  source: 'involve',
  userId: MEMBER,
  offerId: OFFER,
  merchantId: MERCHANT,
  destinationHash: HASH,
  ...fields,
});

const newLink = (
  fields: Partial<NewDestinationLink> = {},
): NewDestinationLink => ({
  offerId: OFFER,
  merchantId: MERCHANT,
  userId: MEMBER,
  deeplink: 'https://invol.co/minted-7001',
  source: 'involve',
  destinationUrl: TARGET,
  destinationHash: HASH,
  clickedAt: NOW,
  ...fields,
});

const xtraClick = (fields: Partial<XtraClick> = {}): XtraClick => ({
  userId: MEMBER,
  offerId: OFFER,
  merchantId: MERCHANT,
  deeplink: 'https://invol.co/xtra-3001',
  clickedAt: NOW,
  ...fields,
});

const receipt = (
  fields: Partial<ManualActivationReceipt> = {},
): ManualActivationReceipt => ({
  id: id('c1', 1),
  user_id: MEMBER,
  merchant_id: '9001',
  offer_id: 9001,
  network_merchant_id: 9101,
  provider_offer_id: OFFER,
  provider_merchant_id: MERCHANT,
  catalog_offer_id: 9001,
  catalog_offer_source: 'manual',
  catalog_max_cap: 500,
  catalog_currency: 'THB',
  catalog_policy_version: 1_793_509_200_000,
  tracking_days: 30,
  confirm_days: 60,
  retention_days: 90,
  source: 'shop_detail_manual',
  deeplink: 'https://invol.co/manual-9001',
  expires_at: new Date('2027-02-17T05:00:00.000Z'),
  createdAt: NOW,
  updatedAt: NOW,
  ...fields,
});

const relink = (fields: Partial<TrackingRelink> = {}): TrackingRelink => ({
  tracking_link: 'https://invol.co/relinked-7501',
  provider_offer_id: 7501,
  provider_merchant_id: 8501,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
  partner_last_synced_at: NOW,
  ...fields,
});

/** The row with this id, or a failure that names the id. */
function byId(rows: readonly StoredRow[], wanted: string): StoredRow {
  const found = rows.find((stored) => stored._id === wanted);
  if (!found) throw new Error(`no stored row has the id ${wanted}`);
  return found;
}

/** A stored row without the fields a write always moves. */
function without(stored: StoredRow, ...keys: string[]): StoredRow {
  return Object.fromEntries(
    Object.entries(stored).filter(([key]) => !keys.includes(key)),
  ) as StoredRow;
}

/** The fields a hide writes, as the catalogue reads them back. */
const hiddenFields = (wasLive: boolean) => ({
  partner_availability: 'unavailable',
  partner_last_synced_at: NOW,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
  partner_hidden_reason: 'mint_failures',
  partner_hidden_at: NOW,
  partner_hidden_by_type: 'system',
  partner_hidden_by_id: 'mint-circuit:involve',
  partner_hidden_by_label: 'Involve mint circuit',
  partner_hidden_was_live: wasLive,
});

/** A card another hide took down earlier, with its own reason and date. */
const HIDDEN_EARLIER = {
  partner_availability: 'unavailable',
  partner_last_synced_at: STAMP,
  partner_last_sync_state: 'succeeded',
  partner_last_sync_error: null,
  partner_hidden_reason: 'partner_dropped',
  partner_hidden_at: STAMP,
  partner_hidden_by_type: 'system',
  partner_hidden_by_id: 'partner-sync:involve',
  partner_hidden_by_label: 'Involve sync',
  partner_hidden_was_live: true,
};

export function describeInvolveClickWritePortContract(
  name: string,
  harness: () => InvolveClickWriteContractHarness,
): void {
  describe(`InvolveClickWritePort (${name})`, () => {
    let h: InvolveClickWriteContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('findMemberIdByEmail', () => {
      it('answers the id, as hex, of the member who holds the email', async () => {
        await h.seedUsers([user(1)]);

        await expect(h.port().findMemberIdByEmail(EMAIL)).resolves.toBe(MEMBER);
      });

      it('answers null when no member is stored', async () => {
        await expect(h.port().findMemberIdByEmail(EMAIL)).resolves.toBeNull();
      });

      it.each([
        ['another email', { email: 'other@example.test' }],
        ['the email in another case', { email: 'Member@Example.test' }],
        ['the email with a space after it', { email: `${EMAIL} ` }],
        ['no email', { email: undefined }],
      ])('does not find a member with %s', async (_label, fields) => {
        await h.seedUsers([user(2, fields)]);

        await expect(h.port().findMemberIdByEmail(EMAIL)).resolves.toBeNull();
      });

      it('answers the member who holds the email, and not one who holds another', async () => {
        await h.seedUsers([
          user(2, { email: 'other@example.test' }),
          user(1),
          user(3, { email: 'third@example.test' }),
        ]);

        await expect(h.port().findMemberIdByEmail(EMAIL)).resolves.toBe(MEMBER);
        await expect(
          h.port().findMemberIdByEmail('third@example.test'),
        ).resolves.toBe(id('a1', 3));
      });

      it('answers one id when two members hold the email', async () => {
        if (h.supportsDuplicateUserEmail === false) return;
        await h.seedUsers([user(1), user(2)]);

        const found = await h.port().findMemberIdByEmail(EMAIL);

        expect([MEMBER, OTHER_MEMBER]).toContain(found);
      });

      it('throws when the store refuses the read, and answers no null', async () => {
        await expect(
          h.brokenPort().findMemberIdByEmail(EMAIL),
        ).rejects.toThrow();
      });
    });

    describe('createDestinationLink', () => {
      it('answers created with the stored row whole, in the order a caller sends it, ids as hex', async () => {
        const answer = await h.port().createDestinationLink(newLink());

        expect(answer.outcome).toBe('created');
        const created = answer.outcome === 'created' ? answer.row : null;
        expectExactPortRow(created, [
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'destination_url',
          'destination_hash',
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        // The route sends this row as it is, so the order of its keys is
        // part of the answer.
        expect(Object.keys(created!)).toEqual([
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'destination_url',
          'destination_hash',
          '_id',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(created).toMatchObject({
          offer_id: OFFER,
          merchant_id: MERCHANT,
          user_id: MEMBER,
          deeplink: 'https://invol.co/minted-7001',
          click_date: [NOW],
          source: 'involve',
          destination_url: TARGET,
          destination_hash: HASH,
          __v: 0,
        });
        expect(created!._id).toMatch(/^[0-9a-f]{24}$/);
        expect(created!.createdAt).toBeInstanceOf(Date);
        expect(created!.updatedAt).toEqual(created!.createdAt);
      });

      it('stores one row with the member as an id, the link, the destination and the one tap time', async () => {
        const answer = await h.port().createDestinationLink(newLink());

        const rows = await h.storedDeeplinks();
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [
            '_id',
            'offer_id',
            'merchant_id',
            'user_id',
            'deeplink',
            'click_date',
            'source',
            'destination_url',
            'destination_hash',
            'createdAt',
            'updatedAt',
          ].sort(),
        );
        expect(rows[0]).toMatchObject({
          _id: answer.outcome === 'created' ? answer.row._id : 'not created',
          offer_id: OFFER,
          merchant_id: MERCHANT,
          user_id: MEMBER,
          deeplink: 'https://invol.co/minted-7001',
          click_date: [NOW],
          source: 'involve',
          destination_url: TARGET,
          destination_hash: HASH,
        });
      });

      it('stores the general link with an empty destination, and the network it is given', async () => {
        await h.port().createDestinationLink(
          newLink({
            source: 'optimise',
            destinationUrl: '',
            destinationHash: OTHER_HASH,
          }),
        );

        const [stored] = await h.storedDeeplinks();
        expect(stored).toMatchObject({
          source: 'optimise',
          destination_url: '',
          destination_hash: OTHER_HASH,
        });
      });

      it('answers duplicate for a second link of the same identity, and writes nothing', async () => {
        await h.seedDeeplinks([exactLink(1)]);
        const before = await h.storedDeeplinks();

        await expect(
          h.port().createDestinationLink(newLink()),
        ).resolves.toStrictEqual({ outcome: 'duplicate' });

        await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
      });

      it.each([
        ['another network', { source: 'optimise' }],
        ['another member', { user_id: OTHER_MEMBER }],
        ['another offer_id', { offer_id: OFFER + 1 }],
        ['another merchant_id', { merchant_id: MERCHANT + 1 }],
        ['another destination', { destination_hash: OTHER_HASH }],
        [
          'no destination hash, as a legacy row',
          { destination_hash: undefined },
        ],
      ])(
        'creates the link beside a stored row of %s, which is not its duplicate',
        async (_label, fields) => {
          await h.seedDeeplinks([exactLink(1, fields)]);

          const answer = await h.port().createDestinationLink(newLink());

          expect(answer.outcome).toBe('created');
          const rows = await h.storedDeeplinks();
          expect(rows).toHaveLength(2);
          expect(byId(rows, id('d1', 1)).deeplink).toBe(
            'https://invol.co/contract-1',
          );
        },
      );

      it('answers created to one and duplicate to the other when two insert the same link at once', async () => {
        const answers = await Promise.all([
          h.port().createDestinationLink(newLink()),
          h
            .port()
            .createDestinationLink(
              newLink({ deeplink: 'https://invol.co/minted-second' }),
            ),
        ]);

        expect(answers.map((answer) => answer.outcome).sort()).toEqual([
          'created',
          'duplicate',
        ]);
        const rows = await h.storedDeeplinks();
        expect(rows).toHaveLength(1);
        const winner = answers.find((answer) => answer.outcome === 'created');
        expect(rows[0].deeplink).toBe(
          winner?.outcome === 'created' ? winner.row.deeplink : 'none',
        );
      });

      it('throws when the store refuses the insert, and answers no duplicate', async () => {
        await expect(
          h.brokenPort().createDestinationLink(newLink()),
        ).rejects.toThrow();
      });

      it('throws for a member id that is not an ObjectId, and stores nothing', async () => {
        await expect(
          h.port().createDestinationLink(newLink({ userId: 'not-a-member' })),
        ).rejects.toThrow();

        await expect(h.storedDeeplinks()).resolves.toEqual([]);
      });
    });

    describe('recordXtraClick', () => {
      it('inserts the click row on a first click: the Xtra source, the member, the offer, the merchant, the link and the tap time, and no destination', async () => {
        await h.port().recordXtraClick(xtraClick());

        const rows = await h.storedDeeplinks();
        expect(rows).toHaveLength(1);
        expect(Object.keys(rows[0]).sort()).toEqual(
          [
            '_id',
            'source',
            'user_id',
            'offer_id',
            'merchant_id',
            'deeplink',
            'click_date',
            'createdAt',
            'updatedAt',
          ].sort(),
        );
        expect(rows[0]).toMatchObject({
          source: 'involve_xtra_click',
          user_id: MEMBER,
          offer_id: OFFER,
          merchant_id: MERCHANT,
          deeplink: 'https://invol.co/xtra-3001',
          click_date: [NOW],
        });
      });

      it('appends a later click to the same row and keeps the link the first click stored', async () => {
        await h.seedDeeplinks([xtraRow(1)]);

        await h
          .port()
          .recordXtraClick(
            xtraClick({ deeplink: 'https://invol.co/xtra-other' }),
          );
        await h.port().recordXtraClick(xtraClick({ clickedAt: LATER }));

        const rows = await h.storedDeeplinks();
        expect(rows).toHaveLength(1);
        expect(rows[0]._id).toBe(id('d3', 1));
        expect(rows[0].deeplink).toBe('https://invol.co/xtra-earlier-1');
        expect(rows[0].click_date).toEqual([STAMP, NOW, LATER]);
      });

      it.each([
        ['another member', { user_id: OTHER_MEMBER }],
        ['another offer_id', { offer_id: OFFER + 1 }],
        ['another merchant_id', { merchant_id: MERCHANT + 1 }],
        ['the Involve network', { source: 'involve' }],
        ['no source', { source: undefined }],
      ])(
        'leaves a stored row of %s alone and inserts the member a row of their own',
        async (_label, fields) => {
          await h.seedDeeplinks([xtraRow(1, fields)]);
          const [before] = await h.storedDeeplinks();

          await h.port().recordXtraClick(xtraClick());

          const rows = await h.storedDeeplinks();
          expect(rows).toHaveLength(2);
          expect(byId(rows, id('d3', 1))).toStrictEqual(before);
          const inserted = rows.find((stored) => stored._id !== id('d3', 1));
          expect(inserted).toMatchObject({
            source: 'involve_xtra_click',
            user_id: MEMBER,
            offer_id: OFFER,
            merchant_id: MERCHANT,
            click_date: [NOW],
          });
        },
      );

      it('appends to one row alone when two rows match, as nothing makes the row unique', async () => {
        await h.seedDeeplinks([xtraRow(1), xtraRow(2)]);

        await h.port().recordXtraClick(xtraClick());

        const rows = await h.storedDeeplinks();
        expect(rows).toHaveLength(2);
        expect(
          rows.map((stored) => (stored.click_date as Date[]).length).sort(),
        ).toEqual([1, 2]);
      });

      it('records each of two first clicks sent at once, in one row or in two', async () => {
        await Promise.all([
          h.port().recordXtraClick(xtraClick()),
          h.port().recordXtraClick(xtraClick({ clickedAt: LATER })),
        ]);

        const rows = await h.storedDeeplinks();
        expect([1, 2]).toContain(rows.length);
        const taps = rows.flatMap((stored) => stored.click_date as Date[]);
        expect(taps.map((tap) => tap.getTime()).sort()).toEqual([
          NOW.getTime(),
          LATER.getTime(),
        ]);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().recordXtraClick(xtraClick()),
        ).rejects.toThrow();
      });

      it('throws for a member id that is not an ObjectId, and stores nothing', async () => {
        await expect(
          h.port().recordXtraClick(xtraClick({ userId: 'not-a-member' })),
        ).rejects.toThrow();

        await expect(h.storedDeeplinks()).resolves.toEqual([]);
      });
    });

    describe('insertManualActivationReceipt', () => {
      it('stores the receipt under its id with every field as given: the member and the merchant as text, the numbers as numbers, the dates as dates', async () => {
        await h.port().insertManualActivationReceipt(receipt());

        await expect(h.storedReceipts()).resolves.toStrictEqual([
          {
            _id: id('c1', 1),
            user_id: MEMBER,
            merchant_id: '9001',
            offer_id: 9001,
            network_merchant_id: 9101,
            provider_offer_id: OFFER,
            provider_merchant_id: MERCHANT,
            catalog_offer_id: 9001,
            catalog_offer_source: 'manual',
            catalog_max_cap: 500,
            catalog_currency: 'THB',
            catalog_policy_version: 1_793_509_200_000,
            tracking_days: 30,
            confirm_days: 60,
            retention_days: 90,
            source: 'shop_detail_manual',
            deeplink: 'https://invol.co/manual-9001',
            expires_at: new Date('2027-02-17T05:00:00.000Z'),
            createdAt: NOW,
            updatedAt: NOW,
          },
        ]);
      });

      it('stores a second receipt of the same member and offer as a row of its own', async () => {
        await h.port().insertManualActivationReceipt(receipt());
        await h
          .port()
          .insertManualActivationReceipt(
            receipt({ id: id('c1', 2), createdAt: LATER, updatedAt: LATER }),
          );

        const rows = await h.storedReceipts();
        expect(rows.map((stored) => stored._id)).toEqual([
          id('c1', 1),
          id('c1', 2),
        ]);
        expect(rows[0].createdAt).toEqual(NOW);
        expect(rows[1].createdAt).toEqual(LATER);
      });

      it('throws for a receipt id that is stored already, and leaves the first receipt as it was', async () => {
        await h.port().insertManualActivationReceipt(receipt());
        const before = await h.storedReceipts();

        await expect(
          h
            .port()
            .insertManualActivationReceipt(
              receipt({ deeplink: 'https://invol.co/manual-second' }),
            ),
        ).rejects.toThrow();

        await expect(h.storedReceipts()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the insert', async () => {
        await expect(
          h.brokenPort().insertManualActivationReceipt(receipt()),
        ).rejects.toThrow();
      });

      it('throws for a receipt id that is not an ObjectId, and stores nothing', async () => {
        await expect(
          h
            .port()
            .insertManualActivationReceipt(receipt({ id: 'not-a-receipt' })),
        ).rejects.toThrow();

        await expect(h.storedReceipts()).resolves.toEqual([]);
      });
    });

    describe('touchExactDestination', () => {
      const touch = (
        fields: Partial<ExactDestinationRead> = {},
        clickedAt = NOW,
      ) => h.port().touchExactDestination(exactRead(fields), clickedAt);

      it('appends the tap time and answers the row as it is afterwards, whole, a field the schema does not declare too, with its ids as hex', async () => {
        await h.seedDeeplinks([
          exactLink(1, { __v: 0, legacy_note: 'kept from an older writer' }),
        ]);

        const touched = await touch();

        expectExactPortRow(touched, [
          '_id',
          'offer_id',
          'merchant_id',
          'user_id',
          'deeplink',
          'click_date',
          'source',
          'destination_url',
          'destination_hash',
          'createdAt',
          'updatedAt',
          '__v',
          'legacy_note',
        ]);
        expect(touched).toMatchObject({
          _id: id('d1', 1),
          offer_id: OFFER,
          merchant_id: MERCHANT,
          user_id: MEMBER,
          deeplink: 'https://invol.co/contract-1',
          click_date: [STAMP, NOW],
          source: 'involve',
          destination_url: TARGET,
          destination_hash: HASH,
          createdAt: STAMP,
          __v: 0,
          legacy_note: 'kept from an older writer',
        });
        const [stored] = await h.storedDeeplinks();
        expect(stored.click_date).toEqual([STAMP, NOW]);
        expect(stored.createdAt).toEqual(STAMP);
      });

      it('answers null when no link is stored, and stores none', async () => {
        await expect(touch()).resolves.toBeNull();

        await expect(h.storedDeeplinks()).resolves.toEqual([]);
      });

      it.each([
        ['another member', { user_id: OTHER_MEMBER }],
        ['another offer_id', { offer_id: OFFER + 1 }],
        ['another merchant_id', { merchant_id: MERCHANT + 1 }],
        ['another destination', { destination_hash: OTHER_HASH }],
        ['another network', { source: 'optimise' }],
        ['an Xtra click row', { source: 'involve_xtra_click' }],
        [
          'no destination hash, as a legacy row',
          { destination_hash: undefined },
        ],
      ])(
        'answers null for a stored row of %s, and leaves it as it was',
        async (_label, fields) => {
          await h.seedDeeplinks([exactLink(1, fields)]);
          const before = await h.storedDeeplinks();

          await expect(touch()).resolves.toBeNull();

          await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
        },
      );

      it('appends to the asked link alone when rows of other members, offers, merchants, destinations and networks are stored beside it', async () => {
        await h.seedDeeplinks([
          exactLink(2, { user_id: OTHER_MEMBER }),
          exactLink(3, { offer_id: OFFER + 1 }),
          exactLink(4, { merchant_id: MERCHANT + 1 }),
          exactLink(5, { destination_hash: OTHER_HASH }),
          exactLink(6, { source: 'optimise' }),
          exactLink(1),
        ]);
        const before = await h.storedDeeplinks();

        const touched = await touch();

        expect(touched?._id).toBe(id('d1', 1));
        const after = await h.storedDeeplinks();
        expect(byId(after, id('d1', 1)).click_date).toEqual([STAMP, NOW]);
        for (const n of [2, 3, 4, 5, 6]) {
          expect(byId(after, id('d1', n))).toStrictEqual(
            byId(before, id('d1', n)),
          );
        }
      });

      it('touches the link of the network it is asked for', async () => {
        await h.seedDeeplinks([exactLink(1, { source: 'optimise' })]);

        expect((await touch({ source: 'optimise' }))?.click_date).toEqual([
          STAMP,
          NOW,
        ]);
      });

      it('keeps both tap times when two touches land at once, and answers each caller a row that holds its own', async () => {
        await h.seedDeeplinks([exactLink(1)]);

        const [first, second] = await Promise.all([
          touch({}, NOW),
          touch({}, LATER),
        ]);

        const [stored] = await h.storedDeeplinks();
        const times = (stored.click_date as Date[]).map((tap) => tap.getTime());
        expect(times).toHaveLength(3);
        expect([...times].sort()).toEqual(
          [STAMP.getTime(), NOW.getTime(), LATER.getTime()].sort(),
        );
        expect(first?.click_date).toContainEqual(NOW);
        expect(second?.click_date).toContainEqual(LATER);
      });

      it('keeps every tap time when eight touches land at once', async () => {
        await h.seedDeeplinks([exactLink(1)]);
        const taps = Array.from(
          { length: 8 },
          (_unused, n) => new Date(NOW.getTime() + n * 1000),
        );

        const touched = await Promise.all(taps.map((tap) => touch({}, tap)));

        expect(touched.every((answer) => answer?._id === id('d1', 1))).toBe(
          true,
        );
        const [stored] = await h.storedDeeplinks();
        expect(
          (stored.click_date as Date[]).map((tap) => tap.getTime()).sort(),
        ).toEqual([STAMP, ...taps].map((tap) => tap.getTime()).sort());
      });

      it('throws when the store refuses the write, and answers no null', async () => {
        await expect(
          h.brokenPort().touchExactDestination(exactRead(), NOW),
        ).rejects.toThrow();
      });

      it('throws for a member id that is not an ObjectId', async () => {
        await h.seedDeeplinks([exactLink(1)]);

        await expect(touch({ userId: 'not-a-member' })).rejects.toThrow();
      });
    });

    describe('appendExactTap', () => {
      const tap = (fields: Partial<ExactDestinationRead> = {}) =>
        h.port().appendExactTap(exactRead(fields), NOW);

      it('appends the tap time to the link and answers nothing', async () => {
        await h.seedDeeplinks([exactLink(1)]);

        await expect(tap()).resolves.toBeUndefined();

        const [stored] = await h.storedDeeplinks();
        expect(stored.click_date).toEqual([STAMP, NOW]);
        expect(without(stored, 'click_date', 'updatedAt')).toStrictEqual({
          _id: id('d1', 1),
          offer_id: OFFER,
          merchant_id: MERCHANT,
          user_id: MEMBER,
          deeplink: 'https://invol.co/contract-1',
          source: 'involve',
          destination_url: TARGET,
          destination_hash: HASH,
          createdAt: STAMP,
        });
      });

      it('writes nothing when the link is gone, and does not fail', async () => {
        await expect(tap()).resolves.toBeUndefined();

        await expect(h.storedDeeplinks()).resolves.toEqual([]);
      });

      it.each([
        ['another member', { user_id: OTHER_MEMBER }],
        ['another offer_id', { offer_id: OFFER + 1 }],
        ['another merchant_id', { merchant_id: MERCHANT + 1 }],
        ['another destination', { destination_hash: OTHER_HASH }],
        ['another network', { source: 'optimise' }],
        [
          'no destination hash, as a legacy row',
          { destination_hash: undefined },
        ],
      ])('leaves a stored row of %s as it was', async (_label, fields) => {
        await h.seedDeeplinks([exactLink(1, fields)]);
        const before = await h.storedDeeplinks();

        await tap();

        await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
      });

      it('appends to the asked link alone when another member holds the same destination', async () => {
        await h.seedDeeplinks([
          exactLink(2, { user_id: OTHER_MEMBER }),
          exactLink(1),
        ]);
        const before = await h.storedDeeplinks();

        await tap();

        const after = await h.storedDeeplinks();
        expect(byId(after, id('d1', 1)).click_date).toEqual([STAMP, NOW]);
        expect(byId(after, id('d1', 2))).toStrictEqual(
          byId(before, id('d1', 2)),
        );
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().appendExactTap(exactRead(), NOW),
        ).rejects.toThrow();
      });
    });

    describe('appendLegacyTap', () => {
      it('appends the tap time to the hashless row with that id, and answers nothing', async () => {
        await h.seedDeeplinks([legacyLink(1)]);

        await expect(
          h.port().appendLegacyTap(id('d2', 1), NOW),
        ).resolves.toBeUndefined();

        const [stored] = await h.storedDeeplinks();
        expect(stored.click_date).toEqual([STAMP, NOW]);
        expect(without(stored, 'click_date', 'updatedAt')).toStrictEqual({
          _id: id('d2', 1),
          offer_id: OFFER,
          merchant_id: MERCHANT,
          user_id: MEMBER,
          deeplink: 'https://invol.co/legacy-1',
          source: 'involve',
          destination_url: '',
          createdAt: STAMP,
        });
      });

      it('leaves a row with that id alone once it holds a destination hash', async () => {
        await h.seedDeeplinks([legacyLink(1, { destination_hash: HASH })]);
        const before = await h.storedDeeplinks();

        await h.port().appendLegacyTap(id('d2', 1), NOW);

        await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
      });

      it('appends to the row with that id alone when another hashless row of the same member is stored', async () => {
        await h.seedDeeplinks([legacyLink(2), legacyLink(1)]);
        const before = await h.storedDeeplinks();

        await h.port().appendLegacyTap(id('d2', 1), NOW);

        const after = await h.storedDeeplinks();
        expect(byId(after, id('d2', 1)).click_date).toEqual([STAMP, NOW]);
        expect(byId(after, id('d2', 2))).toStrictEqual(
          byId(before, id('d2', 2)),
        );
      });

      it('writes nothing when the row is gone, and does not fail', async () => {
        await h.seedDeeplinks([legacyLink(2)]);
        const before = await h.storedDeeplinks();

        await expect(
          h.port().appendLegacyTap(id('d2', 1), NOW),
        ).resolves.toBeUndefined();

        await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().appendLegacyTap(id('d2', 1), NOW),
        ).rejects.toThrow();
      });

      it('throws for a link id that is not an ObjectId, and changes nothing', async () => {
        await h.seedDeeplinks([legacyLink(1)]);
        const before = await h.storedDeeplinks();

        await expect(
          h.port().appendLegacyTap('not-a-link', NOW),
        ).rejects.toThrow();

        await expect(h.storedDeeplinks()).resolves.toStrictEqual(before);
      });
    });

    describe('saveTrackingRelink', () => {
      it('sets the six fields of the repair on the card and leaves every other field as it was', async () => {
        await h.seedOffers([card({ consecutive_mint_failures: 4 })]);
        const [before] = await h.storedOffers();

        await expect(
          h.port().saveTrackingRelink(CARD, relink()),
        ).resolves.toBeUndefined();

        const [after] = await h.storedOffers();
        expect(without(after, 'updatedAt')).toStrictEqual({
          ...without(before, 'updatedAt'),
          tracking_link: 'https://invol.co/relinked-7501',
          provider_offer_id: 7501,
          provider_merchant_id: 8501,
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
          partner_last_synced_at: NOW,
        });
      });

      it('never writes availability: a hidden card stays hidden, even when the whole shared patch is handed over', async () => {
        await h.seedOffers([card(HIDDEN_EARLIER)]);
        const wholePatch = {
          ...relink(),
          partner_availability: 'available',
        } as TrackingRelink;

        await h.port().saveTrackingRelink(CARD, wholePatch);

        const [after] = await h.storedOffers();
        expect(after.partner_availability).toBe('unavailable');
        expect(after.partner_hidden_reason).toBe('partner_dropped');
        expect(after.provider_offer_id).toBe(7501);
      });

      it('repairs the card with that id alone', async () => {
        await h.seedOffers([otherCard(), card()]);
        const before = await h.storedOffers();

        await h.port().saveTrackingRelink(CARD, relink());

        const after = await h.storedOffers();
        expect(byId(after, CARD).provider_offer_id).toBe(7501);
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('writes nothing when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(
          h.port().saveTrackingRelink(CARD, relink()),
        ).resolves.toBeUndefined();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().saveTrackingRelink(CARD, relink()),
        ).rejects.toThrow();
      });

      it('throws for a card id that is not an ObjectId, and changes nothing', async () => {
        await h.seedOffers([card()]);
        const before = await h.storedOffers();

        await expect(
          h.port().saveTrackingRelink('not-a-card', relink()),
        ).rejects.toThrow();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });
    });

    describe('countBrandMintFailure', () => {
      it('counts the first failure of a card that has no count, stamps both circuit dates, and answers the five fields the circuit reads', async () => {
        await h.seedOffers([card({ tracking_liveness_skip_auto_hide: false })]);

        const counted = await h.port().countBrandMintFailure(CARD, NOW);

        expectExactPortRow(counted, [
          'consecutive_mint_failures',
          'tracking_liveness_skip_auto_hide',
          'offer_id',
          'offer_name',
          'offer_name_display',
        ]);
        expect(counted).toStrictEqual({
          consecutive_mint_failures: 1,
          tracking_liveness_skip_auto_hide: false,
          offer_id: OFFER,
          offer_name: 'Contract Shop',
          offer_name_display: 'Contract Shop Display',
        });
        const [stored] = await h.storedOffers();
        expect(stored).toMatchObject({
          consecutive_mint_failures: 1,
          mint_circuit_last_failure_at: NOW,
          mint_circuit_updated_at: NOW,
          partner_availability: 'available',
        });
      });

      it('adds one to a stored count and answers the count after', async () => {
        await h.seedOffers([card({ consecutive_mint_failures: 3 })]);

        const counted = await h.port().countBrandMintFailure(CARD, NOW);

        expect(counted?.consecutive_mint_failures).toBe(4);
        expect((await h.storedOffers())[0].consecutive_mint_failures).toBe(4);
      });

      it('answers a row with no key for a field the card lacks', async () => {
        await h.seedOffers([{ id: CARD, source: 'involve', offer_id: OFFER }]);

        const counted = await h.port().countBrandMintFailure(CARD, NOW);

        expectExactPortRow(counted, ['consecutive_mint_failures', 'offer_id']);
        expect(counted).toStrictEqual({
          consecutive_mint_failures: 1,
          offer_id: OFFER,
        });
      });

      it('changes the count and the two circuit dates of the card and nothing else', async () => {
        await h.seedOffers([card({ consecutive_mint_failures: 3 })]);
        const [before] = await h.storedOffers();

        await h.port().countBrandMintFailure(CARD, NOW);

        const [after] = await h.storedOffers();
        expect(without(after, 'updatedAt')).toStrictEqual({
          ...without(before, 'updatedAt'),
          consecutive_mint_failures: 4,
          mint_circuit_last_failure_at: NOW,
          mint_circuit_updated_at: NOW,
        });
      });

      it('counts on the card with that id alone', async () => {
        await h.seedOffers([
          otherCard(),
          card({ consecutive_mint_failures: 3 }),
        ]);
        const before = await h.storedOffers();

        await h.port().countBrandMintFailure(CARD, NOW);

        const after = await h.storedOffers();
        expect(byId(after, CARD).consecutive_mint_failures).toBe(4);
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('answers null when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(
          h.port().countBrandMintFailure(CARD, NOW),
        ).resolves.toBeNull();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('counts both of two failures sent at once, and exactly one of them reads the count that trips the circuit', async () => {
        const before = BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD - 2;
        await h.seedOffers([card({ consecutive_mint_failures: before })]);

        const counted = await Promise.all([
          h.port().countBrandMintFailure(CARD, NOW),
          h.port().countBrandMintFailure(CARD, LATER),
        ]);

        expect(
          counted
            .map((answer) => answer?.consecutive_mint_failures)
            .sort((a, b) => Number(a) - Number(b)),
        ).toEqual([before + 1, before + 2]);
        expect(
          counted.filter(
            (answer) =>
              Number(answer?.consecutive_mint_failures) >=
              BRAND_MINT_CIRCUIT_FAILURE_THRESHOLD,
          ),
        ).toHaveLength(1);
        expect((await h.storedOffers())[0].consecutive_mint_failures).toBe(
          before + 2,
        );
      });

      it('counts every one of eight failures sent at once, and no two callers read the same count', async () => {
        await h.seedOffers([card({ consecutive_mint_failures: 3 })]);

        const counted = await Promise.all(
          Array.from({ length: 8 }, () =>
            h.port().countBrandMintFailure(CARD, NOW),
          ),
        );

        expect(
          counted
            .map((answer) => Number(answer?.consecutive_mint_failures))
            .sort((a, b) => a - b),
        ).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
        expect((await h.storedOffers())[0].consecutive_mint_failures).toBe(11);
      });

      it('throws when the store refuses the write, and answers no null', async () => {
        await expect(
          h.brokenPort().countBrandMintFailure(CARD, NOW),
        ).rejects.toThrow();
      });

      it('throws for a card id that is not an ObjectId', async () => {
        await expect(
          h.port().countBrandMintFailure('not-a-card', NOW),
        ).rejects.toThrow();
      });
    });

    describe('hideLiveBrandAfterMintFailures', () => {
      const hide = (offerId = CARD) =>
        h.port().hideLiveBrandAfterMintFailures(offerId, HIDE);

      it('hides a live card, answers true, and saves why, when, who and that it was live', async () => {
        await h.seedOffers([card({ consecutive_mint_failures: 10 })]);
        const [before] = await h.storedOffers();

        await expect(hide()).resolves.toBe(true);

        const [after] = await h.storedOffers();
        expect(without(after, 'updatedAt')).toStrictEqual({
          ...without(before, 'updatedAt'),
          ...hiddenFields(true),
        });
      });

      it.each([
        ['has no status', { status: undefined }],
        ['has no disabled flag', { disabled: undefined }],
        ['has no availability', { partner_availability: undefined }],
        ['has no cashback answer', { cashback_allowed: undefined }],
        ['has a null cashback answer', { cashback_allowed: null }],
        ['the team did not pin', { tracking_liveness_skip_auto_hide: false }],
      ])(
        'hides a card that %s, as a legacy row is live',
        async (_label, fields) => {
          await h.seedOffers([card(fields)]);

          await expect(hide()).resolves.toBe(true);

          expect((await h.storedOffers())[0]).toMatchObject(hiddenFields(true));
        },
      );

      it.each([
        ['is switched off', { disabled: true }],
        ['is pending review', { status: 'pending_review' }],
        ['is rejected', { status: 'rejected' }],
        ['is unavailable already', HIDDEN_EARLIER],
        ['forbids cashback', { cashback_allowed: false }],
        ['the team pinned', { tracking_liveness_skip_auto_hide: true }],
      ])(
        'answers false for a card that %s, and leaves it as it was',
        async (_label, fields) => {
          await h.seedOffers([card(fields)]);
          const before = await h.storedOffers();

          await expect(hide()).resolves.toBe(false);

          await expect(h.storedOffers()).resolves.toStrictEqual(before);
        },
      );

      it('hides the card with that id alone', async () => {
        await h.seedOffers([otherCard(), card()]);
        const before = await h.storedOffers();

        await expect(hide()).resolves.toBe(true);

        const after = await h.storedOffers();
        expect(byId(after, CARD).partner_availability).toBe('unavailable');
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('answers false when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(hide()).resolves.toBe(false);

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('saves who hid the card as it is told', async () => {
        await h.seedOffers([card()]);

        await h.port().hideLiveBrandAfterMintFailures(CARD, {
          now: LATER,
          actor: { type: 'admin', id: 'admin-7', label: 'Ops admin' },
        });

        expect((await h.storedOffers())[0]).toMatchObject({
          partner_hidden_at: LATER,
          partner_last_synced_at: LATER,
          partner_hidden_by_type: 'admin',
          partner_hidden_by_id: 'admin-7',
          partner_hidden_by_label: 'Ops admin',
        });
      });

      it('lets one of two hides sent at once win: one answers true, the other false, and the card is hidden once', async () => {
        await h.seedOffers([card()]);

        const answers = await Promise.all([hide(), hide()]);

        expect([...answers].sort()).toEqual([false, true]);
        expect((await h.storedOffers())[0]).toMatchObject(hiddenFields(true));
      });

      it('throws when the store refuses the write, and answers no false', async () => {
        await expect(
          h.brokenPort().hideLiveBrandAfterMintFailures(CARD, HIDE),
        ).rejects.toThrow();
      });
    });

    describe('hideListedBrandAfterMintFailures', () => {
      const hide = (offerId = CARD) =>
        h.port().hideListedBrandAfterMintFailures(offerId, HIDE);

      it.each([
        ['is switched off', { disabled: true }],
        ['is pending review', { status: 'pending_review' }],
        ['is rejected', { status: 'rejected' }],
        ['forbids cashback', { cashback_allowed: false }],
        ['is live', {}],
        ['has no availability', { partner_availability: undefined }],
      ])(
        'hides a listed card that %s, answers true, and marks it as not having been live',
        async (_label, fields) => {
          await h.seedOffers([card(fields)]);
          const [before] = await h.storedOffers();

          await expect(hide()).resolves.toBe(true);

          const [after] = await h.storedOffers();
          expect(without(after, 'updatedAt')).toStrictEqual({
            ...without(before, 'updatedAt'),
            ...hiddenFields(false),
          });
        },
      );

      it.each([
        ['is unavailable already', HIDDEN_EARLIER],
        ['the team pinned', { tracking_liveness_skip_auto_hide: true }],
      ])(
        'answers false for a card that %s, and leaves it, its reason and its date as they were',
        async (_label, fields) => {
          await h.seedOffers([card(fields)]);
          const before = await h.storedOffers();

          await expect(hide()).resolves.toBe(false);

          await expect(h.storedOffers()).resolves.toStrictEqual(before);
        },
      );

      it('hides the card with that id alone', async () => {
        await h.seedOffers([otherCard(), card({ disabled: true })]);
        const before = await h.storedOffers();

        await expect(hide()).resolves.toBe(true);

        const after = await h.storedOffers();
        expect(byId(after, CARD).partner_hidden_was_live).toBe(false);
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('answers false when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(hide()).resolves.toBe(false);

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the write, and answers no false', async () => {
        await expect(
          h.brokenPort().hideListedBrandAfterMintFailures(CARD, HIDE),
        ).rejects.toThrow();
      });
    });

    describe('markBrandUnavailableAfterMintFailures', () => {
      const mark = (offerId = CARD) =>
        h.port().markBrandUnavailableAfterMintFailures(offerId, NOW);

      it('refreshes the sync fields of a card hidden already and keeps its reason, its date and who hid it', async () => {
        await h.seedOffers([card(HIDDEN_EARLIER)]);
        const [before] = await h.storedOffers();

        await expect(mark()).resolves.toBeUndefined();

        const [after] = await h.storedOffers();
        expect(without(after, 'updatedAt')).toStrictEqual({
          ...without(before, 'updatedAt'),
          partner_availability: 'unavailable',
          partner_last_synced_at: NOW,
          partner_last_sync_state: 'succeeded',
          partner_last_sync_error: null,
        });
        expect(after.partner_hidden_reason).toBe('partner_dropped');
        expect(after.partner_hidden_at).toEqual(STAMP);
      });

      it('marks a listed card unavailable without a reason', async () => {
        await h.seedOffers([card()]);

        await mark();

        const [after] = await h.storedOffers();
        expect(after.partner_availability).toBe('unavailable');
        expect(after.partner_last_sync_state).toBe('succeeded');
        expect(Object.keys(after)).not.toContain('partner_hidden_reason');
        expect(Object.keys(after)).not.toContain('partner_hidden_was_live');
      });

      it('leaves a card the team pinned as it was', async () => {
        await h.seedOffers([card({ tracking_liveness_skip_auto_hide: true })]);
        const before = await h.storedOffers();

        await mark();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('marks the card with that id alone', async () => {
        await h.seedOffers([otherCard(), card()]);
        const before = await h.storedOffers();

        await mark();

        const after = await h.storedOffers();
        expect(byId(after, CARD).partner_availability).toBe('unavailable');
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('writes nothing when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(mark()).resolves.toBeUndefined();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().markBrandUnavailableAfterMintFailures(CARD, NOW),
        ).rejects.toThrow();
      });
    });

    describe('closeBrandMintCircuit', () => {
      it('sets the count to zero, clears the last failure and stamps the circuit date, and leaves a hidden card hidden', async () => {
        await h.seedOffers([
          card({
            ...hiddenFields(true),
            consecutive_mint_failures: 10,
            mint_circuit_last_failure_at: STAMP,
            mint_circuit_updated_at: STAMP,
          }),
        ]);
        const [before] = await h.storedOffers();

        await expect(
          h.port().closeBrandMintCircuit(CARD, LATER),
        ).resolves.toBeUndefined();

        const [after] = await h.storedOffers();
        expect(without(after, 'updatedAt')).toStrictEqual({
          ...without(before, 'updatedAt'),
          consecutive_mint_failures: 0,
          mint_circuit_last_failure_at: null,
          mint_circuit_updated_at: LATER,
        });
        expect(after.partner_availability).toBe('unavailable');
      });

      it('closes the circuit of a card that never failed, storing a zero count', async () => {
        await h.seedOffers([card()]);

        await h.port().closeBrandMintCircuit(CARD, NOW);

        expect((await h.storedOffers())[0]).toMatchObject({
          consecutive_mint_failures: 0,
          mint_circuit_last_failure_at: null,
          mint_circuit_updated_at: NOW,
          partner_availability: 'available',
        });
      });

      it('closes the circuit of the card with that id alone', async () => {
        await h.seedOffers([
          otherCard(),
          card({ consecutive_mint_failures: 4 }),
        ]);
        const before = await h.storedOffers();

        await h.port().closeBrandMintCircuit(CARD, NOW);

        const after = await h.storedOffers();
        expect(byId(after, CARD).consecutive_mint_failures).toBe(0);
        expect(byId(after, OTHER_CARD)).toStrictEqual(byId(before, OTHER_CARD));
      });

      it('writes nothing when the card is gone, and stores no new row', async () => {
        await h.seedOffers([otherCard()]);
        const before = await h.storedOffers();

        await expect(
          h.port().closeBrandMintCircuit(CARD, NOW),
        ).resolves.toBeUndefined();

        await expect(h.storedOffers()).resolves.toStrictEqual(before);
      });

      it('throws when the store refuses the write', async () => {
        await expect(
          h.brokenPort().closeBrandMintCircuit(CARD, NOW),
        ).rejects.toThrow();
      });
    });
  });
}
