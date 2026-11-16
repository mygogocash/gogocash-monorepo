import type { MediaOriginalRecord, MediaPort } from './media.port';

/**
 * The contract every `MediaPort` adapter keeps (#6396 Part 1). The MongoDB
 * adapter runs it now; a Postgres adapter runs the same suite.
 *
 * The method returns no row, so there is no plain-row check on it. The stored
 * mapping is read outside the port.
 */
export interface MediaContractHarness {
  port(): MediaPort;
  reset(): Promise<void>;
  /** Every archive row, without a generated `_id` or `__v`. */
  stored(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): MediaPort;
}

const RECORD: MediaOriginalRecord = {
  object_key: 'brands/xyz.webp',
  served_url: 'https://media.gogocash.co/brands/xyz.webp',
  folder: 'brands',
  drive_file_id: 'drive-ok',
  drive_url: 'https://drive.google.com/uc?id=drive-ok',
  content_type: 'image/png',
  sha256: 'a'.repeat(64),
};

function mapping(
  overrides: Partial<MediaOriginalRecord> = {},
): MediaOriginalRecord {
  return { ...RECORD, ...overrides };
}

export function describeMediaPortContract(
  name: string,
  harness: () => MediaContractHarness,
): void {
  describe(`MediaPort contract: ${name}`, () => {
    let h: MediaContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('inserts one row for a new object key, with the fields the caller set', async () => {
      await h.port().upsertOriginal(mapping());
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(expect.objectContaining(mapping()));
      expect(rows[0].createdAt).toBeInstanceOf(Date);
      expect(rows[0].updatedAt).toBeInstanceOf(Date);
    });

    it('replaces every field of an existing key and keeps a single row', async () => {
      const port = h.port();
      await port.upsertOriginal(mapping());
      const [first] = await h.stored();
      const next = mapping({
        served_url: 'https://media.gogocash.co/brands/xyz-2.webp',
        drive_file_id: 'drive-2',
        drive_url: 'https://drive.google.com/file/d/drive-2/view',
        content_type: 'image/jpeg',
        sha256: 'b'.repeat(64),
      });
      await port.upsertOriginal(next);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(expect.objectContaining(next));
      expect(rows[0].createdAt).toEqual(first.createdAt);
    });

    it('keeps a separate row per object key', async () => {
      const port = h.port();
      await port.upsertOriginal(mapping());
      await port.upsertOriginal(
        mapping({
          object_key: 'categories/x.webp',
          served_url: 'https://media.gogocash.co/categories/x.webp',
          folder: 'categories',
        }),
      );
      const keys = (await h.stored()).map((row) => row.object_key).sort();
      expect(keys).toEqual(['brands/xyz.webp', 'categories/x.webp']);
    });

    it('throws when the database fails, and does not resolve', async () => {
      await expect(h.brokenPort().upsertOriginal(mapping())).rejects.toThrow();
    });
  });
}
