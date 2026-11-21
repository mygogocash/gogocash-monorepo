# Settle the promises a test starts together, or a mutant crashes the jest worker

- Lesson: A test that starts several calls at once and then awaits them one by one (`for (const p of started) await expect(p).rejects...`) stops at the first failed assertion and leaves the later rejections unhandled; under a mutant that makes one call resolve, those rejections crash the jest worker, the whole spec reports "failed to run", and the mutant session reads it as a suite error instead of a kill. Assert on `await Promise.allSettled(started)` instead, or start each call inside its own `await`.
- Why: #6402 Part 27b's "rejects, and does not throw at once, when a query cannot even be built" built five promises first; the `W-dup-all` mutant made the write resolve, and the call-shape spec crashed with "Jest worker encountered 4 child process exceptions". With `Promise.allSettled` the same mutant fails the test cleanly.
- Source: #6877 (#6402 Part 27b)
