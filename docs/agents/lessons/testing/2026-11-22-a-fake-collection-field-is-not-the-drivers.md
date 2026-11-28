# A fake model's name cannot live on collection

- Lesson: When a fake Mongoose model also carries the driver's `collection` object (`countDocuments`), keep the collection's name on another field. `private collection` is `this.collection` at runtime, and assigning `collection: { countDocuments }` overwrites the name, so every read and write uses the wrong bucket and comes back empty.
- Why: The provisional-score engine's in-memory contract store seeded `quests` and then `findById` returned null. The rows were in the store. The model looked them up under the collection object, which stringifies to a different key.
- Source: #6929 (#6403 Part 6)
