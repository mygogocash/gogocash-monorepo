# Test each neighbor with its own unique value

- Lesson: For a compare-and-set miss between two stored ids, query the missing id once with each nearest neighbor's verified unique value. Assert a null result and compare every stored row after each call.
- Why: Both neighbors can stay in the same fixture with distinct values. Each call makes one neighbor satisfy the non-id predicates, so a seek in either direction can expose a wrong-row write.
- Source: #6926 (fix round 4, NH2)
