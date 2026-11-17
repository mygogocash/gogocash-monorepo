# Point fix-round briefs at the exact repo lessons

- Lesson: When a fix-round brief asks a builder to add a log-leak test or a fake store, link the repo lessons directly—all six log levels plus `util.inspect` ([watch-every-log-level-and-deep-inspect-for-leaks](../testing/2026-11-16-watch-every-log-level-and-deep-inspect-for-leaks.md)), and throwing on unmodeled fake options ([check-a-fake-store-against-mongodb-with-one-shared-table](../testing/2026-11-15-check-a-fake-store-against-mongodb-with-one-shared-table.md)).
- Why: On `#6665`, the fix-round brief asked for five levels and "the fake", so the builder followed the brief and shipped a log test missing `fatal` and a fake that ignored `returnDocument`.
- Source: #6665
