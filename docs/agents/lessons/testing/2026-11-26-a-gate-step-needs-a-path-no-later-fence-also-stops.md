# A gate's step needs a path that no later fence also stops

- Lesson: Record a gate on a path where no later check gives the same answer, then prove it with the mutant that removes the gate. A disabled `friend_referral` task is also skipped by the C3 fence (the primary referral task is chosen among enabled tasks only), so removing the `enabled` check in `applyOutboxInSession` changed no answer; a disabled `partner_action` task has no fence behind that check.
- Why: On #6901 the disabled-task mutant (G18) left step 24's answer and rows unchanged; step 24b, a disabled partner task beside an enabled one for another action, pays 25 points under the mutant.
- Source: #6901
