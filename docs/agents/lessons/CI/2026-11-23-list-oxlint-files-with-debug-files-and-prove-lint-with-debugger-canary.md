# Use --debug=files and a planted debugger canary to verify oxlint coverage in apps/api

- Lesson: The `oxlint` version in `apps/api` rejects `--listFilesOnly` and `--list-files-only` ("not expected in this context"), so never treat a zero grep count from them as a control. Use `--debug=files` to list linted files and verify a spec is linted by planting `debugger;` in a scratch copy and running `oxlint -c .oxlintrc.json --deny-warnings src test scripts`.
- Why: In #6880, #6890, #6893, #6895, #6902, and #6907, `--listFilesOnly` errored out while a planted `debugger;` control proved linting cleanly.
- Source: #6880, #6895, #6902, #6907 (6880-90257c2.md, 6895-796270f.md, 6902-9908266.md, 6907-0546433.md), 23 Nov 2026
