import type { MemberMergeLateSweepResult } from './member-merge-late-sweep';

/**
 * Store port behind `MemberMergeLateSweepCron`: runs one leased batch of due
 * member-merge late-sweep passes against the store.
 */
export abstract class MemberMergeLateSweepPort {
  abstract sweepDue(now: Date): Promise<MemberMergeLateSweepResult>;
}
