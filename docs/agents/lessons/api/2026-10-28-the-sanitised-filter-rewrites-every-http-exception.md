# The sanitised filter rewrites every HttpException

- Lesson: Treat the global SanitisedExceptionFilter as the wire shape. It rewrites every HttpException, including ValidationPipe 400s and RolesGuard 403s, to statusCode, message, allowlisted code fields, timestamp and path. An array message is joined with ", ", and the error field is dropped.
- Why: #4421's activity mock answered the raw Nest shape, and getApiErrorMessage reads both a string and an array, so the screen never showed the mismatch. The customer-inbox mock still uses the raw shape, and the admin error section describes error keys the wire never sends.
- Source: #4421
