# Check every masked key kind from a spelled preimage

- Lesson: When a recorded suite masks a key, check every masked key kind against a preimage spelled out in the spec and hashed with the shared primitive. Do not call the production key function for that check, and plant a mutant inside the key function to prove it.
- Why: The worker suite checked `job_key` and replaced every 64-hex `event_key` with a stand-in. Two event-key mutants then passed every step, because the ledger key never reached an assertion.
- Source: #6968
