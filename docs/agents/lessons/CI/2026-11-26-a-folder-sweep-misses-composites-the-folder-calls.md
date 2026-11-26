# A folder sweep misses composites the folder calls

- Lesson: A test that sweeps one workflow folder misses what those jobs call. A `.depot` job can `uses: ./` a local composite, including a rollback composite under `.github/actions`. A push-restore sweep that only lists restore steps also accepts a restore in a workflow no push starts, and a call of the setup composite fails no such test.
- Why: #7017's first pass found unguarded caches in a kept rollback composite. #7008's delta re-check found the push-restore sweep silent on a setup-composite call.
- Source: #7017, #7008 (`notes/reviews/7017-7ce4d59-firstpass.md`, `notes/reviews/7008-02597ef-delta.md`)
