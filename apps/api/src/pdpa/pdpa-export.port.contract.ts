import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  ExportRequestInsert,
  ExportSlotClaim,
  PdpaExportPort,
} from './pdpa-export.port';

/**
 * The contract every `PdpaExportPort` adapter keeps (#6399 Part 3).
 * A held slot is the only non-throwing refusal. A store failure throws;
 * those tests are the ones a stub whose methods throw will pass.
 */

const MEMBER = '665f0c0ffee0000000000001';
const OTHER = '665f0c0ffee0000000000002';
const NOW = new Date('2026-11-15T05:00:00.000Z');
const STALE_BEFORE = new Date('2026-11-15T04:45:00.000Z');
const TOKEN = '00000000-0000-4000-8000-000000000001';
const NEXT = '00000000-0000-4000-8000-000000000002';

export type ExportRequestSeed = {
  id: string;
  userId: string;
  requestedAt: string;
  status: 'sent' | 'failed';
  delivery?: 'attachment' | 'link';
  sizeBytes?: number;
  mayHaveBeenDelivered?: boolean;
};

export type ExportRequestStored = {
  id: string;
  userId: string;
  requestedAt: string;
  status: string;
  delivery: string | null;
  sizeBytes: number | null;
  mayHaveBeenDelivered: boolean | null;
};

export type ExportClaimStored = {
  memberId: string;
  claimedAt: string;
  token: string;
};

export interface PdpaExportContractHarness {
  port(): PdpaExportPort;
  reset(): Promise<void>;
  seedRequest(rows: readonly ExportRequestSeed[]): Promise<void>;
  seedClaim(row: {
    memberId: string;
    claimedAt: string;
    token: string;
  }): Promise<void>;
  requests(): Promise<ExportRequestStored[]>;
  claims(): Promise<ExportClaimStored[]>;
  brokenPort(): PdpaExportPort;
}

function claim(overrides: Partial<ExportSlotClaim> = {}): ExportSlotClaim {
  return {
    memberId: MEMBER,
    now: NOW,
    staleBefore: STALE_BEFORE,
    token: TOKEN,
    ...overrides,
  };
}

const SENT: ExportRequestInsert = {
  status: 'sent',
  userId: MEMBER,
  requestedAt: NOW,
  sizeBytes: 64,
  delivery: 'attachment',
};

export function describePdpaExportPortContract(
  name: string,
  harness: () => PdpaExportContractHarness,
): void {
  describe(`PdpaExportPort contract: ${name}`, () => {
    let h: PdpaExportContractHarness;

    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('claims a free slot and refuses one that is still held', async () => {
      await expect(h.port().claimSlot(claim())).resolves.toBe('claimed');
      expect(await h.claims()).toEqual([
        { memberId: MEMBER, claimedAt: NOW.toISOString(), token: TOKEN },
      ]);
      await expect(
        h
          .port()
          .claimSlot(
            claim({ token: NEXT, now: new Date(NOW.getTime() + 1000) }),
          ),
      ).resolves.toBe('held');
      expect(await h.claims()).toEqual([
        { memberId: MEMBER, claimedAt: NOW.toISOString(), token: TOKEN },
      ]);
    });

    it('takes over a slot older than the stale instant and leaves a fresh one', async () => {
      await h.seedClaim({
        memberId: MEMBER,
        claimedAt: '2026-11-15T04:40:00.000Z',
        token: 'crashed',
      });
      await h.seedClaim({
        memberId: OTHER,
        claimedAt: NOW.toISOString(),
        token: 'in-flight',
      });
      await expect(h.port().claimSlot(claim())).resolves.toBe('claimed');
      await expect(
        h.port().claimSlot(claim({ memberId: OTHER, token: NEXT })),
      ).resolves.toBe('held');
      const claims = await h.claims();
      expect(claims).toEqual(
        expect.arrayContaining([
          { memberId: MEMBER, claimedAt: NOW.toISOString(), token: TOKEN },
          { memberId: OTHER, claimedAt: NOW.toISOString(), token: 'in-flight' },
        ]),
      );
      expect(claims).toHaveLength(2);
    });

    it('releases only the slot whose token matches', async () => {
      await h.seedClaim({
        memberId: MEMBER,
        claimedAt: NOW.toISOString(),
        token: TOKEN,
      });
      await h.port().releaseSlot(MEMBER, 'other-token');
      expect(await h.claims()).toHaveLength(1);
      await h.port().releaseSlot(MEMBER, TOKEN);
      expect(await h.claims()).toEqual([]);
    });

    it('a release of a missing slot answers nothing', async () => {
      await expect(
        h.port().releaseSlot(MEMBER, TOKEN),
      ).resolves.toBeUndefined();
    });

    it('a sent request stores delivery and no delivery flag, and returns only the id', async () => {
      const result = await h.port().insertRequest(SENT);
      expect(Object.keys(result)).toEqual(['id']);
      expect(result.id).toMatch(/^[0-9a-f]{24}$/);
      const [row] = await h.requests();
      expect(row.id).toBe(result.id);
      expect(row).toEqual(
        expect.objectContaining({
          userId: MEMBER,
          requestedAt: NOW.toISOString(),
          status: 'sent',
          delivery: 'attachment',
          sizeBytes: 64,
          mayHaveBeenDelivered: null,
        }),
      );
    });

    it('a failed request stores the delivery flag and no delivery', async () => {
      await h.port().insertRequest({
        status: 'failed',
        userId: MEMBER,
        requestedAt: NOW,
        sizeBytes: 64,
        mayHaveBeenDelivered: true,
      });
      const [row] = await h.requests();
      expect(row.status).toBe('failed');
      expect(row.delivery).toBeNull();
      expect(row.mayHaveBeenDelivered).toBe(true);
    });

    it('the newest counted request wins, and a failed row that was not delivered does not count', async () => {
      await h.seedRequest([
        {
          id: '665f0c0ffee00000000000c1',
          userId: MEMBER,
          requestedAt: '2026-11-15T01:00:00.000Z',
          status: 'sent',
          delivery: 'attachment',
          sizeBytes: 64,
        },
        {
          id: '665f0c0ffee00000000000c2',
          userId: MEMBER,
          requestedAt: '2026-11-15T03:00:00.000Z',
          status: 'failed',
          sizeBytes: 64,
          mayHaveBeenDelivered: true,
        },
        {
          id: '665f0c0ffee00000000000c3',
          userId: MEMBER,
          requestedAt: '2026-11-15T04:00:00.000Z',
          status: 'failed',
          sizeBytes: 64,
          mayHaveBeenDelivered: false,
        },
        {
          id: '665f0c0ffee00000000000c4',
          userId: OTHER,
          requestedAt: '2026-11-15T04:30:00.000Z',
          status: 'sent',
          delivery: 'link',
          sizeBytes: 8,
        },
      ]);
      const since = new Date('2026-11-14T05:00:00.000Z');
      const latest = await h.port().findLatestCounted(MEMBER, since);
      expect(latest).toEqual({ status: 'failed', mayHaveBeenDelivered: true });
      expectPlainRow(latest);
      expect(Object.keys(latest ?? {}).sort()).toEqual([
        'mayHaveBeenDelivered',
        'status',
      ]);
    });

    it('a sent row is the answer when it is the newest counted one, with no flag', async () => {
      await h.seedRequest([
        {
          id: '665f0c0ffee00000000000c5',
          userId: MEMBER,
          requestedAt: '2026-11-15T04:00:00.000Z',
          status: 'sent',
          delivery: 'attachment',
          sizeBytes: 64,
        },
      ]);
      const latest = await h
        .port()
        .findLatestCounted(MEMBER, new Date('2026-11-14T05:00:00.000Z'));
      expect(latest).toEqual({ status: 'sent' });
      expect(Object.keys(latest ?? {})).toEqual(['status']);
    });

    it('a request older than the window, or none at all, answers null', async () => {
      await h.seedRequest([
        {
          id: '665f0c0ffee00000000000c6',
          userId: MEMBER,
          requestedAt: '2026-11-13T05:00:00.000Z',
          status: 'sent',
          delivery: 'attachment',
          sizeBytes: 64,
        },
      ]);
      expect(
        await h
          .port()
          .findLatestCounted(MEMBER, new Date('2026-11-14T05:00:00.000Z')),
      ).toBeNull();
      expect(
        await h
          .port()
          .findLatestCounted(
            '665f0c0ffee0000000000009',
            new Date('2026-11-14T05:00:00.000Z'),
          ),
      ).toBeNull();
    });

    it('a failed store throws and never returns an empty answer', async () => {
      const broken = h.brokenPort();
      await expect(broken.claimSlot(claim())).rejects.toThrow();
      await expect(broken.releaseSlot(MEMBER, TOKEN)).rejects.toThrow();
      await expect(broken.insertRequest(SENT)).rejects.toThrow();
      await expect(
        broken.findLatestCounted(MEMBER, new Date('2026-11-14T05:00:00.000Z')),
      ).rejects.toThrow();
    });
  });
}
