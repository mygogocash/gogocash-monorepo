# Cast a text-time seed on PostgreSQL before naming its error code

- Lesson: Before naming a text-time seed as "22007" in a DDL slice, cast it on PostgreSQL: 'yesterday', 'today', 'tomorrow', 'now', 'epoch' and 'infinity' are accepted `timestamptz` input, and ISO text converts silently.
- Why: #7227's body (and its first review) said 'yesterday' is refused; PostgreSQL 19 stores it as midnight of the server's previous day.
- Source: #7227 (`notes/reviews/7227-9bac932.md`)
