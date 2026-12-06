# A server-minted id also reaches a stand-in's call log

- Lesson: When a recording names server-minted ids, pass every effect source through the same namer, the stand-in call logs included, not only the command log and the row reads. A service hands the row it just wrote to its collaborators, so the id the server minted for an upsert turns up in a stand-in's arguments as well.
- Why: `addPointsToUser` with a key upserts its Point row, so the server mints the `_id`, and then hands that id to `QuestProvisionalScoreService.refreshPointDerivedProjection`. The commands and the `points` rows showed `<server-minted id 1>`, but the refresh call log kept the raw hex, and the next run failed on that value alone. Wrapping the call logs in the same scrub fixed it, and the replays then passed in local time and in UTC.
- Source: #6403 Part 11, PR A
