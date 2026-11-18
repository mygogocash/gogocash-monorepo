# Splice a file by two anchors only after checking the second comes after the first

- Lesson: A script that replaces the text between two anchors with `s[:start] + new + s[end:]` must look for the second anchor after the first (`s.index(second, start)`) and assert `start < end`. A second anchor that also occurs earlier in the file makes `end < start`, and the splice copies the region between them twice. Run `git diff --numstat` on the file after every scripted edit: a service of 3,768 lines showed `2663 57` and 6,374 lines, which a quick look at the changed method would not have caught. Restore with `git show HEAD:<path> > <path>` (one path, no checkout) and redo the edit.
- Why: #6463 Part 12. The first scripted edit of `getMissingOrder` used a line that also appears in `getCoupon`.
- Source: #6463 Part 12
