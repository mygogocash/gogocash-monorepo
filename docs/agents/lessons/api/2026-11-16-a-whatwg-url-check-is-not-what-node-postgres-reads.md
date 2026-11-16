# A WHATWG URL check is not what node-postgres reads

- Lesson: Validate a Postgres URL with the same parser the driver uses, and build the pool from the checked fields. Compare the validator, `pg-connection-string` parse, and `ConnectionParameters` on each candidate.
- Why: Reviewing #6597 on 16 Nov 2026 (#6408 Part 1): WHATWG `URL` accepted strings that `pg-connection-string` re-encodes, and pg's `ConnectionParameters` does `Object.assign` of the parsed URL over the pool config, so URL keys such as `statement_timeout`, `options`, `host`, and `uselibpqcompat` override explicit pool settings. `uselibpqcompat=true` turns `require` into `rejectUnauthorized: false`. Part 2 closed this in `read-driver-url.ts` (#6609).
- Source: #6597
