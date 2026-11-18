# Add a mutant that sorts on another key that rises with the right one in the fixtures (the store id

- Lesson: Add a mutant that sorts on another key that rises with the right one in the fixtures (the store id, the id field, updatedAt) and give each limit test rows whose ids run against the sort key; otherwise only the direction and the presence of a sort are pinned.
- Why: #6759: six sort-key swaps on three reads passed both contract suites (103 of 103 fake, 98 of 98 MongoDB) and died only to the command recording.
- Source: #6759 ([6759-bc44f12])
