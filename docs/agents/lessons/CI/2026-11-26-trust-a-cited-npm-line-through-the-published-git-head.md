# Trust a cited npm line through the published git head

- Lesson: To trust line numbers cited from an npm-published tool, compare the cited files' blob ids at the release tag with `npm view <pkg>@<version> gitHead`, and grep the published `dist`. The tag and the published package can differ.
- Why: #7034's review checked cited BuildKit and Depot lines against the published `gitHead` before using them.
- Source: #7034 (`notes/reviews/7034-108f2e1.md`)
