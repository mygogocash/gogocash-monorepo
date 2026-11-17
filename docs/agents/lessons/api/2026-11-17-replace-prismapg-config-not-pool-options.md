# Replace PrismaPg config; it is the pool's options object

- Lesson: After `new PrismaPg(pool)`, replace the factory's `config` property. Do not delete fields on `pool.options`.
- Why: PrismaPg stores `pool.options` on `config` by reference, so `util.inspect` and `JSON.stringify` print the host, user and database. Deleting those fields on the shared object takes them off the pool the driver still uses.
- Source: #6408 Part 3b-2 PR A
