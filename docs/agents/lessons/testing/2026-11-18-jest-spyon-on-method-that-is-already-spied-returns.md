# `jest.spyOn` on a method that is already spied returns the SAME mock

- Lesson: `jest.spyOn` on a method that is already spied returns the SAME mock, so a helper that spies it again re-points the outer spy and its `restore()` removes it; never start such a helper under an outer spy, or restore the outer one after.
- Why: Probe on #6717's `captureEveryLog()`: the outer mock counted the call, and after `restore()` `Logger.prototype.log` was no longer a mock.
- Source: #6717 ([6717-5f27377])
