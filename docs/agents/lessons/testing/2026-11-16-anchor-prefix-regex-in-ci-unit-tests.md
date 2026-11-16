# Pin prefix and legacy regex filters in CI unit tests

- Lesson: Add CI unit tests for anchored prefix and legacy regex filters (such as outbox `eventKey` patterns), rather than leaving them covered only by local MongoDB recording suites.
- Why: An unanchored legacy pattern would count `evt` as already paid when `evt-2` has an outbox row, so the award would be lost. Before #6618, only the local recordings, which CI skips, caught that pattern.
- Source: #6611, #6618 (#6403)
