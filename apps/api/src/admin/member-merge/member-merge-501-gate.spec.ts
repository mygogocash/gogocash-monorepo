import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { NotImplementedException } from '@nestjs/common';

import { ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE } from '@gogocash/contracts';

import { MemberMergeController } from './member-merge.controller';

/**
 * #5862: `POST /admin/member-merges` answers 501 and nothing runs a merge.
 * The wire answer is pinned in `member-merge.http.spec.ts` ("switch on: 501")
 * and the frame's own 501 (move:C rows with no mover) in
 * `member-merge-record-movers.spec.ts`. This pins the one way the gate could
 * be lifted by accident: a route, cron or script that calls `runMemberMerge`.
 *
 * Before anything calls it, the #5862 preconditions must hold, each with its
 * spec: a keyed credit retried after a merge replays (X1,
 * `wallet-adjustment-merged-replay.mongo.spec.ts`); a take-back or restore
 * line follows the merge and the late sweep moves one that raced it (X2);
 * a disabled account blocks the merge (X3); a clashing GoGoPass waiver takes
 * a free slot (X4); a friend whose move would close a referral loop loses
 * that link (X5). The move:C rows (memberships, pilot slots, consent,
 * sign-in identities) still wait on founder decisions (#4336).
 */
const API_SRC = path.resolve(__dirname, '..', '..');
/** The operator scripts run against production with the API's own code. */
const API_SCRIPTS = path.resolve(API_SRC, '..', 'scripts');
const DEFINED_IN = path.join(__dirname, 'member-merge-write.ts');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    if (!full.endsWith('.ts') || full.endsWith('.spec.ts')) return [];
    return [full];
  });
}

describe('the member merge 501 gate (#5862)', () => {
  it('the write route still answers 501, and no source outside the specs calls runMemberMerge', () => {
    const controller = new MemberMergeController(
      {} as never,
      {} as never,
      {} as never,
    );
    expect(() => controller.merge()).toThrow(
      new NotImplementedException(ADMIN_V2_MEMBER_MERGE_NOT_READY_MESSAGE),
    );

    const callers = [...sourceFiles(API_SRC), ...sourceFiles(API_SCRIPTS)]
      .filter((file) => file !== DEFINED_IN)
      .filter((file) =>
        /\brunMemberMerge\s*\(/.test(readFileSync(file, 'utf8')),
      )
      .map((file) => path.relative(API_SRC, file));
    expect(callers).toEqual([]);
  });
});
