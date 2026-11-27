# Provide a new port in every hand-built test module of the service

- Lesson: When a move Part gives a service a port argument, search current main, not the PR's base, for every test module that lists the service in `providers`, add the adapter's port provider there, and run the full real-MongoDB suite on the updated head before hand-over.
- Why: In #6897 `RejectionReasonService` gained a `RejectionReasonPort` argument; `rejection-reasons-admin.recorded.mongo.spec.ts`, which main gained after the PR's base, built its own module without `REJECTION_REASON_PORT_PROVIDER`, so all 58 of its tests failed on Nest dependency resolution in the real-MongoDB run after the update merge, while the review, CI and the text merge were green.
- Source: #6897 (Depot run `t29l2vwrt0`, shard 6)
