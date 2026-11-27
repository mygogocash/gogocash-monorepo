# Trust a check run only from an app whose token no job holds

- Lesson: A reader of check runs (a gate, a reuse, release readiness) accepts a run only when its app id is on `.depot/check-run-apps.json`, refuses Depot Code Access (219785), reads `filter=all` on every page, and treats any failing or pending run from those apps as not green; a missing, empty or unreadable list refuses and never falls back to an app.
- Why: A Depot pull request job's token creates and edits check runs as Depot Code Access, the app of Depot's own runs, so a matching name or that app id proves nothing, and `filter=latest` lets a newer run hide an older one.
- Source: #7054 and #7057, the check-run forgery probes (`notes/checkrun-forgery-probe-2026-11-26.md`)
