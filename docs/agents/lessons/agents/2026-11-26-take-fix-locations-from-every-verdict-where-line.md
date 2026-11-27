# Take fix locations from every verdict Where line

- Lesson: When a merge note lists texts a follow-up must fix, take the locations from every verdict's Where lines and `git grep` the head. Do not copy one reviewer's list under another finding's label. `bin/verdict-findings` gives the counts; the locations still need a grep.
- Why: #7026's note put the first pass's list under the binding review's label and named one comment where the head has two, plus a lesson that does not say what the label claimed.
- Source: #7026 (`notes/lessons-inbox.md`)
