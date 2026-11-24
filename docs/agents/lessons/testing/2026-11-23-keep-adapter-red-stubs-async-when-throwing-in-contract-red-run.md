# Keep stub methods async in a contract RED run so rejects tests fail properly

- Lesson: Run a port contract's RED proof with the adapter stub methods still `async` (bodies replaced by a throw) rather than throwing synchronously, because a synchronous throw makes every `expect(...).rejects` test fail at the call line and overstates the RED count.
- Why: In #6867, an `async` stub left 3 `rejects` tests passing on both stores, whereas the PR's synchronous-throw stub showed 25 of 25 failing.
- Source: #6867 (6867-ced5ded.md), 23 Nov 2026
