import type { ClientSession, Connection } from 'mongoose';

import { callLog } from 'src/test-support/recorded-response';

import type { Row } from './recording-effects';

/**
 * Stand-ins for the two services `AdminMoneyOperationsService` calls outside
 * its folder on the held-conversion, claim-attach and MyCashback routes
 * (#6405 Part 1). Test-only: no production file imports this.
 *
 * - `AdminService` (`admin/admin.service.ts`): the reviewed release,
 *   `releaseQuarantinedConversion`. It moves in Parts 31 to 33.
 * - `ConversionIngestService` (`involve/`): the click-proof reads
 *   (`issuedMintIds`, `earliestIssuedMintAt`), the Keep writes
 *   (`recordQuarantineKeep`, `recordQuarantineKeepNote`) and the claim attach
 *   (`previewClaimAttach`, `attachClaimMemberToUnattributedConversion`). It
 *   is #6466's.
 *
 * WHAT A STAND-IN IS. It answers what a step's script tells it to, and keeps
 * what it was called with (`calls`), so a recording shows the arguments the
 * service under record passed. It is not the real service: the rules those
 * services apply are recorded by their own suites, not here. A call a step
 * did not script fails with a plain error, so a recording shows it.
 *
 * THE MARK. A stand-in for a call that writes in production takes the
 * session the service hands it and inserts ONE row through it into
 * `STAND_IN_WRITES` (`{ call, conversion_id }`). The row is the stand-in's
 * own: production writes the conversion instead. It is there so a recording
 * shows whether the caller's transaction covered the call: the insert's
 * command says whether it ran in the transaction, and after an abort the row
 * is gone. A caller that stops passing its session leaves the row behind.
 *
 * THE ATTACH'S TRANSACTION. The real attach runs its write and the service's
 * `audit` callback in a transaction of its own. The stand-in does the same,
 * with its mark as the write, so a recording shows the audit row landing in
 * (or rolling back with) that transaction. The transaction is the
 * stand-in's: the real one is recorded with #6466's suites.
 */
export const STAND_IN_WRITES = 'recorded_stand_in_writes';

type Fails = 'fails';

/** What one click-proof read answers for a member's shop. */
type Mints = { ids: string[]; firstAt: Date | null } | Fails;

export type OutsideScript = {
  /** `AdminService.releaseQuarantinedConversion`: its answer, or a throw. */
  release?: () => unknown;
  /** Runs inside the release call, before it answers (another writer). */
  duringRelease?: () => Promise<unknown>;
  /** `recordQuarantineKeep`: whether its write matched. Default: it did. */
  keep?: boolean | Fails;
  /** `recordQuarantineKeepNote`: whether its write matched. Default: it did. */
  keepNote?: boolean | Fails;
  /** Runs inside a Keep call, before it answers (another writer). */
  duringKeep?: () => Promise<unknown>;
  /** The click-proof reads, by `member|offer|source|merchant`. */
  mints?: Record<string, Mints>;
  /** `previewClaimAttach`: its answer. */
  attachPreview?: Row;
  /**
   * `attachClaimMemberToUnattributedConversion`: the row fingerprint it
   * checks with the service, then a refusal, or the change it applies.
   */
  attach?: {
    stateHash: string;
    refusal?: Row;
    change?: { before: Row; after: Row };
    restoredStatus?: string;
    /**
     * The ingest had already attached the row for this request id: it
     * answers `replayed` and runs no write and no audit.
     */
    alreadyApplied?: boolean;
  };
};

const storeDown = () => new Error('mongo down');

/** Whether a call was handed a session that is inside a transaction. */
function sessionMark(session?: ClientSession): string {
  if (!session) return 'no session';
  return session.inTransaction() ? 'a session in a transaction' : 'a session';
}

export function outsideServices(connection: () => Connection) {
  const adminService = callLog();
  const ingest = callLog();
  let script: OutsideScript = {};

  const unscripted = (call: string): never => {
    throw new Error(`The step has no script for ${call}.`);
  };

  /** The stand-in's own row, through the session it was given. */
  const mark = async (
    call: string,
    conversionId: string,
    session?: ClientSession,
  ) => {
    await connection()
      .collection(STAND_IN_WRITES)
      .insertOne(
        { call, conversion_id: conversionId },
        session ? { session } : {},
      );
  };

  const mints = (
    memberId: string,
    offerId: number,
    source: string,
    merchantId: number,
  ) => script.mints?.[`${memberId}|${offerId}|${source}|${merchantId}`];

  return {
    calls: {
      adminService: adminService.source,
      ingest: ingest.source,
    },
    reset(next: OutsideScript = {}) {
      script = next;
    },

    adminService: {
      releaseQuarantinedConversion: async (...args: unknown[]) => {
        adminService.record('releaseQuarantinedConversion', ...args);
        await script.duringRelease?.();
        return (script.release ?? (() => unscripted('the release')))();
      },
    },

    ingest: {
      issuedMintIds: async (
        memberId: string,
        offerId: number,
        source: string,
        merchantId: number,
      ) => {
        ingest.record('issuedMintIds', memberId, offerId, source, merchantId);
        const answer = mints(memberId, offerId, source, merchantId);
        if (answer === 'fails') throw storeDown();
        return answer?.ids ?? [];
      },
      earliestIssuedMintAt: async (
        memberId: string,
        offerId: number,
        source: string,
        merchantId: number,
      ) => {
        ingest.record(
          'earliestIssuedMintAt',
          memberId,
          offerId,
          source,
          merchantId,
        );
        const answer = mints(memberId, offerId, source, merchantId);
        if (answer === 'fails') throw storeDown();
        return answer?.firstAt ?? null;
      },
      recordQuarantineKeep: async (
        conversionId: string,
        keep: Row,
        session?: ClientSession,
      ) => {
        ingest.record(
          'recordQuarantineKeep',
          conversionId,
          keep,
          sessionMark(session),
        );
        if (script.keep === 'fails') throw storeDown();
        await script.duringKeep?.();
        if (script.keep === false) return false;
        await mark('recordQuarantineKeep', conversionId, session);
        return true;
      },
      recordQuarantineKeepNote: async (
        conversionId: string,
        change: Row,
        session?: ClientSession,
      ) => {
        ingest.record(
          'recordQuarantineKeepNote',
          conversionId,
          change,
          sessionMark(session),
        );
        if (script.keepNote === 'fails') throw storeDown();
        await script.duringKeep?.();
        if (script.keepNote === false) return false;
        await mark('recordQuarantineKeepNote', conversionId, session);
        return true;
      },
      previewClaimAttach: async (conversionId: string, userId: string) => {
        ingest.record('previewClaimAttach', conversionId, userId);
        return script.attachPreview ?? unscripted('the claim-attach preview');
      },
      attachClaimMemberToUnattributedConversion: async (
        conversionId: string,
        input: {
          verifyStateHash: (stateHash: string) => boolean;
          audit: (change: unknown, session: ClientSession) => Promise<void>;
        } & Row,
      ) => {
        const { verifyStateHash, audit, ...plain } = input;
        ingest.record(
          'attachClaimMemberToUnattributedConversion',
          conversionId,
          plain,
        );
        const attach = script.attach ?? unscripted('the claim attach');
        // The real attach checks the state the admin previewed first, and
        // runs the audit inside its own transaction, after the change.
        if (!verifyStateHash(attach.stateHash)) {
          return { attached: false, reason: 'preview_stale' };
        }
        if (attach.refusal) return { attached: false, ...attach.refusal };
        if (attach.alreadyApplied) {
          return {
            attached: true,
            replayed: true,
            conversion_id: conversionId,
            user_id: plain.userId,
            restored_status: attach.restoredStatus ?? 'approved',
          };
        }
        const session = await connection().startSession();
        try {
          await session.withTransaction(async () => {
            await mark(
              'attachClaimMemberToUnattributedConversion',
              conversionId,
              session,
            );
            await audit(attach.change, session);
          });
        } finally {
          await session.endSession();
        }
        return {
          attached: true,
          replayed: false,
          conversion_id: conversionId,
          user_id: plain.userId,
          restored_status: attach.restoredStatus ?? 'approved',
        };
      },
    },
  };
}
