# Pin an empty-ops bulkWrite guard with a recorded no-op step for raw-driver adapters

- Lesson: Pin a service empty-`ops` guard before `Model.bulkWrite` using a recorded no-op step when migrating to a raw-driver adapter.
- Why: Mongoose 9.11.4 `Model.bulkWrite` returns an empty result for `ops.length === 0` without calling the driver, so a mutant that drops a service's own empty-ops guard survives (x30 in `#6802`); the recorded no-op step is what pins the outcome for an adapter on the raw driver.
- Source: #6802 (6802-e834c88)
