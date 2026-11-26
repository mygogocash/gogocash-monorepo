# A check-run list defaults to the latest of that name

- Lesson: GitHub's check-runs list defaults to `filter=latest`. A newer run with the same name hides an older one. Ask for the run you mean, or list without that filter, before you call a SHA clean.
- Why: #7057's check-run list showed only the newest run of each name.
- Source: #7057 (`notes/lessons-inbox.md`)
