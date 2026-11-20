# Grep the planted file's diagnostic in scratch tsc --noEmit controls

- Lesson: In a scratch clone without `apps/app`, verify a `tsc --noEmit` planted-error control by grepping the output for the planted file's own diagnostic rather than checking exit code 1 alone, and note `tsc 7 --listFilesOnly` exits 1 with no diagnostic.
- Why: On #6818, `tsc` exited 1 both before and after planting the error due to missing `../../app` imports; only the `TS2322` line naming the planted file proved the control worked.
- Source: #6818 (6818-06ae61f-firstpass)
