# Put every collection a route reads in the recorder WATCHED list

- Lesson: Include every collection that a route reads in the recorder's `WATCHED` list, or queries and filters against unwatched collections appear in no recorded command.
- Why: In #6893, `user_admins` was omitted from `WATCHED`, leaving two of its three `$or` branches with no row and no recorded command.
- Source: #6893 (6893-1052c0b.md), 23 Nov 2026
