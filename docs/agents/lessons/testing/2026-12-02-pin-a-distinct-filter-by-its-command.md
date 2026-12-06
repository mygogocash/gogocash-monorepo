# Pin a distinct filter by its command, not its answer

- Lesson: When a moved `distinct(field, { field: { $exists: true } })` keeps its filter, pin that filter with a command witness (a `commandStarted` listener that compares `key` and `query`). An answer case cannot fail when the filter is dropped, because `distinct` already leaves out every row without the field. Rows that hold a null or a text id still belong in the answer case, since `$exists: true` keeps them.
- Why: In #6467 Part 4 the probe mutant that dropped the `$exists: true` filter from `MongoReferralAdapter.listConvertedMemberIds` passed every answer case on real MongoDB. Only "sends the commands the helpers and the service sent before the move" failed. A move must send the same query call for call, so a contract without that witness would let the query change unseen.
- Source: #6467 Part 4, PR B.
