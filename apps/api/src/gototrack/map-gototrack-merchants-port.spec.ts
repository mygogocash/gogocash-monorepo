/**
 * Isolated because it mocks `mongoose` wholesale. The sibling
 * `map-gototrack-merchants.spec.ts` drives `runMapMerchants` through a fake
 * port and must keep the real module graph, so these two cannot share a file.
 *
 * What is under test is narrow but load-bearing: the audit's verdicts must all
 * derive from ONE proven catalogue read. Involve exposes no per-offer endpoint,
 * so every lookup resolves against a shared index whose service-level cache has
 * a 5-minute TTL. An earlier version of this port called
 * `InvolveService.findOfferByOfferId` per merchant, which re-entered
 * `loadOfferIndex` and swallowed any fault into the same `null` a genuine miss
 * returns — so a run that outlived the TTL reported an infra timeout as
 * `identity unproven: provider returned no row`.
 */
jest.mock('mongoose', () => ({
  connection: { db: { collection: () => ({}) } },
}));

import { createMongoosePort } from '../../scripts/map-gototrack-merchants';

function involveStub(rows: Array<Record<string, unknown>>) {
  const index = new Map<number, Record<string, unknown>>();
  for (const row of rows) index.set(Number(row.offer_id), row);
  return {
    calls: 0,
    async loadOfferIndex() {
      this.calls += 1;
      return index;
    },
  };
}

describe('createMongoosePort — offer resolution derives from one warmed read', () => {
  it('reads the catalogue once no matter how many merchants are resolved', async () => {
    const involve = involveStub([
      { offer_id: 5030, merchant_id: 101 },
      { offer_id: 4341, merchant_id: 202 },
    ]);
    const port = createMongoosePort(involve);

    await port.warmRemoteOfferIndex();
    await port.findRemoteInvolveOffer(5030);
    await port.findRemoteInvolveOffer(4341);
    await port.findRemoteInvolveOffer(5030);

    expect(involve.calls).toBe(1);
  });

  it('resolves a warmed offer to its provider row', async () => {
    const involve = involveStub([{ offer_id: 5030, merchant_id: 101 }]);
    const port = createMongoosePort(involve);

    await port.warmRemoteOfferIndex();

    expect(await port.findRemoteInvolveOffer(5030)).toMatchObject({
      offer_id: 5030,
      merchant_id: 101,
    });
  });

  it('returns null for an offer genuinely absent from the warmed catalogue', async () => {
    const involve = involveStub([{ offer_id: 5030, merchant_id: 101 }]);
    const port = createMongoosePort(involve);

    await port.warmRemoteOfferIndex();

    // A real miss. Distinguishable from a fault only because the read that
    // built this index is known to have succeeded.
    expect(await port.findRemoteInvolveOffer(9999)).toBeNull();
  });

  it('refuses to resolve before the catalogue is warmed rather than reading lazily', async () => {
    const involve = involveStub([{ offer_id: 5030, merchant_id: 101 }]);
    const port = createMongoosePort(involve);

    // Must throw, not fall back to a lazy read: a lazy read is what turns one
    // provider fault into 47 per-merchant "identity unproven" verdicts.
    await expect(port.findRemoteInvolveOffer(5030)).rejects.toThrow(
      /not warmed/i,
    );
    expect(involve.calls).toBe(0);
  });

  it('rejects a row whose offer_id does not match the id requested', async () => {
    // The index is keyed on offer_id so this should not happen, but what this
    // port returns is PERSISTED onto the merchant: a mismatch would write one
    // merchant's commissions against another's id.
    const involve = involveStub([]);
    (await involve.loadOfferIndex()).set(5030, {
      offer_id: 5031,
      merchant_id: 101,
    });
    involve.calls = 0;
    const port = createMongoosePort(involve);

    await port.warmRemoteOfferIndex();

    expect(await port.findRemoteInvolveOffer(5030)).toBeNull();
  });

  it('propagates a catalogue fault out of the warm-up instead of resolving empty', async () => {
    const involve = {
      calls: 0,
      async loadOfferIndex(): Promise<Map<number, Record<string, unknown>>> {
        this.calls += 1;
        throw new Error('OFFER_INDEX_TIMEOUT');
      },
    };
    const port = createMongoosePort(involve);

    await expect(port.warmRemoteOfferIndex()).rejects.toThrow(
      'OFFER_INDEX_TIMEOUT',
    );
  });
});
