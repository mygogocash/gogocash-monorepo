# Measure the merged state when a name list will gain files from another open PR

- Lesson: When a PR keeps a name list that another open PR will add files to (an exclusion list keyed by file path), measure the merged state, not the forecast: take the other PR's file list from the API, build a stand-in tree with an empty file at every real spec path, run the real runner with a fake `npm`, and compare its launch list with main's own list. A fixture only proves the list matches the names the fixture invented.
- Why: Checked on #7143 at b62b569 against the merged #7129 (28 Nov).
- Source: #7143 (`notes/reviews/7143-b62b569.md`)
