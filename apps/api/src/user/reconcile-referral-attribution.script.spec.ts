import { Types } from 'mongoose';

import {
  parseReferralReconcileOptions,
  runReconcileReferralAttributionCli,
  runReconcileReferralAttributionWithPort,
} from '../../scripts/reconcile-referral-attribution';
import { ScriptUsageError } from '../../scripts/pg-script-client';
import type { ReferralReconcilePort } from './referral-reconcile.port';

function makeStubPort(): ReferralReconcilePort & {
  writes: {
    setInviter: number;
    outbox: number;
    claims: number;
    steps: number;
  };
} {
  const inviterId = new Types.ObjectId('642300000000000000000001');
  const friendId = new Types.ObjectId('642300000000000000000002');
  const visitTime = new Date('2026-01-01T00:00:00.000Z');
  const joinTime = new Date('2026-01-02T00:00:00.000Z');
  let referredBy: string | null = null;
  const writes = { setInviter: 0, outbox: 0, claims: 0, steps: 0 };

  return {
    writes,
    isReady: () => true,
    findConvertedVisitsWithReferralCode: async () => [
      { converted_user_id: friendId },
    ],
    findUsersWithoutInviter: async (_ids, limit) =>
      referredBy !== null
        ? []
        : [
            {
              _id: friendId,
              createdAt: joinTime,
              referred_by: null,
            },
          ].slice(0, limit),
    findVisitsByConvertedUserId: async () => [
      {
        _id: 'visit-1',
        converted_user_id: friendId,
        converted_at: joinTime,
        referral_code: 'INV123',
        first_seen_at: visitTime,
        last_seen_at: visitTime,
        consent_granted: true,
        steps_reached: [],
        trail: [],
      },
    ],
    resolveCode: async (code) =>
      code.trim().toUpperCase() === 'INV123' ? inviterId.toHexString() : null,
    readInviterLink: async (userId) =>
      userId === friendId.toHexString()
        ? { _id: friendId, referred_by: referredBy ?? undefined }
        : null,
    setInviterIfUnset: async (_friendId, id) => {
      if (referredBy !== null) return false;
      referredBy = id;
      writes.setInviter += 1;
      return true;
    },
    clearInviterIfStill: async (_friendId, id) => {
      if (referredBy !== id) return false;
      referredBy = null;
      return true;
    },
    upsertQuestOutboxRepaired: async () => {
      writes.outbox += 1;
      return true;
    },
    createApprovedClaim: async () => {
      writes.claims += 1;
    },
    distinctConvertedUserIds: async () => [friendId],
    friendState: async () => ({
      activated: true,
      conversionApproved: true,
      phoneVerified: true,
    }),
    recordReferralMemberStep: async () => {
      writes.steps += 1;
    },
  };
}

describe('reconcile-referral-attribution script (#6423)', () => {
  it('parses --apply, lets --dry-run win, and validates --limit=N', () => {
    expect(parseReferralReconcileOptions([])).toEqual({
      apply: false,
      limit: 500,
    });
    expect(parseReferralReconcileOptions(['--apply'])).toEqual({
      apply: true,
      limit: 500,
    });
    expect(
      parseReferralReconcileOptions(['--apply', '--dry-run', '--limit=25']),
    ).toEqual({
      apply: false,
      limit: 25,
    });
    expect(parseReferralReconcileOptions(['--limit=0'])).toEqual({
      apply: false,
      limit: 500,
    });
    expect(parseReferralReconcileOptions(['--limit=abc'])).toEqual({
      apply: false,
      limit: 500,
    });
  });

  it('runs dry-run without writing and emits PDPA-safe count-only logs', async () => {
    const port = makeStubPort();
    const lines: string[] = [];

    const result = await runReconcileReferralAttributionWithPort(
      port,
      { apply: false, limit: 10 },
      { log: (line) => lines.push(line) },
    );

    expect(result.summary.examined).toBe(1);
    expect(result.summary.creditable).toBe(1);
    expect(result.summary.credited).toBe(0);
    expect(result.steps).toEqual({ examined: 1, stepsClaimed: 3 });
    expect(port.writes).toEqual({
      setInviter: 0,
      outbox: 0,
      claims: 0,
      steps: 0,
    });
    expect(lines).toEqual([
      '[reconcile-referral-attribution] dry run — examined 1, creditable 1, credited 0, unknown code 0, self-referral 0, referral loop 0, broken merge link 0, already referred 0',
      '[reconcile-referral-attribution] dry run — forward funnel: 1 invited friends examined, 3 steps claimed',
      'Nothing was written. Re-run with --apply to credit these inviters.',
    ]);
    for (const line of lines) {
      expect(line).not.toMatch(/64230000000000000000000/);
    }
  });

  it('applies writes through ReferralReconcilePort when apply is true', async () => {
    const port = makeStubPort();
    const lines: string[] = [];

    const result = await runReconcileReferralAttributionWithPort(
      port,
      { apply: true, limit: 10 },
      { log: (line) => lines.push(line) },
    );

    expect(result.summary.credited).toBe(1);
    expect(result.summary.pointsQueued).toBe(1);
    expect(port.writes).toEqual({
      setInviter: 1,
      outbox: 1,
      claims: 1,
      steps: 3,
    });
    expect(lines).toEqual([
      '[reconcile-referral-attribution] applied — examined 1, creditable 1, credited 1, unknown code 0, self-referral 0, referral loop 0, broken merge link 0, already referred 0',
      '[reconcile-referral-attribution] applied — forward funnel: 1 invited friends examined, 3 steps claimed',
    ]);
  });

  it('fails closed on invalid DATA_STORE, missing URIs, or weak Postgres TLS options', async () => {
    await expect(
      runReconcileReferralAttributionCli([], { DATA_STORE: 'sqlite' }),
    ).rejects.toThrow(ScriptUsageError);

    await expect(
      runReconcileReferralAttributionCli([], { DATA_STORE: 'postgres' }),
    ).rejects.toThrow(/POSTGRES_URL is required/);

    await expect(
      runReconcileReferralAttributionCli([], {
        DATA_STORE: 'postgres',
        POSTGRES_URL:
          'postgres://user:secret@db.example.com:5432/gogocash?sslmode=disable',
      }),
    ).rejects.toThrow(/sslmode/);

    await expect(
      runReconcileReferralAttributionCli([], { DATA_STORE: 'mongo' }),
    ).rejects.toThrow(/MONGO_URI is required/);
  });
});
