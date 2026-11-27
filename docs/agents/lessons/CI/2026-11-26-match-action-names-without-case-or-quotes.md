# Match action names without case or quotes

- Lesson: Match action names in a workflow guard without case and after stripping quotes. `uses: Actions/Cache@<sha>` and a quoted `uses` value are the same action.
- Why: #7017 review R4: `Actions/Cache` passed every name test, and the quoted forms were caught only by an unrelated pin.
- Source: #7017 (`notes/reviews/7017-7ce4d59.md`)
