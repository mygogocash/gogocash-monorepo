# Read merge-note counts from main at the merge head

- Lesson: Read every count quoted in a merge note from `main` at the merge head (`bin/stage1-pace` or the rows file), and drop or annotate any squash line describing a file the squash does not change.
- Why: #6978's merge note quoted an earlier build count ("49 to 50") that had already moved to 67 on main since #6897, causing the merger to stop.
- Source: #6978 (`notes/lessons-inbox.md`)
