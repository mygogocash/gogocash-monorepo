# Isolate each money-boundary read failure

- Lesson: When a port assembles a money snapshot from multiple reads, seed every input and make one collection fail at a time. Assert that the specific store error reaches the caller on every contract leg.
- Why: In #7284 a closed connection let a later rejection mask a swallowed users error on MongoDB. Swallowing a downstream rejection also passed both contracts and the recorded replay. An isolated failure fixture makes each swallowed rejection return a partial snapshot and fail its own assertion.
- Source: #7284 (fix round 3, M1)
