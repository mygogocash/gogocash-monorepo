# A search flag that errors looks like no matches

- Lesson: macOS BSD `grep` has no `-P`, and ripgrep `-E` means `--encoding`, not extended regex, so both failed silently and empty output looked like a clean scan.
- Why: Run the command once on a string that must match before trusting an empty result.
- Source: #2867
