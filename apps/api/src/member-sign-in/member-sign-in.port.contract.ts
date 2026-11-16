import type {
  AdminV2SignInAction,
  AdminV2SignInMethod,
} from '@gogocash/contracts';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  MemberSignInInsert,
  MemberSignInPort,
  MemberSignInReadRow,
} from './member-sign-in.port';

/**
 * The contract every `MemberSignInPort` adapter keeps (#6399 Part 1). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * The harness stores rows outside the port so a read can start from a known
 * table, including two row ids that share one `at`.
 */

export type MemberSignInSeed = {
  id: string;
  userId: string;
  at: string;
  action: AdminV2SignInAction;
  authMethod: AdminV2SignInMethod;
  ip: string;
  ipTrusted: boolean;
  platform: string | null;
  appVersion: string | null;
  userAgent: string | null;
  expiresAt: string;
};

export type MemberSignInStoredView = {
  id: string;
  userId: string;
  at: string;
  action: string;
  authMethod: string;
  ip: string;
  ipTrusted: boolean;
  platform: string | null;
  appVersion: string | null;
  userAgent: string | null;
  expiresAt: string;
};

export interface MemberSignInContractHarness {
  port(): MemberSignInPort;
  reset(): Promise<void>;
  seed(rows: readonly MemberSignInSeed[]): Promise<void>;
  stored(): Promise<MemberSignInStoredView[]>;
  brokenPort(): MemberSignInPort;
  /** The port on a store that has no retention mechanism. */
  withoutRetention(): MemberSignInPort;
}

const MEMBER = '665f0c0ffee0000000000001';
const OTHER = '665f0c0ffee0000000000002';
const A1 = '665f0c0ffee00000000000a1';
const A2 = '665f0c0ffee00000000000a2';
const A3 = '665f0c0ffee00000000000a3';
const A4 = '665f0c0ffee00000000000a4';
const A5 = '665f0c0ffee00000000000a5';
const A6 = '665f0c0ffee00000000000a6';

const PAGE_KEYS = [
  'action',
  'app_version',
  'at',
  'auth_method',
  'ip',
  'ip_trusted',
  'platform',
];
const EXPORT_KEYS = [...PAGE_KEYS, 'user_agent'];

const INSERT: MemberSignInInsert = {
  userId: MEMBER,
  at: new Date('2026-11-15T05:00:00.000Z'),
  action: 'sign_in',
  authMethod: 'line',
  ip: '203.0.113.24',
  ipTrusted: true,
  platform: 'ios',
  appVersion: '1.0.12',
  userAgent: 'GoGoCashTest/1.0',
  expiresAt: new Date('2027-02-13T05:00:00.000Z'),
};

function seedRow(overrides: Partial<MemberSignInSeed> = {}): MemberSignInSeed {
  return {
    id: A1,
    userId: MEMBER,
    at: '2026-10-28T05:00:00.000Z',
    action: 'sign_in',
    authMethod: 'line',
    ip: '203.0.113.24',
    ipTrusted: true,
    platform: 'ios',
    appVersion: '1.0.12',
    userAgent: 'GoGoCashTest/1.0',
    expiresAt: '2027-01-26T05:00:00.000Z',
    ...overrides,
  };
}

function expectPageRow(row: MemberSignInReadRow): void {
  expectPlainRow(row);
  expect(Object.keys(row).sort()).toEqual([...PAGE_KEYS].sort());
  expect(row.at).toBeInstanceOf(Date);
  expect(row).not.toHaveProperty('user_agent');
  expect(row).not.toHaveProperty('_id');
  expect(row).not.toHaveProperty('user_id');
  expect(row).not.toHaveProperty('expires_at');
}

export function describeMemberSignInPortContract(
  name: string,
  harness: () => MemberSignInContractHarness,
): void {
  describe(`MemberSignInPort contract: ${name}`, () => {
    let h: MemberSignInContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('stores the row the caller built', async () => {
      await h.port().insert(INSERT);
      const [row] = await h.stored();
      expect(row).toEqual(
        expect.objectContaining({
          userId: MEMBER,
          at: '2026-11-15T05:00:00.000Z',
          action: 'sign_in',
          authMethod: 'line',
          ip: '203.0.113.24',
          ipTrusted: true,
          platform: 'ios',
          appVersion: '1.0.12',
          userAgent: 'GoGoCashTest/1.0',
          expiresAt: '2027-02-13T05:00:00.000Z',
        }),
      );
    });

    it('stores an untrusted IP with null platform, app version and user agent', async () => {
      await h.port().insert({
        ...INSERT,
        ip: '198.51.100.8',
        ipTrusted: false,
        platform: null,
        appVersion: null,
        userAgent: null,
      });
      const [row] = await h.stored();
      expect(row).toEqual(
        expect.objectContaining({
          userId: MEMBER,
          at: '2026-11-15T05:00:00.000Z',
          action: 'sign_in',
          authMethod: 'line',
          ip: '198.51.100.8',
          ipTrusted: false,
          platform: null,
          appVersion: null,
          userAgent: null,
          expiresAt: '2027-02-13T05:00:00.000Z',
        }),
      );
    });

    it('an IP prefix is anchored: stored 192.0.2.1 is not found by 92.0', async () => {
      await h.seed([seedRow({ ip: '192.0.2.1' })]);
      const port = h.port();
      const missed = await port.page({
        userId: MEMBER,
        ipPrefix: '92.0',
        skip: 0,
        limit: 20,
      });
      const found = await port.page({
        userId: MEMBER,
        ipPrefix: '192.0',
        skip: 0,
        limit: 20,
      });
      expect(missed.rows).toEqual([]);
      expect(missed.total).toBe(0);
      expect(found.rows.map((row) => row.ip)).toEqual(['192.0.2.1']);
      expect(found.total).toBe(1);
      expectPageRow(found.rows[0]);
    });

    it('a dot is literal: 19. does not find 192.0.2.1', async () => {
      await h.seed([seedRow({ ip: '192.0.2.1' })]);
      const port = h.port();
      const missed = await port.page({
        userId: MEMBER,
        ipPrefix: '19.',
        skip: 0,
        limit: 20,
      });
      const found = await port.page({
        userId: MEMBER,
        ipPrefix: '192.0.2.1',
        skip: 0,
        limit: 20,
      });
      expect(missed.rows).toEqual([]);
      expect(missed.total).toBe(0);
      expect(found.rows.map((row) => row.ip)).toEqual(['192.0.2.1']);
      expect(found.total).toBe(1);
    });

    it('case does not matter', async () => {
      await h.seed([seedRow({ ip: '2001:DB8::AB' })]);
      const page = await h.port().page({
        userId: MEMBER,
        ipPrefix: '2001:db8',
        skip: 0,
        limit: 20,
      });
      expect(page.rows.map((row) => row.ip)).toEqual(['2001:DB8::AB']);
    });

    it('newest first, with _id breaking a tie on at', async () => {
      const at = '2026-10-28T05:00:00.000Z';
      await h.seed([
        seedRow({ id: A1, at, ip: '192.0.2.1' }),
        seedRow({ id: A2, at, ip: '192.0.2.2' }),
        seedRow({ id: A3, at: '2026-10-27T05:00:00.000Z', ip: '192.0.2.3' }),
      ]);
      const page = await h.port().page({
        userId: MEMBER,
        skip: 0,
        limit: 20,
      });
      expect(page.rows.map((row) => row.ip)).toEqual([
        '192.0.2.2',
        '192.0.2.1',
        '192.0.2.3',
      ]);
    });

    it('skip and limit slice the page, and the count ignores both', async () => {
      await h.seed([
        ...[A1, A2, A3, A4, A5].map((id, index) =>
          seedRow({
            id,
            at: `2026-10-0${index + 1}T00:00:00.000Z`,
            ip: `192.0.2.${index + 1}`,
          }),
        ),
        // Falls inside the returned window if the member filter is dropped.
        seedRow({
          id: A6,
          userId: OTHER,
          at: '2026-10-03T12:00:00.000Z',
          ip: '198.51.100.9',
        }),
      ]);
      const page = await h.port().page({
        userId: MEMBER,
        skip: 2,
        limit: 2,
      });
      expect(page.rows.map((row) => row.ip)).toEqual([
        '192.0.2.3',
        '192.0.2.2',
      ]);
      expect(page.rows.map((row) => row.ip)).not.toContain('198.51.100.9');
      expect(page.total).toBe(5);
      for (const row of page.rows) expectPageRow(row);
    });

    it("a page and its count leave out another member's rows", async () => {
      await h.seed([
        seedRow({ id: A1, ip: '192.0.2.1' }),
        seedRow({
          id: A2,
          userId: OTHER,
          at: '2026-11-01T00:00:00.000Z',
          ip: '198.51.100.9',
        }),
      ]);
      const page = await h.port().page({
        userId: MEMBER,
        skip: 0,
        limit: 20,
      });
      expect(page.rows.map((row) => row.ip)).toEqual(['192.0.2.1']);
      expect(page.total).toBe(1);
      expectPageRow(page.rows[0]);
    });

    it('a date range includes the start and excludes the end', async () => {
      await h.seed([
        seedRow({ id: A1, at: '2026-10-27T16:59:59.999Z', ip: '192.0.2.1' }),
        seedRow({ id: A2, at: '2026-10-27T17:00:00.000Z', ip: '192.0.2.2' }),
        seedRow({ id: A3, at: '2026-10-28T16:59:59.999Z', ip: '192.0.2.3' }),
        seedRow({ id: A4, at: '2026-10-28T17:00:00.000Z', ip: '192.0.2.4' }),
      ]);
      const page = await h.port().page({
        userId: MEMBER,
        start: new Date('2026-10-27T17:00:00.000Z'),
        endExclusive: new Date('2026-10-28T17:00:00.000Z'),
        skip: 0,
        limit: 20,
      });
      expect(page.rows.map((row) => row.ip)).toEqual([
        '192.0.2.3',
        '192.0.2.2',
      ]);
      expect(page.total).toBe(2);
    });

    it('the export is oldest first and carries the user agent without the row id, member id or expiry', async () => {
      const at = '2026-10-28T05:00:00.000Z';
      await h.seed([
        seedRow({ id: A2, at, ip: '192.0.2.2', userAgent: 'second' }),
        seedRow({ id: A1, at, ip: '192.0.2.1', userAgent: 'first' }),
        seedRow({
          id: A3,
          at: '2026-09-02T04:30:00.000Z',
          ip: '192.0.2.3',
          action: 'register',
          userAgent: 'older',
        }),
        seedRow({ id: A4, userId: OTHER, ip: '192.0.2.9' }),
      ]);
      const rows = await h.port().gather(MEMBER);
      expect(rows.map((row) => row.ip)).toEqual([
        '192.0.2.3',
        '192.0.2.1',
        '192.0.2.2',
      ]);
      expect(rows.map((row) => row.user_agent)).toEqual([
        'older',
        'first',
        'second',
      ]);
      for (const row of rows) {
        expectPlainRow(row);
        expect(Object.keys(row).sort()).toEqual([...EXPORT_KEYS].sort());
        expect(row).not.toHaveProperty('_id');
        expect(row).not.toHaveProperty('user_id');
        expect(row).not.toHaveProperty('expires_at');
      }
    });

    it("the delete removes only that member's rows", async () => {
      await h.seed([
        seedRow({ id: A1, userId: MEMBER }),
        seedRow({ id: A2, userId: MEMBER, ip: '192.0.2.2' }),
        seedRow({ id: A3, userId: OTHER, ip: '192.0.2.9' }),
      ]);
      await expect(h.port().purge(MEMBER)).resolves.toBe(2);
      expect((await h.stored()).map((row) => row.userId)).toEqual([OTHER]);
    });

    it('the retention index is reported present', async () => {
      await expect(h.port().retentionIndexPresent()).resolves.toBe(true);
    });

    it('the retention index is reported missing when the store has none', async () => {
      await expect(h.withoutRetention().retentionIndexPresent()).resolves.toBe(
        false,
      );
    });

    it('a failed store throws and never returns an empty answer', async () => {
      const broken = h.brokenPort();
      await expect(broken.insert(INSERT)).rejects.toThrow();
      await expect(
        broken.page({ userId: MEMBER, skip: 0, limit: 20 }),
      ).rejects.toThrow();
      await expect(broken.gather(MEMBER)).rejects.toThrow();
      await expect(broken.purge(MEMBER)).rejects.toThrow();
      await expect(broken.retentionIndexPresent()).rejects.toThrow();
    });
  });
}
