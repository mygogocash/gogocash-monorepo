# Retry or isolate sweepAbandonedMemoryStorage when other replset runs overlap

- Lesson: The delivery suite's `sweepAbandonedMemoryStorage > macOS, for real` test can lose a race with other sessions on a shared Mac if another `mongo-test-replset.mjs` run starts inside its ~4-second window and sweeps the deliberately abandoned RAM disk first.
- Why: Seen on #6881's first gate run on 22 Nov when a concurrent `mongo-test-replset.mjs` run emptied the sweep report; the retry passed.
- Source: #6881 (inbox candidate), 22 Nov 2026
