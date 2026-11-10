import { crc32 } from 'node:zlib';
import { BadRequestException } from '@nestjs/common';

import { ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX } from '@gogocash/contracts';

import type { AdminActor } from '../admin/activity/admin-activity.actor';
import { publicObjectHttpMetadata } from '../media/public-media-type';

import { ProblemReportService } from './problem-report.service';

/*
 * #5710 E4: the two integrity checks inside `readScreenshot` that no honest
 * input can trip, because the contract's check already refuses everything the
 * second reader would. They are here so that they stay wired: the real bytes
 * have the last word on the type, and the picture that is attached is the size
 * that was checked. problem-report.http.spec.ts covers the route as a client
 * sees it.
 */

jest.mock('../media/public-media-type', () => ({
  publicObjectHttpMetadata: jest.fn(),
}));
jest.mock('@gogocash/contracts', () => {
  const actual = jest.requireActual('@gogocash/contracts');
  return {
    ...actual,
    checkProblemReportScreenshot: jest.fn(actual.checkProblemReportScreenshot),
  };
});
// eslint-disable-next-line import/first -- the mock above must be in place first
import { checkProblemReportScreenshot } from '@gogocash/contracts';

const reader = publicObjectHttpMetadata as jest.Mock;
const contract = checkProblemReportScreenshot as jest.Mock;

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A real 2 x 2 PNG layout, built from bytes. */
function png(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const REPORT = [
  '## GoGoCash admin problem report',
  '',
  '- Words shown: Someone changed it.',
  '- Page: /brands/:id',
].join('\n');

const ACTOR = { id: 'th-admin', label: 'th-admin' } as AdminActor;

function build() {
  const settingsModel = {
    findById: jest.fn(() => {
      throw new Error('the address must not be read for a refused screenshot');
    }),
  };
  const recordModel = { create: jest.fn(), countDocuments: jest.fn() };
  const mailer = { sendEmail: jest.fn() };
  const renderer = { renderProblemReport: jest.fn() };
  const service = new ProblemReportService(
    settingsModel as never,
    recordModel as never,
    mailer as never,
    renderer as never,
  );
  const send = (screenshot: string) =>
    service.send(ACTOR, {
      report: REPORT,
      route: '/brands/:id',
      error_code: null,
      request_id: null,
      screenshot,
    });
  return { send, settingsModel, recordModel, mailer };
}

const dataUrl = () =>
  `${ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_PREFIX}${png().toString('base64')}`;

describe('ProblemReportService screenshot integrity (#5710 E4)', () => {
  beforeEach(() => {
    reader.mockReset();
    contract.mockClear();
  });

  it('given the real bytes are not a PNG, whatever the contract said > then 400 PROBLEM_REPORT_SCREENSHOT_INVALID and nothing is read or sent', async () => {
    reader.mockReturnValue({ contentType: 'application/octet-stream' });
    const { send, settingsModel, recordModel, mailer } = build();

    const refusal = await send(dataUrl()).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({
      code: 'PROBLEM_REPORT_SCREENSHOT_INVALID',
      message: expect.stringContaining('Nothing was sent'),
    });
    expect(reader).toHaveBeenCalledTimes(1);
    expect(Buffer.isBuffer(reader.mock.calls[0][0])).toBe(true);
    expect(settingsModel.findById).not.toHaveBeenCalled();
    expect(recordModel.create).not.toHaveBeenCalled();
    expect(mailer.sendEmail).not.toHaveBeenCalled();
  });

  it('given the decoded size is not the size the contract counted > then 400 PROBLEM_REPORT_SCREENSHOT_INVALID', async () => {
    reader.mockReturnValue({ contentType: 'image/png' });
    contract.mockReturnValueOnce({ ok: true, bytes: png().length + 1 });
    const { send, settingsModel } = build();

    const refusal = await send(dataUrl()).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(BadRequestException);
    expect((refusal as BadRequestException).getResponse()).toMatchObject({
      code: 'PROBLEM_REPORT_SCREENSHOT_INVALID',
    });
    expect(settingsModel.findById).not.toHaveBeenCalled();
  });

  it('given both readers agree it is a PNG > then the picture goes on, to the address read', async () => {
    reader.mockReturnValue({ contentType: 'image/png' });
    const { send, settingsModel } = build();

    // The address is the next thing read; this stand-in throws there, which
    // proves the screenshot was accepted and the send went on.
    await expect(send(dataUrl())).rejects.toThrow(
      'the address must not be read',
    );
    expect(settingsModel.findById).toHaveBeenCalledTimes(1);
  });
});
