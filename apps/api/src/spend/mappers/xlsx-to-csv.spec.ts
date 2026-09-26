import { crc32, deflateRawSync } from 'node:zlib';

import ExcelJS from 'exceljs';

import { parseSpendUpload } from './parse-spend-file';
import { xlsxToCsvBuffer } from './xlsx-to-csv';

/**
 * Archive bounds for spreadsheet imports. Every fixture is generated in-test
 * from a real exceljs workbook plus synthetic extra entries, so no binary
 * files are committed and each case stays a few KB on disk.
 */

async function spendeeWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Export');
  sheet.addRow(['Date', 'Wallet', 'Type', 'Category', 'Amount', 'Note']);
  sheet.addRow(['2025-01-15', 'Cash', 'expense', 'Food', 120.5, 'Lunch']);
  sheet.addRow(['2025-01-16', 'Cash', 'income', 'Salary', 1000, 'January']);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

type ExtraEntry = {
  name: string;
  data: Buffer;
  /** Override the size written into the headers (defaults to the real size). */
  declaredSize?: number;
};

/** Append stored-deflate entries to an existing ZIP, rewriting its directory. */
function appendZipEntries(zip: Buffer, extras: ExtraEntry[]): Buffer {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(eocd + 10);
  const cdSize = zip.readUInt32LE(eocd + 12);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const head = zip.subarray(0, cdOffset);
  const directory = zip.subarray(cdOffset, cdOffset + cdSize);

  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = head.length;
  for (const extra of extras) {
    const body = deflateRawSync(extra.data);
    const name = Buffer.from(extra.name, 'utf8');
    const checksum = crc32(extra.data) >>> 0;
    const size = extra.declaredSize ?? extra.data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + body.length;
  }

  const newDirectory = Buffer.concat([directory, ...centrals]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count + extras.length, 8);
  end.writeUInt16LE(count + extras.length, 10);
  end.writeUInt32LE(newDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([head, ...locals, newDirectory, end]);
}

const MIB = 1024 * 1024;
const END_RECORD_SIGNATURE = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
/** The archive guard's own rejection, as opposed to a later parser error. */
const ARCHIVE_REJECTED = /Not an XLSX archive this importer accepts/;

/** A copy of `zip` with fields of its end-of-central-directory record edited. */
function withEndRecord(zip: Buffer, edit: (end: Buffer) => void): Buffer {
  const copy = Buffer.from(zip);
  edit(copy.subarray(copy.lastIndexOf(END_RECORD_SIGNATURE)));
  return copy;
}

/** Appends an archive comment, as some ZIP tools do, and records its length. */
function withArchiveComment(zip: Buffer, comment: string): Buffer {
  const copy = withEndRecord(zip, (end) =>
    end.writeUInt16LE(Buffer.byteLength(comment, 'utf8'), 20),
  );
  return Buffer.concat([copy, Buffer.from(comment, 'utf8')]);
}

async function workbookWithSmallParts(): Promise<Buffer> {
  return appendZipEntries(await spendeeWorkbook(), [
    { name: 'docProps/custom-a.xml', data: Buffer.alloc(4096, 0x20) },
    { name: 'docProps/custom-b.xml', data: Buffer.alloc(4096, 0x20) },
  ]);
}

async function workbookWithOversizedPart(): Promise<Buffer> {
  // ~26 KB on the wire, 26 MiB once inflated: past the 25 MiB budget.
  return appendZipEntries(await spendeeWorkbook(), [
    { name: 'docProps/padding.xml', data: Buffer.alloc(26 * MIB, 0x20) },
  ]);
}

describe('xlsxToCsvBuffer archive bounds', () => {
  it('still converts an ordinary workbook (control)', async () => {
    const csv = await xlsxToCsvBuffer(await spendeeWorkbook());
    expect(csv.toString('utf8').split('\n')[0]).toBe(
      'Date,Wallet,Type,Category,Amount,Note',
    );
  });

  it('still converts a workbook that carries a few small extra parts', async () => {
    const buf = appendZipEntries(await spendeeWorkbook(), [
      { name: 'docProps/custom-a.xml', data: Buffer.alloc(4096, 0x20) },
      { name: 'docProps/custom-b.xml', data: Buffer.alloc(4096, 0x20) },
    ]);
    await expect(parseSpendUpload(buf, 'spendee.xlsx')).resolves.toMatchObject({
      ok: true,
      mapper: 'spendee',
    });
  });

  it('refuses bytes that are not a ZIP archive before parsing them', async () => {
    await expect(
      xlsxToCsvBuffer(Buffer.from('Date,Amount\n2025-01-01,10\n', 'utf8')),
    ).rejects.toThrow(/not an xlsx archive/i);
  });

  it('refuses a workbook whose parts inflate past the size budget', async () => {
    // ~26 KB on the wire, 26 MiB once inflated.
    const buf = appendZipEntries(await spendeeWorkbook(), [
      { name: 'docProps/padding.xml', data: Buffer.alloc(26 * MIB, 0x20) },
    ]);
    expect(buf.length).toBeLessThan(200 * 1024);

    await expect(parseSpendUpload(buf, 'spendee.xlsx')).resolves.toEqual({
      ok: false,
      error_code: 'XLS_UNREADABLE',
    });
  });

  it('refuses an oversized part even when its headers under-declare the size', async () => {
    const buf = appendZipEntries(await spendeeWorkbook(), [
      {
        name: 'docProps/padding.xml',
        data: Buffer.alloc(26 * MIB, 0x20),
        declaredSize: 128,
      },
    ]);

    await expect(xlsxToCsvBuffer(buf)).rejects.toThrow(/xlsx archive/i);
  });

  it('refuses a workbook with too many archive entries', async () => {
    const extras = Array.from({ length: 250 }, (_, i) => ({
      name: `docProps/part-${i}.xml`,
      data: Buffer.from('<x/>', 'utf8'),
    }));
    const buf = appendZipEntries(await spendeeWorkbook(), extras);

    await expect(parseSpendUpload(buf, 'spendee.xlsx')).resolves.toEqual({
      ok: false,
      error_code: 'XLS_UNREADABLE',
    });
  });

  // The workbook parser reads every central-directory header it finds and
  // locates the directory from the end record, so the guard must see exactly
  // the same entries: an archive whose end record disagrees with its central
  // directory is refused rather than bounded on a partial view.
  describe('central directory consistency', () => {
    it('still converts a workbook whose end record carries an archive comment', async () => {
      const buf = withArchiveComment(
        await workbookWithSmallParts(),
        'exported by a spreadsheet tool',
      );
      await expect(
        parseSpendUpload(buf, 'spendee.xlsx'),
      ).resolves.toMatchObject({ ok: true, mapper: 'spendee' });
    });

    it.each([
      ['one fewer than the real entry count', (real: number) => real - 1],
      ['zero entries', () => 0],
      ['one more than the real entry count', (real: number) => real + 1],
    ])(
      'refuses an oversized workbook whose end record declares %s',
      async (_label, declared) => {
        const buf = withEndRecord(await workbookWithOversizedPart(), (end) => {
          const count = declared(end.readUInt16LE(10));
          end.writeUInt16LE(count, 8);
          end.writeUInt16LE(count, 10);
        });
        await expect(xlsxToCsvBuffer(buf)).rejects.toThrow(ARCHIVE_REJECTED);
      },
    );

    it('refuses an entry count that disagrees with the directory even when every part is small', async () => {
      const buf = withEndRecord(await workbookWithSmallParts(), (end) => {
        const count = end.readUInt16LE(10) - 1;
        end.writeUInt16LE(count, 8);
        end.writeUInt16LE(count, 10);
      });
      await expect(xlsxToCsvBuffer(buf)).rejects.toThrow(ARCHIVE_REJECTED);
    });

    it.each([
      ['shorter', -46],
      ['longer', 46],
    ])(
      'refuses a central-directory size field %s than the directory',
      async (_label, delta) => {
        const buf = withEndRecord(await workbookWithSmallParts(), (end) =>
          end.writeUInt32LE(end.readUInt32LE(12) + delta, 12),
        );
        await expect(xlsxToCsvBuffer(buf)).rejects.toThrow(ARCHIVE_REJECTED);
      },
    );

    it.each([
      ['disk number', 4, 2],
      ['directory start disk', 6, 2],
      ['entries on this disk', 8, 2],
      ['central-directory size', 12, 4],
    ])(
      'refuses a ZIP64 marker in the end record %s field',
      async (_label, offset, width) => {
        const buf = withEndRecord(await workbookWithSmallParts(), (end) =>
          width === 2
            ? end.writeUInt16LE(0xffff, offset)
            : end.writeUInt32LE(0xffffffff, offset),
        );
        await expect(xlsxToCsvBuffer(buf)).rejects.toThrow(ARCHIVE_REJECTED);
      },
    );
  });
});
