import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { recordedResponses } from './recorded-response';

/*
 * #6395 Part 2: the recorded-response harness on a plain HTTP handler. A
 * replay compares the status, every header but the transport's own, the body
 * and its bytes, and what each effect source saw during the step, with the
 * file; a missing file fails, record mode only ever writes a missing one, and
 * a recording no step replayed is named.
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
  // What the handler did besides answering, as an audit log or a ledger stub
  // would see it.
  let written: unknown[] = [];
  let doWrite: unknown[] = [];
  // Node adds date, connection and keep-alive itself. A request from the
  // probe/1 agent is accepted with 202, to show the request headers are sent.
  const handler = (req: IncomingMessage, res: ServerResponse) => {
    res.statusCode =
      req.headers['user-agent'] === 'probe/1' ? 202 : answer.status;
    for (const [name, value] of Object.entries(answer.headers)) {
      res.setHeader(name, value);
    }
    written.push(...doWrite);
    res.end(answer.text);
  };
  const replayer = (record = false) =>
    recordedResponses(() => handler, dir, { record });
  const READ = { method: 'GET', path: '/layout?market=TH' } as const;
  const file = () => path.join(dir, 'layout.json');

  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'recorded-'));
    answer = { ...ORIGINAL };
    written = [];
    doWrite = [];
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

  it('sends a DELETE', async () => {
    const seen: string[] = [];
    const replay = recordedResponses(
      () => (req, res) => {
        seen.push(req.method ?? '');
        handler(req, res);
      },
      dir,
      { record: true },
    );
    await replay('remove-item', {
      method: 'DELETE',
      path: '/admin/discover/sections/trending_offer/items/trend-1',
    });
    expect(seen).toEqual(['DELETE']);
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

  describe('effects', () => {
    const effects = {
      writes: {
        begin: () => {
          written = [];
        },
        end: () => written,
      },
    };
    const withEffects = (record = false) =>
      recordedResponses(() => handler, dir, { record, effects });

    it('stores what each source saw during the step', async () => {
      doWrite = [{ action: 'layout.replaced', at: new Date(0) }];
      written = ['before the step'];
      await withEffects(true)('layout', READ);

      expect(JSON.parse(readFileSync(file(), 'utf8')).effects).toEqual({
        writes: [{ action: 'layout.replaced', at: '1970-01-01T00:00:00.000Z' }],
      });
      await expect(withEffects()('layout', READ)).resolves.toBeUndefined();
    });

    it.each<[string, unknown[]]>([
      ['a dropped effect', []],
      ['a changed effect', [{ action: 'layout.deleted', at: new Date(0) }]],
      [
        'an added effect',
        [
          { action: 'layout.replaced', at: new Date(0) },
          { action: 'layout.replaced', at: new Date(0) },
        ],
      ],
    ])('fails on %s, in record mode too', async (_label, change) => {
      doWrite = [{ action: 'layout.replaced', at: new Date(0) }];
      await withEffects(true)('layout', READ);
      const before = readFileSync(file(), 'utf8');
      doWrite = change;

      await expect(withEffects()('layout', READ)).rejects.toThrow();
      await expect(withEffects(true)('layout', READ)).rejects.toThrow();
      expect(readFileSync(file(), 'utf8')).toBe(before);
    });
  });

  it('names a recording that no step replayed', async () => {
    await replayer(true)('layout', READ);
    await replayer(true)('market', READ);

    const replay = replayer();
    await replay('layout', READ);
    expect(replay.unreplayed()).toEqual(['market.json']);

    await replay('market', READ);
    expect(replay.unreplayed()).toEqual([]);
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
