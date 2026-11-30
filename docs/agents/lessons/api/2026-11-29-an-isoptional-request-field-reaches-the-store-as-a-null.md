# An @IsOptional request field reaches the store as a null, so a DDL table needs its marker

- Lesson: Before a DDL slice decides a column needs no stored-null marker, trace every optional request field the service copies into the write, not only the seeds. class-validator's `@IsOptional()` skips validation for `null`, the service passes the value on, and Mongoose `create` keeps an explicit null (it drops only `undefined`). When a reader answers the row whole, that null and a missing key are two different answers, so the column needs a marker even though no contract or recording stores the null.
- Why: The detect route stores `screenshotJobId: null` and `appVersion: null` as `screenshot_job_id: null` and `app_version: null` (`gototrack.service.ts:509-521`; `detection-request.dto.ts:37-53`), and the member timeline answers detection rows whole. The first GoGoSense table had no marker for either, because the seeds survey found no row that stores them.
- Source: #6413 (Part 2b)
