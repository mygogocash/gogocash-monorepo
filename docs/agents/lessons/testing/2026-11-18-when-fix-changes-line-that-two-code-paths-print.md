# When a fix changes a line that two code paths print, mutate it in each path

- Lesson: When a fix changes a line that two code paths print, mutate it in each path.
- Why: A test of one path does not pin the other: --abort's release line moved behind its write, and the pre-fix order survives the whole file (#6603 round 4).
- Source: #6603 ([6603-1401e28])
