# Grep the reader contracts for text-typed seeds before typing a Mongoose Number column

- Lesson: Before typing a Mongoose Number column, grep the reader contracts for text-typed seeds (`offer_id: '101'`): a `$type: 'number'` filter keeps them apart on MongoDB, while `double precision` or `bigint` folds them into a match.
- Why: Seen in #7220 at `tap-reports` :467 and :545.
- Source: #7220 (`notes/reviews/7220-ee7cd07.md`)
