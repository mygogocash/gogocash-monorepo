import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { accountLinkObjectId } from './account-link-identity';
import type {
  ConsentDecisionInsert,
  LatestConsentQuery,
  PdpaConsentPort,
} from './pdpa-consent.port';

/**
 * The contract every `PdpaConsentPort` adapter keeps (#6399 Part 3).
 * The harness stores rows outside the port. A store failure throws; the
 * tests that expect a throw are the ones a stub whose methods throw will
 * pass, and they are only those.
 */

export type ConsentSeed = {
  id: string;
  consentId: string;
  userId?: string;
  method: string;
  purposes: Array<{
    purposeCode: string;
    granted: boolean;
    consentText?: string;
  }>;
  createdAt: string;
  locale?: string;
  policyVersion?: number;
};

export type ConsentStored = {
  id: string;
  consentId: string;
  userId: string | null;
  method: string;
  purposes: Array<{ purposeCode: string; granted: boolean }>;
  createdAt: string;
  locale: string | null;
  policyVersion: number | null;
};

export interface PdpaConsentContractHarness {
  port(): PdpaConsentPort;
  reset(): Promise<void>;
  seed(rows: readonly ConsentSeed[]): Promise<void>;
  stored(): Promise<ConsentStored[]>;
  brokenPort(): PdpaConsentPort;
}

const MEMBER = '665f0c0ffee0000000000001';
const OTHER = '665f0c0ffee0000000000002';
const A1 = '665f0c0ffee00000000000a1';
const A2 = '665f0c0ffee00000000000a2';
const A3 = '665f0c0ffee00000000000a3';
const INSTALL = 'install-abc';

const INSERT: ConsentDecisionInsert = {
  consentId: INSTALL,
  method: 'banner accept (web)',
  purposes: [
    {
      purposeCode: 'ANALYTICS_TRACKING',
      granted: true,
      consentText: 'Allow analytics',
    },
    { purposeCode: 'essential', granted: true, consentText: 'Essential' },
  ],
  locale: 'en',
  policyVersion: 1,
};

function seedRow(overrides: Partial<ConsentSeed> = {}): ConsentSeed {
  return {
    id: A1,
    consentId: INSTALL,
    method: 'banner accept (web)',
    purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
    createdAt: '2026-11-14T05:00:00.000Z',
    ...overrides,
  };
}

export function describePdpaConsentPortContract(
  name: string,
  harness: () => PdpaConsentContractHarness,
): void {
  describe(`PdpaConsentPort contract: ${name}`, () => {
    let h: PdpaConsentContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('stores the decision the caller built and returns only its id', async () => {
      const result = await h.port().insertDecision(INSERT);
      expect(Object.keys(result)).toEqual(['id']);
      expect(result.id).toMatch(/^[0-9a-f]{24}$/);
      const [row] = await h.stored();
      expect(row.id).toBe(result.id);
      expect(row).toEqual(
        expect.objectContaining({
          consentId: INSTALL,
          userId: null,
          method: 'banner accept (web)',
          locale: 'en',
          policyVersion: 1,
        }),
      );
      expect(row.purposes).toEqual([
        { purposeCode: 'ANALYTICS_TRACKING', granted: true },
        { purposeCode: 'essential', granted: true },
      ]);
    });

    it('omits an absent account id and an absent policy version', async () => {
      const row = { ...INSERT };
      delete (row as { policyVersion?: number }).policyVersion;
      await h.port().insertDecision(row);
      const [stored] = await h.stored();
      expect(stored.userId).toBeNull();
      expect(stored.policyVersion).toBeNull();
    });

    it('stores a usable account id on the decision', async () => {
      await h.port().insertDecision({ ...INSERT, userId: MEMBER });
      expect((await h.stored())[0].userId).toBe(MEMBER);
    });

    it('the latest install decision excludes an account-link row and keeps only purposes', async () => {
      await h.seed([
        seedRow({
          id: A1,
          createdAt: '2026-11-14T05:00:00.000Z',
          purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
        }),
        seedRow({
          id: A2,
          createdAt: '2026-11-15T05:00:00.000Z',
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
      ]);
      const found = await h.port().findLatest({
        kind: 'install-decision',
        consentId: INSTALL,
      });
      expect(found).toEqual({
        purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
      });
      expectPlainRow(found);
      expect(Object.keys(found ?? {})).toEqual(['purposes']);
    });

    it('newest createdAt wins, and a higher id breaks a tie', async () => {
      const at = '2026-11-14T05:00:00.000Z';
      await h.seed([
        seedRow({
          id: A1,
          createdAt: at,
          purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: false }],
        }),
        seedRow({
          id: A2,
          createdAt: at,
          purposes: [{ purposeCode: 'ANALYTICS_TRACKING', granted: true }],
        }),
        seedRow({
          id: A3,
          createdAt: '2026-11-13T05:00:00.000Z',
          purposes: [{ purposeCode: 'essential', granted: true }],
        }),
      ]);
      const found = await h.port().findLatest({
        kind: 'install-purpose',
        consentId: INSTALL,
        purposeCodes: ['product_analytics', 'ANALYTICS_TRACKING'],
      });
      expect(found?.purposes).toEqual([
        { purposeCode: 'ANALYTICS_TRACKING', granted: true },
      ]);
    });

    it('an account lookup does not see another member', async () => {
      await h.seed([
        seedRow({ id: A1, userId: OTHER, consentId: 'other-install' }),
        seedRow({ id: A2, userId: MEMBER }),
      ]);
      const found = await h.port().findLatest({
        kind: 'account-decision',
        userId: MEMBER,
      });
      expect(found?.purposes?.[0].purposeCode).toBe('ANALYTICS_TRACKING');
      const missed = await h.port().findLatest({
        kind: 'account-purpose',
        userId: MEMBER,
        purposeCodes: ['essential'],
      });
      expect(missed).toBeNull();
    });

    it('linked decisions match every listed install and no account-link row', async () => {
      await h.seed([
        seedRow({
          id: A1,
          consentId: 'install-a',
          createdAt: '2026-11-13T05:00:00.000Z',
          purposes: [{ purposeCode: 'essential', granted: true }],
        }),
        seedRow({
          id: A2,
          consentId: 'install-b',
          createdAt: '2026-11-15T05:00:00.000Z',
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
        seedRow({
          id: A3,
          consentId: 'install-b',
          createdAt: '2026-11-14T05:00:00.000Z',
          purposes: [{ purposeCode: 'product_analytics', granted: false }],
        }),
      ]);
      const found = await h.port().findLatest({
        kind: 'linked-decisions',
        consentIds: ['install-b', 'install-a'],
      });
      expect(found?.purposes).toEqual([
        { purposeCode: 'product_analytics', granted: false },
      ]);
    });

    it('a missing decision answers null', async () => {
      expect(
        await h.port().findLatest({
          kind: 'install-decision',
          consentId: 'missing',
        }),
      ).toBeNull();
    });

    it('linked consent ids are newest first, raw, and capped', async () => {
      const rows: ConsentSeed[] = [];
      for (let i = 0; i < 26; i += 1) {
        const hex = (0xb0 + i).toString(16);
        rows.push(
          seedRow({
            id: `665f0c0ffee00000000000${hex}`,
            consentId: i === 3 ? '  install-a  ' : `install-${i}`,
            userId: MEMBER,
            method: 'ACCOUNT_LINK',
            purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
            createdAt: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
          }),
        );
      }
      await h.seed(rows);
      const linked = await h.port().findLinkedConsentIds(MEMBER);
      expect(linked).toHaveLength(25);
      expect(linked[0]).toEqual({ consentId: 'install-25' });
      expect(linked.some((row) => row.consentId === 'install-0')).toBe(false);
      expect(linked.some((row) => row.consentId === '  install-a  ')).toBe(
        true,
      );
      for (const row of linked) {
        expectPlainRow(row);
        expect(Object.keys(row)).toEqual(['consentId']);
      }
    });

    it('an account link is inserted once and the second call returns the same id', async () => {
      const port = h.port();
      const first = await port.upsertAccountLink(INSTALL, MEMBER);
      const second = await port.upsertAccountLink(
        INSTALL,
        MEMBER.toUpperCase(),
      );
      expect(first).toEqual({
        id: accountLinkObjectId(INSTALL, MEMBER).toHexString(),
      });
      expect(second).toEqual(first);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(
        expect.objectContaining({
          id: first?.id,
          consentId: INSTALL,
          userId: MEMBER,
          method: 'ACCOUNT_LINK',
        }),
      );
      expect(rows[0].purposes).toEqual([
        { purposeCode: 'ACCOUNT_LINK', granted: true },
      ]);
    });

    it('a duplicate id that is not this tuple throws and leaves the row', async () => {
      const id = accountLinkObjectId(INSTALL, MEMBER).toHexString();
      await h.seed([
        seedRow({
          id,
          consentId: 'someone-else',
          userId: MEMBER,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
      ]);
      await expect(
        h.port().upsertAccountLink(INSTALL, MEMBER),
      ).rejects.toThrow();
      expect((await h.stored())[0].consentId).toBe('someone-else');
    });

    it('deletes account-link rows and leaves the decision', async () => {
      await h.seed([
        seedRow({
          id: A1,
          userId: MEMBER,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
        seedRow({ id: A2, userId: MEMBER, method: 'banner accept (web)' }),
        seedRow({
          id: A3,
          userId: OTHER,
          method: 'ACCOUNT_LINK',
          purposes: [{ purposeCode: 'ACCOUNT_LINK', granted: true }],
        }),
      ]);
      await expect(h.port().deleteAccountLinks(MEMBER)).resolves.toBe(1);
      const left = (await h.stored()).map((row) => row.id).sort();
      expect(left).toEqual([A2, A3].sort());
    });

    it('a failed store throws and never returns an empty answer', async () => {
      const broken = h.brokenPort();
      const queries: LatestConsentQuery[] = [
        { kind: 'install-decision', consentId: INSTALL },
        {
          kind: 'install-purpose',
          consentId: INSTALL,
          purposeCodes: ['product_analytics'],
        },
        { kind: 'account-decision', userId: MEMBER },
        {
          kind: 'account-purpose',
          userId: MEMBER,
          purposeCodes: ['product_analytics'],
        },
        { kind: 'linked-decisions', consentIds: [INSTALL] },
      ];
      await expect(broken.insertDecision(INSERT)).rejects.toThrow();
      await expect(broken.upsertAccountLink(INSTALL, MEMBER)).rejects.toThrow();
      for (const query of queries) {
        await expect(broken.findLatest(query)).rejects.toThrow();
      }
      await expect(broken.findLinkedConsentIds(MEMBER)).rejects.toThrow();
      await expect(broken.deleteAccountLinks(MEMBER)).rejects.toThrow();
    });
  });
}
