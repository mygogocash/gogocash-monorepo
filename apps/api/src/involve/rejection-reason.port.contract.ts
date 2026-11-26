import type { ConversionRejectionReasonType } from 'src/common/conversion-rejection-reason';

import type { RejectionReasonPort } from './rejection-reason.port';

export interface RejectionReasonContractHarness {
  port(): RejectionReasonPort;
  reset(): Promise<void>;
  seedUnmapped(rows: readonly Record<string, unknown>[]): Promise<void>;
  seedMaps(rows: readonly Record<string, unknown>[]): Promise<void>;
  unmapped(): Promise<Record<string, unknown>[]>;
  maps(): Promise<Record<string, unknown>[]>;
  brokenPort(): RejectionReasonPort;
}

const NOW = new Date('2026-11-22T05:00:00.000Z');

export function describeRejectionReasonPortContract(
  name: string,
  harness: () => RejectionReasonContractHarness,
): void {
  describe(`RejectionReasonPort contract: ${name}`, () => {
    let h: RejectionReasonContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('loadMappingOverrideRows answers every saved mapping', async () => {
      await h.seedMaps([
        { note_key: 'known', type: 'shop_cant_find', mapped_at: NOW },
        { note_key: 'other', type: 'other', mapped_at: NOW },
      ]);
      const rows = await h.port().loadMappingOverrideRows();
      expect(rows).toEqual([
        { note_key: 'known', type: 'shop_cant_find' },
        { note_key: 'other', type: 'other' },
      ]);
    });

    it('queueUnmapped upserts open and increments sightings for a new conversion id', async () => {
      await h.port().queueUnmapped({
        noteKey: 'new note',
        sampleNote: 'New note',
        source: 'involve',
        conversionId: 42,
        maxSampleLength: 200,
        exampleConversionLimit: 5,
      });
      const rows = await h.unmapped();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          note_key: 'new note',
          open: true,
          sightings: 1,
          example_conversion_ids: [42],
        }),
      );
    });

    it('queueUnmapped does not reopen a closed row', async () => {
      await h.seedUnmapped([
        {
          note_key: 'closed',
          open: false,
          sightings: 2,
          sample_note: 'Closed',
          source: 'involve',
          first_seen_at: NOW,
          last_seen_at: NOW,
          example_conversion_ids: [1],
        },
      ]);
      await h.port().queueUnmapped({
        noteKey: 'closed',
        sampleNote: 'Closed again',
        source: 'involve',
        conversionId: 2,
        maxSampleLength: 200,
        exampleConversionLimit: 5,
      });
      const row = (await h.unmapped())[0];
      expect(row.open).toBe(false);
      expect(row.sightings).toBe(3);
    });

    it('listOpenUnmapped returns only open rows, newest last_seen_at first', async () => {
      await h.seedUnmapped([
        {
          note_key: 'old',
          open: true,
          last_seen_at: new Date('2026-11-20T00:00:00.000Z'),
          first_seen_at: NOW,
          sample_note: 'old',
          source: 'involve',
          sightings: 1,
        },
        {
          note_key: 'new',
          open: true,
          last_seen_at: new Date('2026-11-21T00:00:00.000Z'),
          first_seen_at: NOW,
          sample_note: 'new',
          source: 'involve',
          sightings: 1,
        },
        {
          note_key: 'shut',
          open: false,
          last_seen_at: NOW,
          first_seen_at: NOW,
          sample_note: 'shut',
          source: 'involve',
          sightings: 1,
        },
      ]);
      const rows = await h.port().listOpenUnmapped(10);
      expect(rows.map((row) => row.note_key)).toEqual(['new', 'old']);
    });

    it('upsertMapping and closeUnmappedForNote save the type and close the list', async () => {
      await h.seedUnmapped([
        {
          note_key: 'to map',
          open: true,
          sample_note: 'To map',
          source: 'involve',
          sightings: 1,
          first_seen_at: NOW,
          last_seen_at: NOW,
        },
      ]);
      const previous = await h.port().upsertMapping({
        noteKey: 'to map',
        type: 'item_no_earn' as ConversionRejectionReasonType,
        actorId: 'admin-1',
        mappedAt: NOW,
      });
      expect(previous).toBeNull();
      await h.port().closeUnmappedForNote({
        noteKey: 'to map',
        type: 'item_no_earn' as ConversionRejectionReasonType,
        actorId: 'admin-1',
        mappedAt: NOW,
      });
      expect((await h.maps())[0]).toEqual(
        expect.objectContaining({ type: 'item_no_earn', mapped_by: 'admin-1' }),
      );
      expect((await h.unmapped())[0].open).toBe(false);
    });

    it('throws when the store fails instead of answering empty', async () => {
      await expect(h.brokenPort().loadMappingOverrideRows()).rejects.toThrow();
    });
  });
}
