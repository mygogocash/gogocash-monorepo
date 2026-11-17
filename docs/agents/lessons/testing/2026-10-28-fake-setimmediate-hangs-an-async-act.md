# Fake setImmediate hangs an async act

- Lesson: React 19 async `act` flushes with `require("timers").setImmediate`, and `@sinonjs/fake-timers` 11+ replaces `node:timers` methods, so faking `setImmediate` hangs `await act`.
- Why: It hangs when `setImmediate` is faked and settles when it is not. In specs that await `act`, use `vi.useFakeTimers` with `toFake` limited to `setTimeout` and `clearTimeout`.
- Source: #6655 (this PR), coordinator's notes, 28 Oct
