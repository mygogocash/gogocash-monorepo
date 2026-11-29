# Mark the line before the refused write in a cross-write rollback test

- Lesson: A contract test that runs a healthy write and then a broken port's write in one run, and checks that nothing committed, also passes against a stub whose methods all throw: the healthy write throws first, so the run rolls back an empty change. Set a flag on the line just before the refused call and assert it after the run, so only that refusal can end the run. Checking the healthy write's answer inside the run does not help, because the stub throws before the check.
- Why: In the first RED run of the legal-documents Terms contract, the two tests "a refused acceptance (decision) rolls back the writes before it" passed against the throwing adapter. With the flag, both failed for a behaviour reason.
- Source: #6396 Part 8, PR B (the move after #7255)
