import { Types } from 'mongoose';

import { type CreditReferralClaimInput } from '../referral-claim-settle';

/*
 * #9098: the instant referral credit, replayed by both stores. MongoDB records
 * each step (referral-credit-claim.recorded.mongo.spec.ts) and PostgreSQL
 * replays the same calls against those recordings
 * (referral-credit-claim.recorded.postgres.spec.ts), so the two stores leave
 * the same claim trail and queue the same join points. Each spec names the
 * recordings folder itself: the real-MongoDB spec planner
 * (scripts/ci/mongo-specs.mjs) binds a folder to the spec whose own text
 * names it.
 */

/** The clock while a step runs: the claim row's write time on both stores. */
export const CREDIT_CLAIM_RECORDED_AT = new Date('2026-12-10T05:00:00.000Z');
/** The credit's own instant (`now`): the row's `decided_at`. */
const DECIDED_AT = new Date('2026-12-10T04:59:00.000Z');

const id = (n: number) =>
  new Types.ObjectId(`69098a${n.toString(16).padStart(18, '0')}`);
export const CREDIT_CLAIM_FRIEND = id(1);
export const CREDIT_CLAIM_INVITER = id(2);
const EARLIER_INVITER = id(3);

export interface CreditClaimStep {
  name: string;
  /** The friend's stored inviter before the call. */
  friendInviter: string | null;
  input: CreditReferralClaimInput;
}

const base = {
  friendId: CREDIT_CLAIM_FRIEND,
  inviterId: CREDIT_CLAIM_INVITER.toHexString(),
  now: DECIDED_AT,
};

export const CREDIT_CLAIM_STEPS: readonly CreditClaimStep[] = [
  {
    // What the friend's "Who invited you?" answer sends (UserService.nameMyInviter).
    name: '01-friend-names-their-inviter',
    friendInviter: null,
    input: { ...base, evidence: 'friend_named', masked: '', namedBy: '' },
  },
  {
    name: '02-inviter-report-earns-no-join-points',
    friendInviter: null,
    input: {
      ...base,
      evidence: 'inviter_reported',
      masked: 'f***@example.test',
      namedBy: 'email',
    },
  },
  {
    name: '03-unlabelled-credit-earns-no-join-points',
    friendInviter: null,
    input: { ...base, masked: '', namedBy: '' },
  },
  {
    name: '04-friend-with-an-inviter-is-not-credited',
    friendInviter: EARLIER_INVITER.toHexString(),
    input: { ...base, evidence: 'friend_named', masked: '', namedBy: '' },
  },
];

export function creditClaimCall(step: CreditClaimStep) {
  return {
    port: 'UserServiceAuxPort',
    method: 'creditReferralClaimNow',
    friendInviter: step.friendInviter,
    input: step.input,
  };
}

/**
 * One claim row, as the MongoDB-to-PostgreSQL copy stores a claim document
 * (`REFERRALCLAIMS_COLS`, scripts/migration/mongo-to-pg-copy.mjs): a field the
 * document leaves out is null. The generated id is left out.
 */
export interface ClaimTrailRow {
  claimant_id: string | null;
  inviter_id: string;
  named_by: string | null;
  evidence: string | null;
  masked: string | null;
  referral_code: string | null;
  status: string;
  decided_by: string | null;
  decided_at: string | null;
  decided_reason: string | null;
  created_at: string | null;
  updated_at: string | null;
  version: number | null;
}

/**
 * One queued join-points row. `available_at` is left out: MongoDB stores the
 * event time there and PostgreSQL leaves it null, which the drain reads as
 * due now.
 */
export interface JoinPointsRow {
  source_type: string;
  source_event_id: string;
  aggregate_id: string;
  event_type: string;
  transition_version: number;
  occurred_at: string;
  payload: unknown;
  status: string;
  attempts: number;
}

export interface CreditClaimTrail {
  referredBy: string | null;
  claims: ClaimTrailRow[];
  joinPoints: JoinPointsRow[];
}

export function isoOrNull(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}
