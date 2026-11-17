import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { RECORDED_HQ_ADMIN } from './recorded-response';
import { adminSliceAppOptions, adminSliceReplay } from './admin-slice';

/**
 * #6402 Part 1. One admin sub-module, not AdminModule: AdminModule imports
 * the Point ledger, users, Involve and the rest of admin, so a recording
 * cannot start it. A missing recording fails, and record mode only writes
 * a file that is not there yet.
 */
describe('admin slice (#6402)', () => {
  class ScopeModule {}
  class AdminModule {}
  const READ = { method: 'GET' as const, path: '/admin/slice-probe' };
  const handler = (_req: IncomingMessage, res: ServerResponse) => {
    res.statusCode = 200;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.end('{"ok":true}');
  };

  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'admin-slice-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('fails on a missing recording, naming the file and how to make it', async () => {
    const file = path.join(dir, 'probe.json');
    await expect(
      adminSliceReplay(() => handler, dir)('probe', READ),
    ).rejects.toThrow(
      `No recording at ${file}. Make it on the unchanged code: RECORD_RESPONSES=1 npm run test:mongo -w gogocash-api -- <this spec>`,
    );
  });

  it('records a missing file and then replays it', async () => {
    const replay = adminSliceReplay(() => handler, dir, { record: true });
    await replay('probe', READ);
    await expect(
      adminSliceReplay(() => handler, dir)('probe', READ),
    ).resolves.toBeUndefined();
  });

  it('boots that one module, and refuses AdminModule', () => {
    expect(() =>
      adminSliceAppOptions({ module: AdminModule, guards: [] }),
    ).toThrow(/one sub-module/);

    const user = { sub: 'country-admin', scope: { kind: 'country' } };
    const effects = {
      rows: {
        begin() {
          return undefined;
        },
        end() {
          return [];
        },
      },
    };
    const mongo = { monitorCommands: true as const };
    const options = adminSliceAppOptions({
      module: ScopeModule,
      guards: [ScopeModule],
      effects,
      mongo,
    });
    expect(options.modules).toEqual([ScopeModule]);
    expect(options.guards).toEqual([ScopeModule]);
    expect(options.user).toEqual(RECORDED_HQ_ADMIN);
    expect(options.user).not.toBe(RECORDED_HQ_ADMIN);
    (options.user.scope as { kind: string }).kind = 'country';
    expect(RECORDED_HQ_ADMIN.scope.kind).toBe('hq');
    expect(options.newRowsIn).toEqual(['admin_activity_events']);
    options.newRowsIn?.push('extra');
    expect(
      adminSliceAppOptions({ module: ScopeModule, guards: [] }).newRowsIn,
    ).toEqual(['admin_activity_events']);
    expect(options.effects).toBe(effects);
    expect(options.mongo).toBe(mongo);

    const country = adminSliceAppOptions({
      module: ScopeModule,
      guards: [],
      user,
      newRowsIn: [],
    });
    expect(country.user).toBe(user);
    expect(country.newRowsIn).toEqual([]);
  });
});
