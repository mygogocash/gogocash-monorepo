# A side assertion runs once per recorded scenario

- Lesson: When a recording flattens a field (a driver sort reads as `{}`) and a separate case asserts the field instead, run that case once for every recorded step whose recording holds the flattened value, each from the step's own fixture and caller. A single case covers one code path; a change that alters the field only on another path (another caller, another branch of the same read) passes it.
- Why: On #6403 Part 11 PR A, the case added in fix round 1 read the latest-bonus sort for one friends-list scenario only. Recordings 05 and 06 both hold `"sort": {}`, and CodeRabbit would not mark the finding addressed because a sort change specific to step 06 was checked by neither the case nor the recording. A mutant that changes the sort only for step 06's caller passed the single case and now fails its own case.
- Source: #6403 Part 11, PR A, fix round 2 (#7542)
