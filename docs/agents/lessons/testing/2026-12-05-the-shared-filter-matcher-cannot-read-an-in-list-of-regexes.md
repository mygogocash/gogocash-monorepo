# The shared filter matcher cannot read an $in list of regexes

- Lesson: `mongoFilterMatches` (`apps/api/src/test-support/`) does not match a value against an `$in` list that holds `RegExp` entries, as `buildWithdrawableUserConversionsFilter` builds for the `status` spellings. In a fake, rewrite such a clause into one `$regex` that joins the patterns with `|` (keeping the flags) before calling the matcher. Do not change the shared matcher in a move PR: `apps/api/src/test-support/` is part of the recordings-unchanged receipt, so any edit there fails it.
- Why: Without the rewrite the fake answers no conversion at all, every contract case on the withdrawable read fails on the fake leg only, and the cause looks like a wrong filter in the adapter.
- Source: #6405 Part 24, PR B (`apps/api/src/withdraw/testing/fake-withdraw-read-models.ts`, `readable()`).
