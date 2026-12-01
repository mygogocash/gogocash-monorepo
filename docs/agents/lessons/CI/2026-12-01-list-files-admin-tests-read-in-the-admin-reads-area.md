# List the files admin tests read in the admin-reads area

- Lesson: When an admin test starts reading a file outside `apps/admin` (API source, an app theme file, a design token or a doc), add its path to the `admin-reads` area in `scripts/ci/areas.json` and to the matching `admin-reads` filter in `.depot/workflows/ci.yml`. A change to that file then runs CI's `admin-test` job. `apps/api/src/**` is already listed, because two parity tests walk the whole tree.
- Why: Before this area, the admin suite ran only for `apps/admin/**`, `packages/**` and root files. #6862 found the gap on 21 Nov and it stayed open. Then #7330 changed a pinned line of `user.service.ts` with the admin suite skipped, so main stayed green and the next admin pull request failed on a line it never touched.
- Source: #7345 and this change.
