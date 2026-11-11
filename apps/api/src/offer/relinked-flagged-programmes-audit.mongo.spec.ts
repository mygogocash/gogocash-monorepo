import { UnprocessableEntityException } from '@nestjs/common';
import mongoose from 'mongoose';

import {
  localMongoDatabaseUri,
  optionalLocalMongoUri,
} from 'src/test-support/local-mongo-uri';

import { runRelinkedFlaggedAudit } from '../../scripts/audit-relinked-flagged-programmes';
import { readOnlyAuditDb } from '../../scripts/read-only-audit-cli';
import {
  assertInvolveCardAllowsCashback,
  involveProgrammeForbidsCashback,
} from './cashback-allowed';
import { Offer, OfferSchema } from './schemas/offer.schema';

/**
 * #4414 against a REAL replica set: the relinked-card audit and the card check
 * agree on stored rows, and the sentences of step 4 of
 * docs/runbooks/cashback-allowed-flag.md hold.
 *
 * relinked-flagged-programmes-audit.spec.ts feeds the audit a hand-written
 * stand-in for `offers` that applies Mongo's type-sensitive matching by rule
 * (the number 4635 never matches the text '4635'). That stand-in is only as
 * right as the rule it encodes, so this spec runs the same script, through the
 * same read-only facade, against Mongo itself. Rows are written raw so that a
 * text id and a legacy row with no `source` are stored exactly as written, as
 * a row written outside Mongoose would be (the schema types the id as a
 * Number, so Mongoose would cast a text id on write).
 *
 * Skipped unless QA_LOCAL_MONGO_URI is a loopback replica set, as the other
 * *.mongo.spec.ts suites (CI sets none). Run it with
 * `npm run test:mongo -w gogocash-api -- src/offer/relinked-flagged-programmes-audit.mongo.spec.ts`.
 * It runs in its own database, dropped in afterAll, and the audit only reads.
 */
const baseMongoUri = optionalLocalMongoUri(process.env.QA_LOCAL_MONGO_URI);
const suite = baseMongoUri ? describe : describe.skip;

const KIWI = 4635; // an Involve row that says No
const B2S = 3337; // a legacy row (no source) that says No
const CLEAN = 5001; // a programme nobody flagged
const SHARED = 7001; // a programme two cards wrap, itself unflagged
const SHARED_TEXT = 7002; // the same, wrapped by a card that stores it as text

/** An Involve row, as the partner sync writes it. */
function involveRow(offerId: number, extra: Record<string, unknown> = {}) {
  return {
    source: 'involve',
    offer_id: offerId,
    merchant_id: offerId,
    status: 'approved',
    offer_name: `Offer ${offerId}`,
    ...extra,
  };
}

/** A legacy row: the `source` field is missing, not null. */
function legacyRow(offerId: number, extra: Record<string, unknown> = {}) {
  const { source: _source, ...row } = involveRow(offerId, extra);
  return row;
}

const ROWS: Record<string, unknown>[] = [
  // Programmes.
  involveRow(KIWI, { offer_name: 'Kiwi', cashback_allowed: false }),
  legacyRow(B2S, { offer_name: 'B2S', cashback_allowed: false }),
  involveRow(CLEAN, { offer_name: 'Clean programme' }),
  involveRow(SHARED, { offer_name: 'Shared programme' }),
  involveRow(SHARED_TEXT, { offer_name: 'Shared programme (text)' }),
  // Cards (an offer id of 1200xx is a catalogue id that wraps another id).
  involveRow(120001, { offer_name: 'Card A', provider_offer_id: KIWI }),
  involveRow(120002, { offer_name: 'Card B', provider_offer_id: '4635' }),
  legacyRow(120003, { offer_name: 'Card C', provider_offer_id: '3337' }),
  involveRow(120004, { offer_name: 'Card D', provider_offer_id: CLEAN }),
  // Card E: the row that wraps is hidden, its legacy twin is live.
  involveRow(120005, {
    offer_name: 'Card E',
    provider_offer_id: KIWI,
    disabled: true,
  }),
  legacyRow(120005, { offer_name: 'Card E twin' }),
  // Card F: its only row is hidden.
  involveRow(120006, {
    offer_name: 'Card F',
    provider_offer_id: KIWI,
    disabled: true,
  }),
  // Card G: another network's row never counts.
  involveRow(120007, {
    source: 'optimise',
    offer_name: 'Card G',
    provider_offer_id: KIWI,
  }),
  // Card H: a row that stores its own id wraps nothing.
  involveRow(120008, { offer_name: 'Card H', provider_offer_id: 120008 }),
  // Cards X and X2 say No themselves; card Y is X's sibling and says nothing.
  // X and Y are the runbook's sibling case (step 4): a No on one relinked card
  // never refuses another card that wraps the same programme. Widening that
  // rule is a product decision (#4414 item 1): change this pair and the
  // runbook together.
  involveRow(120009, {
    offer_name: 'Card X',
    provider_offer_id: SHARED,
    cashback_allowed: false,
  }),
  involveRow(120010, { offer_name: 'Card Y', provider_offer_id: SHARED }),
  involveRow(120011, {
    offer_name: 'Card X2',
    provider_offer_id: '7002',
    cashback_allowed: false,
  }),
];

suite('Relinked-card audit and card check on real Mongo (#4414)', () => {
  jest.setTimeout(120_000);

  const database = `relinked_audit_${process.pid}_${Date.now()}`;
  const mongoUri = baseMongoUri
    ? localMongoDatabaseUri(baseMongoUri, database)
    : '';
  let connection: mongoose.Connection;
  let offerModel: mongoose.Model<Offer>;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoUri, { autoIndex: false, autoCreate: false })
      .asPromise();
    offerModel = connection.model<Offer>(Offer.name, OfferSchema);
    await offerModel.createCollection();
    await offerModel.collection.insertMany(ROWS);
  });

  afterAll(async () => {
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  });

  /** True for the 422 refusal; any other error is a failed read, not a refusal. */
  async function cardCheckRefuses(offerId: number): Promise<boolean> {
    try {
      await assertInvolveCardAllowsCashback(offerModel, offerId);
      return false;
    } catch (error) {
      if (error instanceof UnprocessableEntityException) return true;
      throw error;
    }
  }

  it('the audit lists a live card whose wrapped programme id is a number or text, and counts a card with no live row once as hidden', async () => {
    const summary = await runRelinkedFlaggedAudit(
      readOnlyAuditDb(connection.db, 30_000),
    );

    expect(
      summary.live.map(({ name, offer_id, programme_id }) => ({
        name,
        offer_id,
        programme_id,
      })),
    ).toEqual([
      { name: 'Card A', offer_id: '...0001', programme_id: '4635' },
      { name: 'Card B', offer_id: '...0002', programme_id: '4635' },
      { name: 'Card C', offer_id: '...0003', programme_id: '3337' },
      // Listed by its live twin row, as the mint loads any live row of a card.
      { name: 'Card E twin', offer_id: '...0005', programme_id: '4635' },
    ]);
    expect(summary.hidden).toBe(1);
  });

  // A to H are the audit's cards (listed, counted as hidden, or skipped): the
  // card check must refuse exactly the ones the audit lists or counts. X, X2, Y
  // and the shared programme are runbook step 4 cases, which the audit never
  // lists because none of them wraps a flagged programme.
  it.each<[string, number, boolean]>([
    ['A: wraps a flagged programme as a number', 120001, true],
    ['B: wraps a flagged programme as text', 120002, true],
    ['C: a legacy card row wraps a legacy flagged row as text', 120003, true],
    ['D: wraps a programme nobody flagged', 120004, false],
    ['E: only its hidden row wraps a flagged programme', 120005, true],
    ['F: its only row is hidden and wraps a flagged programme', 120006, true],
    ['G: only another network wraps it', 120007, false],
    ['H: its row stores its own id', 120008, false],
    ['X: its own row says No', 120009, true],
    ["Y: X's sibling, which wraps the same unflagged programme", 120010, false],
    ['X2: its own row says No', 120011, true],
    ["the shared programme's own mint", SHARED, false],
  ])(
    'the card check answers for card %s: refused is %s',
    async (_label, offerId, refused) => {
      await expect(cardCheckRefuses(offerId)).resolves.toBe(refused);
    },
  );

  it('a No on a relinked card counts for the programme in the manual-link check, the in-mint relink and the backup partner only while the card stores the programme id as a number (runbook step 4)', async () => {
    // The read is `{ offer_id } or { provider_offer_id }`, built through
    // Mongoose, which casts a text value in a filter to the schema's Number. So
    // card X (stored 7001) is found and card X2 (stored '7002') is not, whatever
    // the filter says. The audit and the card check read the stored value
    // instead (the audit through the native driver, the card check through
    // `distinct`), which is why they see both.
    await expect(
      involveProgrammeForbidsCashback(offerModel, SHARED),
    ).resolves.toBe(true);
    await expect(
      involveProgrammeForbidsCashback(offerModel, SHARED_TEXT),
    ).resolves.toBe(false);
  });
});
