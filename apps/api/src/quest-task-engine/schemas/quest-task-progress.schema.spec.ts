import { model, models } from 'mongoose';

import { QuestTaskProgressSchema } from './quest-task-progress.schema';

/*
 * #2819 — the engine records `max_referrals_per_user_missing` when a quest's
 * referral task has no per-inviter cap. The write uses updateOne without
 * validators, so an enum that omits the value only fails later, on the first
 * validate() or save() of such a row.
 */
describe('QuestTaskProgressSchema cap_reason', () => {
  const Progress =
    models.QuestTaskProgressCapReasonSpec ??
    model('QuestTaskProgressCapReasonSpec', QuestTaskProgressSchema);

  it.each([
    'max_awards_per_user',
    'max_referrals_per_user',
    'max_referrals_per_user_missing',
    null,
  ])('accepts %s', (capReason) => {
    const doc = new Progress({ cap_reason: capReason });
    const error = doc.validateSync(['cap_reason']);
    expect(error?.errors?.cap_reason).toBeUndefined();
  });

  it('still refuses an unknown reason', () => {
    const doc = new Progress({ cap_reason: 'some_other_reason' });
    expect(doc.validateSync(['cap_reason'])?.errors?.cap_reason).toBeDefined();
  });
});
