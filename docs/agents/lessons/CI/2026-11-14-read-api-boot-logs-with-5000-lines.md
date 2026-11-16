# Read API boot logs with `--lines 5000`

- Lesson: Pass `--lines 5000` when reading an API deploy boot log for a startup line (`railway logs <deploy> --lines 5000 --json`).
- Why: The default 500 lines miss the API's line, because of the route-mapping burst at startup.
- Source: #5452
