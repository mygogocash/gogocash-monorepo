# A port-contract seed must obey the Offer unique key

- Lesson: Seed every contract row with its own `(source, offer_id)`, and run the port contract on a collection that has the Offer schema's indexes. `createCollection()` alone builds none (`autoIndex` is false), so a seed the real collection forbids stays green on the MongoDB leg.
- Why: The #7130 local coverage patch stored five rows with `source: 'involve'` and `offer_id: 9` in each refused-row test. On a collection with `{ source: 1, offer_id: 1 }` unique, both ports failed with `E11000`; without the index the MongoDB leg stayed green. The contracts from before that patch passed on the keyed collection.
- Source: #6397 (review `7130-64dcaba-local-coverage.md` M1)
