# When the head contains main, the merge-ref tree is the head tree

- Lesson: When a pull-request head already contains main's tip, `refs/pull/<n>/merge` has the head's own tree. Compare the two `^{tree}` ids to prove CI tested the reviewed tree.
- Why: #7038's head tree and its merge-ref tree were the same id.
- Source: #7038 (`notes/reviews/7038-6220f0b-delta.md`)
