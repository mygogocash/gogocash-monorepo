# Resolve lint-list conflicts with deletions from each side's own diff

- Lesson: When a merge conflict in a lint list has one side deleting entries next to the other side appending entries, resolve from each side's own diff (`git diff merge-base..side`): keep the append and apply the deletion, or teach `resolve-lint-appends.py` that shape.
- Why: The append-only lint resolver stops whenever one side deletes entries beside another side's append, as when `#6697` removed its Part 5 exceptions while `#6665` appended support-inbox exceptions.
- Source: #6697, #6665
