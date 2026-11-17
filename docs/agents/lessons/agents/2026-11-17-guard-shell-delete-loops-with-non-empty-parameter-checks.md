# Guard shell delete loops with non-empty parameter checks

- Lesson: In any shell loop that deletes paths built from variables, write `rm -f "${dir:?}/${path:?}"` so an empty variable aborts instead of targeting `/` or a parent directory.
- Why: During the `#6650` review, the removal safety check rejected `rm -f "$M/$p"` because either variable could expand to empty.
- Source: #6650
