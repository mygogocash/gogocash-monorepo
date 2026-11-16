# A checkout-step curl failure is not a code failure

- Lesson: When CI dies in the checkout step with a curl exit code and HTTP status 0, re-run the failed jobs. Do not change code. The same applies when dispatch fails before any step because a GitHub token could not be created. A push refused with `remote rejected (Internal Server Error)` after the gate passed is retried, not rewritten.
- Why: On 28 Oct the app typecheck job on #4421 failed after 9 seconds: pack download curl exit 6 and HTTP status 0, which means the host did not resolve. Typecheck never started, and the CI gate went red on that failure. On 30 Oct, during a GitHub 500 and 502 spell, #4736's api typecheck failed at "Dispatch failed: Failed to create GitHub token with requested permissions: unavailable", and a later push was refused with an internal server error until the retry.
- Source: #4421
