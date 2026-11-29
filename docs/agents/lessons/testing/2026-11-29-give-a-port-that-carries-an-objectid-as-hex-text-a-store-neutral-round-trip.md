# Give a port that carries an ObjectId as hex text a store-neutral round trip

- Lesson: When a port carries an ObjectId as hex text, add a store-neutral round trip (write through the port, then a port call that filters by that id) so a write that stores the text fails an answer.
- Why: On #7180, an acquire that stored validated hex text passed all 209 contract cases on MongoDB, because the harness's `stored()` reads an ObjectId and its text as the same hex.
- Source: #7180 (`notes/reviews/7180-caba37d.md`)
