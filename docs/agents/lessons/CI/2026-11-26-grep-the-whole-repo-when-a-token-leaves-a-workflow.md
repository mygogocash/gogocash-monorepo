# Grep the whole repo when a token leaves a workflow

- Lesson: When a pull request removes a token or a cache, grep the whole repository for the token and plugin names, not only the files the brief names.
- Why: #7034 left `DEPOT_TOKEN` and `withDepotBuildCache` described in `.depot/workflows/README.md` and a knowledge file the brief had not listed.
- Source: #7034 (`notes/reviews/7034-108f2e1.md`)
