# Map a MongoDB sparse unique index to WHERE col IS NOT NULL only with the caveat that MongoDB also indexes a stored null (two nulls collide on 8.3.7)

- Lesson: Map a MongoDB sparse unique index to WHERE col IS NOT NULL only with the caveat that MongoDB also indexes a stored null (two nulls collide on 8.3.7); clear such fields with $unset.
- Why: #6748 probe: email_1 refused a second stored null on MongoDB, the Postgres key kept both.
- Source: #6748 ([6748-6a1aa58])
