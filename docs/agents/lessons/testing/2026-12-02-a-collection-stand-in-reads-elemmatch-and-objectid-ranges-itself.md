# A collection stand-in reads $elemMatch and ObjectId ranges itself

- Lesson: When a CI contract spec runs the real Mongo adapter over collection stand-ins, wrap `mongoFilterMatches` in the spec with the operators the adapter sends that it does not read: `$elemMatch` (every inner condition on one array element) and `$gt` on an ObjectId (compare `toHexString()`). Do not widen the shared helper in a move PR.
- Why: `mongoFilterMatches` throws on `$elemMatch`, and its range operators compare only two dates or two numbers, so an ObjectId page cursor (`_id: { $gt: afterId }`) matches nothing. A stand-in that silently lost those rows would pass a wrong adapter in CI.
- Source: #7392 (#6403 Part 12a, the quest media clean-up port, PR B)
