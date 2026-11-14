# Run a new spec against a stub that throws everywhere and read which tests pass: each one asserts nothing

- Lesson: Before implementing, write each function as a stub that throws `NOT_IMPLEMENTED`, run the new spec, and list the tests that pass (the reporter hides passes, so read them from the JSON output). A test that passes against a stub either accepts any error, or never calls the function, or is a deliberate premise check. Harden the first kind by asserting the error class, and say so for the third.
- Why: In #2229, 9 of 59 helper tests passed against the stub: six "refuses, and the message holds no value" cases that took any thrown error, and three premise or control checks. Asserting the specific error class turned the six red. A hand-written loop that ended in `expect(x.length >= 0)` was caught the same way, by reading what the test could fail on.
- Source: #2229 (`mycashback-buyer-id-hash.spec.ts`)
