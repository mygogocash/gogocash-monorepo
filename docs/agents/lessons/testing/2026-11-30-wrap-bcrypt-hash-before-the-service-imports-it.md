# Wrap bcrypt hash before the service imports it

- Lesson: For a recording that needs a deterministic bcrypt hash, install a Jest module factory that retains the real bcrypt exports and wraps `hash` in `jest.fn`. Set its result per step and assert the service passed the generated code and intended cost. Keep bcrypt's real comparison against the synthetic seed.
- Why: Spying on `require('bcrypt').hash` after SWC loads a wildcard import misses the captured function. The service still produces a randomly salted hash and the spy records zero calls.
- Source: #6399 Part 5, PR A
