# Race each compare-and-set preimage branch

- Lesson: Run two concurrent saves from the same preimage for each compare-and-set guard branch. Assert one winner and check that the stored row contains its exact requested value.
- Why: The missing-list race passed while a separate read and write in the existing-list branch let both saves report success on MongoDB and the fake.
- Source: #7277 (`notes/reviews/7277-11f98de-firstpass2.md`, M2)
