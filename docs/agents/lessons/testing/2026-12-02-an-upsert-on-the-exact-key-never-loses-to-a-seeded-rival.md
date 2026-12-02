# An upsert on the exact key never loses to a seeded rival

- Lesson: To record the duplicate-key branch of an insert-if-absent upsert (`updateOne(keyFilter, { $setOnInsert }, { upsert: true })`), make the model's `updateOne` write the rival row through an unmonitored connection and then reject once with a real E11000 error taken from a double insert on the same unique index. In PR B, build the adapter on the same model object the recorded spec spies on, so the replay still reaches the injected error.
- Why: A rival row that already exists before the write matches the upsert's own filter. The upsert then updates nothing and raises nothing, so the recording never reaches the `catch`. A real duplicate needs two inserts in flight at once, which no recording can order. An adapter built on another model instance bypasses the spy, and the replay then fails for the wrong reason.
- Source: #6403 Part 14, PR A, steps 33 and 36 (`apps/api/src/ads/ads-double.recorded.mongo.spec.ts`).
