# Pin distinct-vs-find start order with a caller-level call log, not commands

- Lesson: Prove start order between a Mongoose `distinct` and a `find` using a call log at the level that initiates both reads (such as the controller), or claim no order pin.
- Why: A Mongoose `distinct` reaches the driver before a `find` started a tick earlier (just as `countDocuments` beats `find`), so recorded `commands` cannot pin which read started first.
- Source: #6984 (`notes/reviews/6984-15b2bcf.md`)
