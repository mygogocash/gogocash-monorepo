# Register a CI pull request before prove-review during the ci-first window

- Lesson: Until 12:00 on Fri 27 Nov 2026, `bin/prove-review` refuses a review whose pull request or build is not listed in `state/review-ci-first.json`. Add the pull-request number and the build name there when the pull request opens.
- Why: #7055's first prove-review launch was refused at 07:48 because the pull request was not in that file.
- Source: #7055 (`notes/lessons-inbox.md`)
