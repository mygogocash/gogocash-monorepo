# Grep Depot job logs with the text flag

- Lesson: Depot job logs can contain bytes that make grep treat the file as binary and print nothing. Search `depot ci logs` output with `LC_ALL=C grep -a`.
- Why: #7017's review lost log hits until grep was told to treat the file as text.
- Source: #7017 (`notes/reviews/7017-7ce4d59.md`)
