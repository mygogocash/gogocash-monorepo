# Read a UTC instant from node-pg with to_char

- Lesson: In a spec, do not `SELECT col AT TIME ZONE 'UTC'` through a raw node-pg pool and call `.getTime()`. That expression is a `timestamp` with no zone, and node-pg parses it in the process zone, so outside UTC the instant is off by the offset. Read `to_char(col AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` and take `new Date(text).getTime()`. `AT TIME ZONE 'UTC'` stays right only on a read through Prisma's raw client.
- Why: The app-open-popup contract spec passed on a UTC builder and failed two tests on a +07:00 Mac, seven hours early. The adapter's own read was already correct.
- Source: #7174
