import { inflateRawSync } from 'node:zlib';

import ExcelJS from 'exceljs';

/** A spreadsheet export never needs more parts than this. */
const XLSX_MAX_ARCHIVE_ENTRIES = 200;
/** Total inflated size budget across every part of one workbook. */
const XLSX_MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_DIRECTORY_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const END_OF_CENTRAL_DIRECTORY_MIN = 22;
const ZIP_COMMENT_MAX = 0xffff;
const ZIP64_MARKER_16 = 0xffff;
const ZIP64_MARKER_32 = 0xffffffff;
const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** The upload is not a workbook this importer is willing to open. */
class XlsxArchiveRejectedError extends Error {
  constructor(reason: string) {
    super(`Not an XLSX archive this importer accepts: ${reason}`);
    this.name = 'XlsxArchiveRejectedError';
  }
}

export async function xlsxToCsvBuffer(buf: Buffer): Promise<Buffer> {
  assertXlsxArchiveWithinLimits(buf);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(buf) as never);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new Error('empty workbook');
  }
  const lines: string[] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const cells: string[] = [];
    const count = Math.max(row.cellCount, 1);
    for (let i = 1; i <= count; i += 1) {
      cells.push(csvEscape(cellToString(row.getCell(i))));
    }
    lines.push(cells.join(','));
  });
  if (lines.length < 2) {
    throw new Error('empty sheet');
  }
  return Buffer.from(`${lines.join('\n')}\n`, 'utf8');
}

function cellToString(cell: ExcelJS.Cell): string {
  const value = cell.value;
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (value && typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('result' in value) {
      const result = (value as { result?: unknown }).result;
      if (result instanceof Date) return result.toISOString().slice(0, 10);
      if (result != null) return String(result);
    }
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text).join('');
    }
  }
  if (cell.text) return cell.text;
  if (value == null) return '';
  return String(value);
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Walk the ZIP central directory and inflate every part against a shared byte
 * budget BEFORE the workbook parser sees the file. The parser inflates each
 * part fully into memory, so the archive is bounded here first: ZIP magic,
 * entry count, and the REAL inflated size (never the size the headers claim).
 *
 * The walk sees exactly the entries the parser will: the parser locates the
 * central directory from the end record and reads every consecutive header
 * there, whatever count the end record declares. So every header is walked
 * and inflate-checked, and the archive is refused unless the end record
 * agrees with the directory — same entry count, a directory that ends exactly
 * where the end record starts, and no ZIP64 marker in any end-record field.
 * Throws `XlsxArchiveRejectedError`; the caller maps it to `XLS_UNREADABLE`.
 */
function assertXlsxArchiveWithinLimits(buf: Buffer): void {
  if (
    buf.length < END_OF_CENTRAL_DIRECTORY_MIN ||
    buf[0] !== 0x50 ||
    buf[1] !== 0x4b
  ) {
    throw new XlsxArchiveRejectedError('missing ZIP signature');
  }
  const eocd = findEndOfCentralDirectory(buf);
  if (eocd < 0) {
    throw new XlsxArchiveRejectedError('missing central directory');
  }
  const diskNumber = buf.readUInt16LE(eocd + 4);
  const directoryDisk = buf.readUInt16LE(eocd + 6);
  const entriesOnDisk = buf.readUInt16LE(eocd + 8);
  const entryCount = buf.readUInt16LE(eocd + 10);
  const directorySize = buf.readUInt32LE(eocd + 12);
  const directoryOffset = buf.readUInt32LE(eocd + 16);
  if (
    [diskNumber, directoryDisk, entriesOnDisk, entryCount].includes(
      ZIP64_MARKER_16,
    ) ||
    directorySize === ZIP64_MARKER_32 ||
    directoryOffset === ZIP64_MARKER_32
  ) {
    throw new XlsxArchiveRejectedError('ZIP64 archives are not supported');
  }
  if (entryCount > XLSX_MAX_ARCHIVE_ENTRIES) {
    throw new XlsxArchiveRejectedError('too many archive entries');
  }
  if (directoryOffset + directorySize !== eocd) {
    throw new XlsxArchiveRejectedError(
      'central directory does not end at its end record',
    );
  }

  let remaining = XLSX_MAX_UNCOMPRESSED_BYTES;
  let walked = 0;
  let cursor = directoryOffset;
  while (
    cursor + 4 <= buf.length &&
    buf.readUInt32LE(cursor) === CENTRAL_DIRECTORY_HEADER
  ) {
    walked += 1;
    if (walked > XLSX_MAX_ARCHIVE_ENTRIES) {
      throw new XlsxArchiveRejectedError('too many archive entries');
    }
    if (cursor + 46 > buf.length) {
      throw new XlsxArchiveRejectedError('corrupt central directory');
    }
    const method = buf.readUInt16LE(cursor + 10);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const declaredSize = buf.readUInt32LE(cursor + 24);
    const nameLength = buf.readUInt16LE(cursor + 28);
    const extraLength = buf.readUInt16LE(cursor + 30);
    const commentLength = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    if (
      compressedSize === ZIP64_MARKER_32 ||
      declaredSize === ZIP64_MARKER_32 ||
      localOffset === ZIP64_MARKER_32
    ) {
      throw new XlsxArchiveRejectedError('ZIP64 archives are not supported');
    }
    if (declaredSize > remaining) {
      throw new XlsxArchiveRejectedError('archive is too large once inflated');
    }

    const data = localEntryData(buf, localOffset, compressedSize);
    const inflatedSize = inflatedEntrySize(method, data, remaining);
    if (inflatedSize > remaining) {
      throw new XlsxArchiveRejectedError('archive is too large once inflated');
    }
    remaining -= Math.max(inflatedSize, declaredSize);
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  if (walked !== entryCount) {
    throw new XlsxArchiveRejectedError(
      'entry count does not match the central directory',
    );
  }
  if (cursor !== eocd) {
    throw new XlsxArchiveRejectedError(
      'central directory does not end at its end record',
    );
  }
}

function findEndOfCentralDirectory(buf: Buffer): number {
  const lowest = Math.max(
    0,
    buf.length - END_OF_CENTRAL_DIRECTORY_MIN - ZIP_COMMENT_MAX,
  );
  for (let i = buf.length - END_OF_CENTRAL_DIRECTORY_MIN; i >= lowest; i -= 1) {
    if (buf.readUInt32LE(i) === END_OF_CENTRAL_DIRECTORY) return i;
  }
  return -1;
}

function localEntryData(
  buf: Buffer,
  localOffset: number,
  compressedSize: number,
): Buffer {
  if (
    localOffset + 30 > buf.length ||
    buf.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER
  ) {
    throw new XlsxArchiveRejectedError('corrupt local header');
  }
  const start =
    localOffset +
    30 +
    buf.readUInt16LE(localOffset + 26) +
    buf.readUInt16LE(localOffset + 28);
  const end = start + compressedSize;
  if (end > buf.length) {
    throw new XlsxArchiveRejectedError('truncated archive entry');
  }
  return buf.subarray(start, end);
}

function inflatedEntrySize(
  method: number,
  data: Buffer,
  remaining: number,
): number {
  if (method === METHOD_STORED) {
    if (data.length > remaining) {
      throw new XlsxArchiveRejectedError('archive is too large once inflated');
    }
    return data.length;
  }
  if (method !== METHOD_DEFLATE) {
    throw new XlsxArchiveRejectedError('unsupported compression method');
  }
  if (data.length === 0) return 0;
  try {
    // `maxOutputLength` stops the inflate as soon as the budget is exceeded,
    // so a part that expands without limit never allocates past it.
    return inflateRawSync(data, { maxOutputLength: Math.max(1, remaining) })
      .length;
  } catch {
    throw new XlsxArchiveRejectedError(
      'archive is too large once inflated or unreadable',
    );
  }
}
