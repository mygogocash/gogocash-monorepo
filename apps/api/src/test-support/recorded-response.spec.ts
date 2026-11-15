import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { recordedResponses } from './recorded-response';

/*
 * #6395 Part 2: the recorded-response harness on a plain HTTP handler. A
 * replay compares the status, every header but the transport's own, the body
 * and its bytes with the file; a missing file fails, and record mode only ever
 * writes a missing one.
 */
type Answer = { status: number; headers: Record<string, string>; text: string };

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
const ORIGINAL: Answer = {
  status: 200,
  headers: JSON_TYPE,
  text: '{"market":"TH","modules":["a","b"]}',
};

describe('recordedResponses (#6395)', () => {
  let dir: string;
  let answer: Answer;
  // Node adds date, connection and keep-alive itself. A request from the
  // probe/1 agent is accepted with 202, to show the request headers are sent.
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    res.statusCode =
      req.headers['user-agent'] === 'probe/1' ? 202 : answer.status;
    for (const [name, value] of Object.entries(answer.headers)) {
      res.setHeader(name, value);
    }
    res.end(answer.text);
  };
  const replayer = (record = false) =>
    recordedResponses(() => handler, dir, { record });
  const READ = { method: 'GET', path: '/layout?market=TH' } as const;
  const file = () => path.join(dir, 'layout.json');

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'recorded-'));
    answer = { ...ORIGINAL };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails on a missing recording, naming the file and how to make it', async () => {
    await expect(replayer()('layout', READ)).rejects.toThrow(
      `No recording at ${file()}`,
    );
  });

  it('records a missing file in record mode, without the transport headers', async () => {
    await replayer(true)('layout', READ);

    const saved = JSON.parse(readFileSync(file(), 'utf8'));
    expect(saved).toEqual({
      request: READ,
      response: {
        status: 200,
        headers: { ...JSON_TYPE, 'content-length': '35' },
        body: { market: 'TH', modules: ['a', 'b'] },
      },
    });
    await expect(replayer()('layout', READ)).resolves.toBeUndefined();
  });

  it.each<[string, Partial<Answer>]>([
    ['a changed status', { status: 201 }],
    ['a changed body value', { text: '{"market":"TH","modules":["a","c"]}' }],
    ['a changed key order', { text: '{"modules":["a","b"],"market":"TH"}' }],
    ['a number for a string', { text: '{"market":"TH","modules":["a",1]}' }],
    [
      'an added header',
      { headers: { ...JSON_TYPE, 'cache-control': 'no-store' } },
    ],
  ])('fails on %s, in record mode too', async (_label, change) => {
    await replayer(true)('layout', READ);
    const before = readFileSync(file(), 'utf8');
    answer = { ...ORIGINAL, ...change };

    await expect(replayer()('layout', READ)).rejects.toThrow();
    await expect(replayer(true)('layout', READ)).rejects.toThrow();
    expect(readFileSync(file(), 'utf8')).toBe(before);
  });

  it('sends the recorded request headers, and fails when they change', async () => {
    const probe = { ...READ, headers: { 'user-agent': 'probe/1' } };
    await replayer(true)('layout', probe);
    expect(JSON.parse(readFileSync(file(), 'utf8')).response.status).toBe(202);

    await expect(replayer()('layout', probe)).resolves.toBeUndefined();
    await expect(
      replayer()('layout', { ...READ, headers: { 'user-agent': 'probe/2' } }),
    ).rejects.toThrow();
  });

  it('fails on an edited recording and on a changed request', async () => {
    await replayer(true)('layout', READ);
    const saved = readFileSync(file(), 'utf8');

    writeFileSync(file(), saved.replace('"TH"', '"PH"'));
    await expect(replayer()('layout', READ)).rejects.toThrow();

    writeFileSync(file(), saved);
    await expect(
      replayer()('layout', { ...READ, path: '/layout?market=PH' }),
    ).rejects.toThrow();
    await expect(
      replayer()('layout', { ...READ, method: 'PUT', body: {} }),
    ).rejects.toThrow();
  });
});
