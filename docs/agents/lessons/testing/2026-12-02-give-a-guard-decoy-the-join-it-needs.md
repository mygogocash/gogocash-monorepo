# Give a guard decoy the join it needs

- Lesson: When an aggregation guards a field before a `$lookup` (such as `user_id: { $type: 'objectId' }`), the decoy row must also have a partner row in the joined collection, stored under the same text or null key. Without that partner, a later stage drops the decoy anyway.
- Why: In #6466 Part 12, the person-profile contract stored conversions whose member was text, null or missing, but no consent under those keys. The consent `$match` already removed them, so an adapter that dropped the `$type` guard passed every behaviour test on both legs. Only the command pins caught it, until the test stored a granting consent under the text member and under a null member.
- Source: #6466 Part 12.
