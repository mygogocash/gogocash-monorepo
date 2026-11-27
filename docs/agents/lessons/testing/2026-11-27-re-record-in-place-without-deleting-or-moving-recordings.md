# Re-record in place with a temporary env-gated overwrite when rm and moves are forbidden

- Lesson: Because the stock recorder writes only a missing file (`flag: 'wx'`), re-record a recorded spec in place under no-move and no-delete orders using a temporary env-gated overwrite in `recorded-service-call.ts` (`JSON.stringify(live, null, 2)` plus a newline before the existence check), then check `git status` and restore the harness with `git checkout`.
- Why: On #6905's delta re-check, 98 of 98 files rewrote cleanly in two time zones and compared byte-identical without moving or deleting committed files.
- Source: #6905 (`notes/reviews/6905-6f373b6.md`)
