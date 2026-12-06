# A fake populate casts the stored id, and a failure case pins the port's own rejection by identity

- Lesson: Make a fake model's `populate` cast the stored id with the referenced schema (a hex string names its row, text that is no id raises the real `CastError`) instead of returning a non-ObjectId value as it is, and prove it first with a probe on real MongoDB. In a service failure case, record each port call's rejection in the spy and assert the service's rejection with `toBe` against that call's rejection, and fail only the one read under test (by method and bucket) so the reads before it succeed.
- Why: On #8029 the fake returned a raw hex `user_id` as the owner where real populate returns the owner's projection, and the failure cases passed for a service that swapped `store down` for a new error or answered `rejected: 0` when only the released count failed (CR1 to CR3).
- Source: #8029 fix round 1
