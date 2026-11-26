# Read the action bundle the runner executes

- Lesson: To see what a pinned JavaScript action does with an input, read `dist/index.js` at that pin as well as `src`. The runner executes `runs.main`, and the published bundle can be the large file.
- Why: #7031's review found a source reading that was not the file the runner runs.
- Source: #7031 (`notes/reviews/7031-b596eb2.md`)
