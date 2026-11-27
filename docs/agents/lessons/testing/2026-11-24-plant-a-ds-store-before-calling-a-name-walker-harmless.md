# Plant a .DS_Store file before calling a directory name walker harmless on Mac

- Lesson: Before concluding a directory walker that throws on non-`.json` filenames is harmless on macOS, plant a gitignored Finder `.DS_Store` in the target directory and run the walker.
- Why: On #6979, the filesystem walker reads the disk rather than git-tracked files, so a gitignored `.DS_Store` triggers the throw.
- Source: #6979 (`notes/reviews/6979-6239902.md`)
