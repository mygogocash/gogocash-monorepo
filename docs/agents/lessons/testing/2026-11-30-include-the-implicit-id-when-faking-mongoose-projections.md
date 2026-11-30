# Include the implicit _id when faking Mongoose projections

- Lesson: Check the full projected row on each contract leg. Include `_id: 1` in the offline hydrate projection when MongoDB would include it.
- Why: MongoDB includes `_id` by default in an inclusive find projection. Passing the same projection to offline `Model.hydrate` can remove the ID needed for a later write.
- Source: #7330, #6399 Part 7b-2 account erasure retry contract.
